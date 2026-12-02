import type Anthropic from "@anthropic-ai/sdk";
import { streamTurn, type AiContext } from "@/lib/ai";

// ---------------------------------------------------------------------------
// The assistant's turn loop, shared by its contexts (scope "assistant writes
// into the draft", PR B-1). Today the only context is the monthly review
// (review-chat.ts); the plan draft follows in B-2. A context gives the system
// prompt, the tools and a tool runner; the core runs up to `rounds` model
// calls, streams text, runs tools, and returns what to save:
//
// - only the final round's text (earlier rounds' preambles are streamed as
//   steps, not saved or replayed);
// - a compact trace of the tools used, saved with the message and replayed
//   with it, so later turns know what was read without the full results;
// - the token counts.
//
// Each model call is charged to the user's AI rate limit before it is made
// (the caller charges the first). The conversation prefix is cached: the last
// message carries a cache breakpoint each round, next to the system prompt's.
// ---------------------------------------------------------------------------

/** What a tool returns: the text for the model, and a one-line metadata summary for the trace (never document or user text). */
export type ToolOut = { text: string; error?: boolean; suggestions?: number; staged?: number; trace?: string };
export type TraceEntry = { tool: string; summary: string; error?: boolean };

export type AssistantEvent =
  /** The person's message is saved in the thread: an error after this is not a reason to send it again as new. */
  | { type: "started" }
  | { type: "text"; text: string }
  | { type: "step" }
  | { type: "tool"; name: string; label: string }
  | { type: "suggestions"; count: number }
  | { type: "done"; messageId: string }
  | { type: "error"; error: string };

/** A stored message as the core replays it. */
export type StoredMessage = { role: string; text: string; toolTrace?: unknown };

/** The rule the system prompt carries about replayed history. */
export const HISTORY_RULE = "- Earlier turns' tool results are summarized as [tools: …] lines; don't retract a claim only because its full result isn't shown. Don't narrate tool calls: answer once, after reading.";

/** What one model round may run and bring back: past either, its other tool calls are refused, and the model can ask again in its next round. */
export const ROUND_LIMITS = { toolCalls: 12, resultChars: 400_000 } as const;

const TRACE_MAX = 20;
const SUMMARY_MAX = 200;

/** The start of a look-alike: "[tools:" in any case, with any emphasis, escapes, spaces, line breaks or invisible characters between the parts. */
const FORGED_START = /[[［【][\s\p{Cf}*_`~\\]*tools[\s\p{Cf}*_`~\\]*[:：]/giu;
const STRIP_PASSES = 10;

/** One pass of stripForgedTrace, in time linear in the text. */
function stripOnce(text: string): string {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(FORGED_START)) {
    if (m.index < at) continue;
    // Emphasis opened before the bracket goes with it. Looked for backwards from the bracket, so each character is read once.
    let start = m.index;
    while (start > at && "*_`~\\".includes(text[start - 1])) start--;
    let depth = 1;
    let end = m.index + m[0].length;
    while (end < text.length && text[end] !== "\n") {
      const c = text[end++];
      if ("[［【".includes(c)) depth++;
      else if ("]］】".includes(c) && --depth === 0) break;
    }
    out += text.slice(at, start);
    // And it closes after the bracket.
    if (start < m.index) while (end < text.length && "*_`~".includes(text[end])) end++;
    at = end;
  }
  return out + text.slice(at);
}

/**
 * Strips what looks like a replayed trace ("[tools: …]", whatever its case,
 * spacing or emphasis) from the model's own text, so a trace can't be forged.
 * Only the bracketed part goes: to its closing bracket, or to the end of the
 * line when it never closes there. Taking one out can join the text around it
 * into another, so it repeats until nothing changes; text nested deeper than
 * that loses its opening brackets instead.
 */
export function stripForgedTrace(text: string): string {
  for (let pass = 0; pass < STRIP_PASSES; pass++) {
    const next = stripOnce(text);
    if (next === text) return text;
    text = next;
  }
  return stripOnce(text) === text ? text : text.replace(/[[［【]/g, "");
}

// --- Untrusted text ------------------------------------------------------------------

/** The tags the prompts and tool results put data in. */
const DATA_TAGS = "document|review|checklist|resources|open_suggestions|staged_changes";
const DATA_TAG = new RegExp(`<(?=[\\s\\p{Cf}]*(?:/[\\s\\p{Cf}]*)?(?:${DATA_TAGS}))`, "giu");

/** Data for a tag above: nothing in it can open or close one. */
export const dataText = (body: string): string => body.replace(DATA_TAG, "‹");

/** A title or name inside a line of data: one line, and no tag. */
export const dataLine = (s: string): string => dataText(s.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim());

/**
 * A tool result as untrusted data in a <document>: nothing in it can open or
 * close one. `attrs` are further attributes (a month, say).
 */
export function doc(name: string, body: string, attrs: Record<string, string> = {}): string {
  const attr = Object.entries({ name, ...attrs }).map(([k, v]) => ` ${k}="${v.replace(/["<>]/g, "'")}"`).join("");
  return `<document${attr}>\n${dataText(body)}\n</document>`;
}

// --- The tool trace ------------------------------------------------------------------

/** The stored trace, if it is one (anything else is ignored). */
export function traceOf(json: unknown): TraceEntry[] {
  if (!Array.isArray(json)) return [];
  return json
    .filter((t): t is TraceEntry => !!t && typeof t === "object" && typeof (t as TraceEntry).tool === "string" && typeof (t as TraceEntry).summary === "string")
    .slice(0, TRACE_MAX);
}

/** One line per tool used, as replayed before the assistant's text. */
export function traceLine(trace: readonly TraceEntry[]): string {
  return trace.length ? `[tools: ${trace.map((t) => `${t.tool} → ${t.error ? "error: " : ""}${t.summary}`).join("; ")}]` : "";
}

/**
 * The trace entry when the tool gives none: metadata only. A tool's result
 * can carry document or user text, and the trace is replayed as the
 * assistant's own words, so no result text is ever copied into it.
 */
export function defaultSummary(out: ToolOut): string {
  return `${out.error ? "failed" : "done"}, ${out.text.length} chars`;
}

/**
 * The stored history as alternating turns (the API needs user first and
 * alternation). An assistant message is replayed with its tool trace first.
 * `userText` renders a stored user message (attachments, say).
 */
export function historyMessages<T extends StoredMessage>(rows: readonly T[], userText: (row: T) => string): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  for (const r of rows) {
    const role = r.role === "assistant" ? "assistant" : "user";
    const text = role === "user" ? userText(r) : [traceLine(traceOf(r.toolTrace)), r.text].filter(Boolean).join("\n") || "(no reply)";
    const last = out[out.length - 1];
    if (last && last.role === role) last.content = `${last.content as string}\n\n${text}`;
    else out.push({ role, content: text });
  }
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

/** Appends the new user message, merging it into a trailing user turn (the API needs alternation). */
export function withUserMessage(history: Anthropic.MessageParam[], text: string): Anthropic.MessageParam[] {
  const out = [...history];
  const last = out[out.length - 1];
  if (last && last.role === "user") out[out.length - 1] = { role: "user", content: `${last.content as string}\n\n${text}` };
  else out.push({ role: "user", content: text });
  return out;
}

/**
 * The messages with one cache breakpoint on the last block of the last
 * message, so the next round (and the next turn) reads the conversation so
 * far from the cache. The system prompt holds the other breakpoint; the API
 * allows four. Earlier breakpoints are not repeated.
 */
export function withCacheBreakpoint(messages: readonly Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  if (messages.length === 0) return [];
  const out = messages.slice(0, -1);
  const last = messages[messages.length - 1];
  const blocks: Anthropic.ContentBlockParam[] = typeof last.content === "string" ? [{ type: "text", text: last.content }] : [...last.content];
  const end = blocks[blocks.length - 1];
  if (end && (end.type === "text" || end.type === "tool_result" || end.type === "image" || end.type === "document")) blocks[blocks.length - 1] = { ...end, cache_control: { type: "ephemeral" } };
  out.push({ role: last.role, content: blocks });
  return out;
}

export type TurnOptions = {
  system: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  toolLabel: (name: string) => string;
  runTool: (name: string, input: Record<string, unknown>) => Promise<ToolOut>;
  emit: (e: AssistantEvent) => void;
  context: AiContext;
  rounds: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Charges one model call to the user's rate limit; called before every call after the first. Null when allowed, else the refusal to show. */
  chargeCall: () => Promise<string | null>;
};

export type TurnResult = { said: string; trace: TraceEntry[]; tokens: { input: number; output: number }; suggestions: number; /** Plan-draft changes staged for the user to add. */ staged: number };

/** Runs one turn: model rounds and tools until the model stops, the rounds run out, the rate limit refuses, or an error. */
export async function runAssistantTurn(o: TurnOptions): Promise<TurnResult> {
  const messages = [...o.messages];
  let trace: TraceEntry[] = [];
  // `said` is the answer to save: the last round's text, or nothing while a tool round runs (its text was a preamble).
  let said = "";
  // The current round's streamed text, kept outside the loop so a stop or error mid-stream saves it, not an earlier preamble.
  let roundText = "";
  let tokens = { input: 0, output: 0 };
  let suggestions = 0;
  let staged = 0;
  try {
    for (let round = 0; round < o.rounds; round++) {
      roundText = "";
      if (round > 0) {
        // Stopped during the tools: don't charge a call that won't be made.
        if (o.signal?.aborted) throw new Error("aborted");
        const refused = await o.chargeCall();
        if (refused) {
          // The previous round's text was a preamble to its tool calls, not an answer: save the refusal alone.
          said = `(${refused} I stopped here.)`;
          o.emit({ type: "text", text: `\n\n(${refused} I stopped here.)` });
          break;
        }
      }
      const msg = await streamTurn({
        system: o.system,
        messages: withCacheBreakpoint(messages),
        tools: o.tools,
        maxTokens: o.maxTokens ?? 8000,
        signal: o.signal,
        context: o.context,
        onText: (delta) => {
          roundText += delta;
          o.emit({ type: "text", text: delta });
        },
      });
      // Input counts cached tokens too: with the conversation cached, nearly all input is a cache read or write.
      const u = msg.usage;
      tokens = { input: tokens.input + (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0), output: tokens.output + (u?.output_tokens ?? 0) };
      messages.push({ role: "assistant", content: msg.content });
      // Only the last round's text is the answer; an earlier round's is a preamble to its tool calls.
      said = roundText;
      if (msg.stop_reason !== "tool_use") break;
      if (roundText) o.emit({ type: "step" });
      said = "";
      roundText = "";
      const results: Anthropic.ToolResultBlockParam[] = [];
      let chars = 0;
      for (const block of msg.content) {
        if (block.type !== "tool_use") continue;
        const over = results.length >= ROUND_LIMITS.toolCalls ? `at most ${ROUND_LIMITS.toolCalls} tool calls in one step` : chars >= ROUND_LIMITS.resultChars ? "the results of this step are too long already" : null;
        if (over) {
          results.push({ type: "tool_result", tool_use_id: block.id, content: `Not run: ${over}. Call it again in your next step.`, is_error: true });
          continue;
        }
        o.emit({ type: "tool", name: block.name, label: o.toolLabel(block.name) });
        const out = await o.runTool(block.name, (block.input ?? {}) as Record<string, unknown>).catch((e: unknown): ToolOut => ({ text: `The tool failed: ${e instanceof Error ? e.message.slice(0, 300) : "unknown error"}`, error: true }));
        if (out.suggestions) {
          suggestions += out.suggestions;
          o.emit({ type: "suggestions", count: out.suggestions });
        }
        staged += out.staged ?? 0;
        chars += out.text.length;
        trace.push({ tool: block.name, summary: (out.trace ?? defaultSummary(out)).slice(0, SUMMARY_MAX), ...(out.error ? { error: true } : {}) });
        results.push({ type: "tool_result", tool_use_id: block.id, content: out.text, is_error: out.error ?? false });
      }
      messages.push({ role: "user", content: results });
      if (round === o.rounds - 1) {
        // Stopped during the last round's tools: that is a stop, not too many steps.
        if (o.signal?.aborted) throw new Error("aborted");
        said = "(I stopped here: too many steps in one turn. Ask me to continue.)";
        o.emit({ type: "text", text: said });
      }
    }
  } catch (e) {
    const stopped = o.signal?.aborted;
    // The current round's partial text (empty if the stop came during tools), never an earlier round's preamble.
    said = roundText + (stopped ? "\n\n(Stopped.)" : "");
    if (!stopped) o.emit({ type: "error", error: e instanceof Error && /budget/i.test(e.message) ? e.message : "Claude could not answer. Try again in a moment." });
  }
  // Keep the last tools used (the suggestions come last), and strip trace look-alikes from the model's text.
  trace = trace.slice(-TRACE_MAX);
  return { said: stripForgedTrace(said).trim(), trace, tokens, suggestions, staged };
}
