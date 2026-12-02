"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AiChat, Check, CircleCheck, Loader2, Paperclip, Send, StopCircle, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { decideStagedAction, decideSuggestionsAction, loadChatAction, type ChatOptions } from "@/app/(app)/review-chat-actions";
import { acceptPriorityAction } from "@/app/(app)/resources/actions";
import type { StagedConflict, StagedView } from "@/lib/assistant-draft";
import type { ChatAttachment, ChatData, ChatEvent, ChatMessageView, SuggestionView } from "@/lib/review-chat";
import { ACCEPT, ImportStatus, useImport } from "@/components/resources/import";
import { useEditMode } from "./edit-mode";

// The review assistant (Edit Mode, admins, AI on). A private chat per admin per
// month that opens on the month's checklist and walks the admin through it.
// Claude only suggests: each suggestion shows over the review section it
// changes (before → after, why, from which resource) and in the panel; the
// admin accepts or rejects it. While the plan draft is on, changes to it are
// staged in a card here and enter the draft only on Add to draft. Everything from Claude and from documents is
// shown as plain text, never as HTML.

type Chat = {
  open: boolean;
  setOpen: (open: boolean) => void;
  data: ChatData | null;
  options: ChatOptions | null;
  error: string | null;
  reload: () => Promise<void>;
  decide: (ids: string[], decision: "accept" | "reject") => void;
  decideStaged: (ids: string[], decision: "add" | "reject") => void;
  deciding: boolean;
  notice: string | null;
  stagedNotice: StagedNotice | null;
};
/** What the last Add to draft or Reject did; `conflicts` were left out because the draft moved on. */
type StagedNotice = { text: string; added: boolean; conflicts: StagedConflict[] };
const ChatContext = createContext<Chat | null>(null);
const useChat = () => useContext(ChatContext)!;

/** Wraps the review in Edit Mode: the bar's AI button, the panel and the suggestions on the sections share one state. */
export function ReviewChatRoot({ periodId, children }: { periodId: string; children: ReactNode }) {
  const router = useRouter();
  const { editing } = useEditMode();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ChatData | null>(null);
  const [options, setOptions] = useState<ChatOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stagedNotice, setStagedNotice] = useState<StagedNotice | null>(null);
  const [deciding, startDeciding] = useTransition();
  const shown = open && editing;

  const reload = useCallback(async () => {
    const r = await loadChatAction(periodId);
    if (r.ok) {
      setData(r.data);
      setOptions(r.options);
      setError(null);
    } else setError(r.error);
  }, [periodId]);

  // Suggestions show on the review whenever Edit Mode is on, panel open or not.
  useEffect(() => {
    if (!editing) return;
    let live = true;
    loadChatAction(periodId).then((r) => {
      if (!live) return;
      if (r.ok) {
        setData(r.data);
        setOptions(r.options);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [editing, periodId]);

  useEffect(() => {
    const inset = document.querySelector<HTMLElement>(".app-inset");
    if (!inset) return;
    if (shown) inset.setAttribute("data-side-panel", "");
    else inset.removeAttribute("data-side-panel");
    return () => {
      inset.removeAttribute("data-side-panel");
    };
  }, [shown]);

  const decide = useCallback(
    (ids: string[], decision: "accept" | "reject") => {
      setNotice(null);
      startDeciding(async () => {
        const r = await decideSuggestionsAction(periodId, ids, decision);
        if (!r.ok) setNotice(r.error);
        else {
          const parts = [r.accepted && `${r.accepted} accepted`, r.rejected && `${r.rejected} rejected`, r.failed.length && `${r.failed.length} not applied: ${[...new Set(r.failed.map((f) => f.error))].join("; ")}`].filter(Boolean);
          setNotice(parts.join(" · ") || "Nothing changed (already decided).");
        }
        await reload();
        router.refresh();
      });
    },
    [periodId, reload, router],
  );

  const decideStaged = useCallback(
    (ids: string[], decision: "add" | "reject") => {
      setStagedNotice(null);
      startDeciding(async () => {
        const r = await decideStagedAction(ids, decision);
        if (r.ok) setStagedNotice({ text: r.added ? `${r.added} added to the ${r.planCode} draft. Not live until an admin publishes.` : `${r.rejected} rejected.`, added: r.added > 0, conflicts: [] });
        else setStagedNotice({ text: r.error, added: false, conflicts: r.conflicts ?? [] });
        await reload();
        if (r.ok && r.added) router.refresh();
      });
    },
    [reload, router],
  );

  const value = useMemo<Chat>(() => ({ open, setOpen, data, options, error, reload, decide, decideStaged, deciding, notice, stagedNotice }), [open, data, options, error, reload, decide, decideStaged, deciding, notice, stagedNotice]);
  return (
    <ChatContext.Provider value={value}>
      {children}
      {editing && <SuggestionOverlays />}
      {shown && <ChatPanel periodId={periodId} />}
    </ChatContext.Provider>
  );
}

/** The Edit Mode bar's AI button. */
export function ChatToggle() {
  const { open, setOpen, data } = useChat();
  const waiting = (data?.suggestions.filter((s) => s.status === "open").length ?? 0) + (data?.staged?.rows.length ?? 0);
  return (
    <Button type="button" variant={open ? "default" : "secondary"} size="sm" aria-pressed={open} aria-controls="review-chat" onClick={() => setOpen(!open)}>
      <AiChat size={13} aria-hidden /> AI
      {waiting > 0 && <span className="rounded-full bg-gold px-1.5 text-micro font-semibold text-ink">{waiting}</span>}
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Suggestions over the review
// ---------------------------------------------------------------------------

function SuggestionOverlays() {
  const { data } = useChat();
  const byScope = useMemo(() => {
    const m = new Map<string, SuggestionView[]>();
    for (const s of data?.suggestions ?? []) if (s.status === "open" && s.scope) m.set(s.scope, [...(m.get(s.scope) ?? []), s]);
    return m;
  }, [data]);
  return (
    <>
      {[...byScope].map(([scope, list]) => (
        <SectionSuggestions key={scope} scope={scope} list={list} />
      ))}
    </>
  );
}

/** A box at the top of the review section, holding that section's open suggestions. */
function SectionSuggestions({ scope, list }: { scope: string; list: SuggestionView[] }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const section = document.querySelector<HTMLElement>(`[data-review-scope="${CSS.escape(scope)}"]`);
    if (!section) return;
    const el = document.createElement("div");
    el.className = "review-suggestions";
    section.insertBefore(el, section.firstChild);
    // After the section has painted (and a fresh render) so the box is portaled into it.
    const frame = requestAnimationFrame(() => setHost(el));
    return () => {
      cancelAnimationFrame(frame);
      el.remove();
      setHost(null);
    };
  }, [scope]);
  if (!host) return null;
  return createPortal(
    // Clicks here are the suggestion's, not the section's editor (the portal is outside the section in React; this keeps it so in the DOM).
    <div className="mb-3 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
      {list.map((s) => (
        <SuggestionCard key={s.id} s={s} />
      ))}
    </div>,
    host,
  );
}

function SuggestionCard({ s, compact = false }: { s: SuggestionView; compact?: boolean }) {
  const { decide, deciding } = useChat();
  return (
    <div className="rounded-lg border border-gold bg-warn-soft px-3 py-2 text-xs text-ink">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold">
          <AiChat size={12} aria-hidden className="mr-1 inline" />
          Suggested: {s.label}
        </p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" size="sm" className="h-6 px-2 text-micro" disabled={deciding} onClick={() => decide([s.id], "accept")}>
            <Check size={11} aria-hidden /> Accept
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-micro" disabled={deciding} onClick={() => decide([s.id], "reject")}>
            Reject
          </Button>
        </div>
      </div>
      {!compact && s.before && <p className="mt-1 whitespace-pre-wrap text-ink-muted line-through decoration-ink-faint">{s.before}</p>}
      <p className={cn("whitespace-pre-wrap", compact ? "mt-1 line-clamp-3" : "mt-1")}>{s.after}</p>
      <p className="mt-1 text-micro text-ink-muted">
        {s.reason}
        {s.basis ? ` · ${s.basis}` : ""}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Staged changes to the plan draft
// ---------------------------------------------------------------------------

function StagedCard() {
  const { data, decideStaged, deciding, stagedNotice } = useChat();
  const staged = data?.staged;
  if (!staged) return null;
  const { rows, planCode } = staged;
  if (rows.length === 0 && !stagedNotice) return null;
  const ids = rows.map((r) => r.id);
  return (
    <section aria-label="Staged changes" className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3">
      {rows.length > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-ink">
            {rows.length} staged change{rows.length === 1 ? "" : "s"} · not in the {planCode} draft yet
          </p>
          <div className="flex shrink-0 gap-1">
            <Button type="button" size="sm" className="h-7" disabled={deciding} onClick={() => decideStaged(ids, "add")}>
              Add {rows.length === 1 ? "to draft" : `all ${rows.length} to draft`}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7" disabled={deciding} onClick={() => decideStaged(ids, "reject")}>
              Reject all
            </Button>
          </div>
        </div>
      )}
      {rows.map((r) => (
        <StagedRow key={r.id} r={r} />
      ))}
      <div role="status" className="flex flex-col gap-1 text-micro text-ink-muted empty:hidden">
        {stagedNotice && (
          <p>
            {stagedNotice.text}
            {stagedNotice.added && (
              <>
                {" "}
                <Link href="/plan/draft/changes" className="font-medium text-navy-deep underline-offset-2 hover:underline">
                  See the draft&apos;s changes
                </Link>
              </>
            )}
          </p>
        )}
        {stagedNotice?.conflicts.map((c) => (
          <p key={c.id} className="rounded-md bg-risk-soft px-2 py-1 text-ink">
            {c.label}: the draft now holds <span className="whitespace-pre-wrap font-medium">{c.current}</span>
            {c.by ? `, set by ${c.by}${c.at ? ` at ${new Date(c.at).toLocaleString()}` : ""}` : " (as last published, or after an undo)"}. This one was left out; ask the assistant again if you still want it.
          </p>
        ))}
      </div>
    </section>
  );
}

function StagedRow({ r }: { r: StagedView }) {
  const { decideStaged, deciding } = useChat();
  return (
    <div className="rounded-lg border border-gold bg-warn-soft px-3 py-2 text-xs text-ink">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold">{r.label}</p>
        <div className="flex shrink-0 gap-1">
          <Button type="button" size="sm" className="h-6 px-2 text-micro" disabled={deciding} aria-label={`Add to draft: ${r.label}`} onClick={() => decideStaged([r.id], "add")}>
            <Check size={11} aria-hidden /> Add to draft
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-micro" disabled={deciding} aria-label={`Reject: ${r.label}`} onClick={() => decideStaged([r.id], "reject")}>
            Reject
          </Button>
        </div>
      </div>
      <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-ink-muted line-through decoration-ink-faint">{r.before}</p>
      <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap">{r.after}</p>
      <p className="mt-1 text-micro text-ink-muted">
        {r.reason} · Basis: {r.basis}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

/** A tool label (shown with "…" while it runs) or a preamble step (plain text). */
type Pending = { text: string; tools: { label: string; step?: true }[] } | null;

const QUICK: { label: string; text: string }[] = [
  { label: "What's next?", text: "Where does the month stand, and what should I do next?" },
  { label: "Walk me through exceptions", text: "Walk me through the exceptions: fields where sources disagree, and decided fields a newer source contradicts. One at a time, with your recommendation." },
  { label: "Draft the so-whats", text: "Draft so-whats for the sections that have none yet, from the month's resources and last month's review. Suggest them." },
];

/** The Edit Mode bar's height, so the panel ends exactly on it (it wraps to two rows on narrow screens). */
function useEditBarHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const bar = document.getElementById("edit-mode-bar");
    if (!bar) return;
    const observer = new ResizeObserver(() => setHeight(bar.offsetHeight));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return height;
}

function ChatPanel({ periodId }: { periodId: string }) {
  const barHeight = useEditBarHeight();
  const { data, options, error, reload, setOpen, notice, decide, deciding } = useChat();
  const router = useRouter();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [pending, setPending] = useState<Pending>(null);
  const [local, setLocal] = useState<ChatMessageView[]>([]);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [busyPriority, startPriority] = useTransition();
  const [priorityNote, setPriorityNote] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imp = useImport(periodId, reload);
  const handled = useRef<string | null>(null);

  // A file attached here is stored as a Resource (deduplicated), then attached.
  useEffect(() => {
    const s = imp.state;
    if ((s.step === "done" || s.step === "duplicate") && s.versionId && handled.current !== s.versionId) {
      handled.current = s.versionId;
      const v = s.versionId;
      void reload().then(() => setAttachments((a) => (a.some((x) => x.id === v) ? a : [...a, { kind: "version", id: v, title: "Uploaded file" }])));
    }
  }, [imp.state, reload]);

  const messages = useMemo(() => [...(data?.messages ?? []), ...local], [data, local]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending?.text]);

  const send = useCallback(
    async (message: string) => {
      const body = message.trim();
      if (!body || pending) return;
      const sent: ChatMessageView = { id: `local-${Date.now()}`, role: "user", text: body, attachments, createdAt: new Date().toISOString() };
      setLocal([sent]);
      setText("");
      setAttachments([]);
      setTurnError(null);
      setPending({ text: "", tools: [] });
      const ctrl = new AbortController();
      abort.current = ctrl;
      let suggested = false;
      try {
        const res = await fetch(`/api/review-chat/${periodId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: body, attachments: sent.attachments.map(({ kind, id }) => ({ kind, id })) }), signal: ctrl.signal });
        if (!res.ok || !res.body) {
          const j = (await res.json().catch(() => null)) as { error?: string } | null;
          setTurnError(j?.error ?? "Claude could not answer.");
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let at: number;
            while ((at = buffer.indexOf("\n\n")) >= 0) {
              const line = buffer.slice(0, at);
              buffer = buffer.slice(at + 2);
              if (!line.startsWith("data: ")) continue;
              const e = JSON.parse(line.slice(6)) as ChatEvent;
              if (e.type === "text") setPending((p) => (p ? { ...p, text: p.text + e.text } : p));
              else if (e.type === "tool") setPending((p) => (p ? { ...p, tools: [...p.tools, { label: e.label }] } : p));
              // A preamble before tool calls becomes a step line; only the final answer stays as text.
              else if (e.type === "step") setPending((p) => (p ? { ...p, tools: p.text.trim() ? [...p.tools, { label: plain(p.text).trim().replace(/\s+/g, " ").slice(0, 140), step: true }] : p.tools, text: "" } : p));
              else if (e.type === "suggestions") suggested = true;
              else if (e.type === "error") setTurnError(e.error);
            }
          }
        }
      } catch {
        if (!ctrl.signal.aborted) setTurnError("The connection dropped.");
      } finally {
        abort.current = null;
        await reload();
        setLocal([]);
        setPending(null);
        if (suggested) router.refresh();
      }
    },
    [attachments, pending, periodId, reload, router],
  );

  const open = data?.suggestions.filter((s) => s.status === "open") ?? [];
  const unscoped = open.filter((s) => !s.scope || !document.querySelector(`[data-review-scope="${CSS.escape(s.scope)}"]`));

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    } else if (e.key === "@") setPicker(true);
    else if (e.key === "Escape" && picker) {
      e.stopPropagation();
      setPicker(false);
    }
  }

  function attach(a: ChatAttachment) {
    setAttachments((list) => (list.some((x) => x.id === a.id) || list.length >= 8 ? list : [...list, a]));
    setText((t) => t.replace(/@$/, ""));
    setPicker(false);
  }

  return (
    <aside id="review-chat" aria-label="Review assistant" style={{ bottom: barHeight }} className="fixed right-0 top-14 z-40 flex w-full max-w-sm flex-col border-l border-border bg-surface shadow-xl">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <p className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
          <AiChat size={15} aria-hidden /> Review assistant · {periodId}
        </p>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close the assistant" className="rounded-md p-1 text-ink-muted hover:bg-surface-2 hover:text-ink">
          <X size={15} aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {error && <p className="text-xs text-risk">{error}</p>}
        {!data && !error && (
          <p className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <Loader2 size={13} className="animate-spin" aria-hidden /> Loading…
          </p>
        )}
        {data && (
          <div className="flex flex-col gap-4">
            <Checklist
              data={data}
              busy={busyPriority || !!pending}
              note={priorityNote}
              onAcceptPriority={() =>
                startPriority(async () => {
                  const r = await acceptPriorityAction(periodId);
                  setPriorityNote(r.ok ? `Accepted ${r.decided} value${r.decided === 1 ? "" : "s"} from priority.` : r.error);
                  await reload();
                  router.refresh();
                })
              }
              onAsk={(t) => void send(t)}
            />

            {open.length > 0 && (
              <div className="flex flex-col gap-2 rounded-lg border border-border bg-bg p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink">
                    {open.length} suggestion{open.length === 1 ? "" : "s"} on the review
                  </p>
                  <div className="flex gap-1">
                    <Button type="button" size="sm" className="h-7" disabled={deciding} onClick={() => decide(open.map((s) => s.id), "accept")}>
                      Accept all
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7" disabled={deciding} onClick={() => decide(open.map((s) => s.id), "reject")}>
                      Reject all
                    </Button>
                  </div>
                </div>
                {unscoped.map((s) => (
                  <SuggestionCard key={s.id} s={s} compact />
                ))}
                {notice && <p className="text-micro text-ink-muted">{notice}</p>}
              </div>
            )}
            <StagedCard />

            {open.length === 0 && notice && <p className="text-micro text-ink-muted">{notice}</p>}

            <ol className="flex flex-col gap-3" aria-label="Conversation">
              {messages.map((m) => (
                <Message key={m.id} m={m} />
              ))}
              {pending && (
                <li className="flex flex-col gap-1">
                  {pending.tools.map((t, i) => (
                    <span key={i} className="text-micro text-ink-faint">
                      {t.step ? t.label : `${t.label}…`}
                    </span>
                  ))}
                  {pending.text ? (
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink">{plain(pending.text)}</p>
                  ) : (
                    <span className="inline-flex items-center gap-2 text-xs text-ink-muted">
                      <Loader2 size={13} className="animate-spin" aria-hidden /> Thinking…
                    </span>
                  )}
                </li>
              )}
            </ol>
            {turnError && (
              <p role="alert" className="rounded-md bg-risk-soft px-3 py-2 text-xs text-ink">
                {turnError}
              </p>
            )}
            <div ref={bottom} />
          </div>
        )}
      </div>

      <div className="relative border-t border-border px-4 py-3">
        <ImportStatus state={imp.state} />
        {attachments.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-1">
            {attachments.map((a) => (
              <li key={a.id} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink">
                {a.kind === "version" ? (options?.versions.find((v) => v.id === a.id)?.title ?? a.title) : a.title}
                <button type="button" aria-label={`Remove ${a.title}`} onClick={() => setAttachments((l) => l.filter((x) => x.id !== a.id))} className="text-ink-muted hover:text-ink">
                  <X size={10} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {picker && options && <Picker options={options} onPick={attach} onClose={() => setPicker(false)} />}
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          rows={3}
          maxLength={8000}
          placeholder="Ask, or type @ to attach a resource or an earlier review…"
          aria-label="Message"
          className="w-full resize-none text-xs [field-sizing:fixed]"
          disabled={!data}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex gap-1">
            <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => (e.target.files?.[0] ? void imp.run(e.target.files[0]) : undefined, (e.target.value = ""))} />
            <Button type="button" size="sm" variant="ghost" disabled={imp.busy} onClick={() => fileInput.current?.click()} aria-label="Attach a file">
              <Paperclip size={13} aria-hidden />
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setPicker((p) => !p)} aria-label="Attach a resource or review">
              @
            </Button>
          </div>
          {pending ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => abort.current?.abort()}>
              <StopCircle size={13} aria-hidden /> Stop
            </Button>
          ) : (
            <Button type="button" size="sm" disabled={!text.trim() || !data} onClick={() => void send(text)}>
              <Send size={13} aria-hidden /> Send
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}

/** Claude is asked for plain text; markers it still writes are dropped, never rendered. */
const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{1,6}\s+/gm, "");

function Message({ m }: { m: ChatMessageView }) {
  if (m.role === "user")
    return (
      <li className="ml-8 self-end rounded-lg bg-navy px-3 py-2 text-xs text-white">
        <p className="whitespace-pre-wrap">{m.text}</p>
        {m.attachments.length > 0 && <p className="mt-1 text-micro opacity-80">Attached: {m.attachments.map((a) => a.title).join(", ")}</p>}
      </li>
    );
  return <li className="whitespace-pre-wrap text-xs leading-relaxed text-ink">{plain(m.text) || "…"}</li>;
}

function Checklist({ data, busy, note, onAcceptPriority, onAsk }: { data: ChatData; busy: boolean; note: string | null; onAcceptPriority: () => void; onAsk: (text: string) => void }) {
  const { steps, counts, published } = data.status;
  const next = steps.find((s) => !s.done);
  return (
    <section aria-label="Month checklist" className="rounded-lg border border-border bg-bg p-3">
      <p className="mb-2 text-xs font-semibold text-ink">Building the {data.period} review</p>
      <ol className="flex flex-col gap-1.5">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-2 text-xs">
            {s.done ? <CircleCheck size={13} aria-label="Done" className="mt-0.5 shrink-0 text-ok" /> : <span aria-label="To do" className={cn("mt-1 size-2.5 shrink-0 rounded-full border", s === next ? "border-gold bg-gold" : "border-ink-faint")} />}
            <span className={cn(s.done ? "text-ink-muted" : "text-ink")}>
              <span className="font-medium">{s.label}.</span> {s.detail}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {next?.key === "sources" && (
          <Button asChild size="sm" variant="secondary" className="h-7 text-micro">
            <Link href={`/resources?period=${data.period}`}>Open Resources</Link>
          </Button>
        )}
        {!published && counts.proposals > 0 && (
          <Button type="button" size="sm" variant="secondary" className="h-7 text-micro" disabled={busy} onClick={onAcceptPriority}>
            Accept {counts.proposals} from priority
          </Button>
        )}
        {QUICK.map((q) => (
          <Button key={q.label} type="button" size="sm" variant="ghost" className="h-7 text-micro" disabled={busy} onClick={() => onAsk(q.text)}>
            {q.label}
          </Button>
        ))}
      </div>
      {note && <p className="mt-2 text-micro text-ink-muted">{note}</p>}
    </section>
  );
}

function Picker({ options, onPick, onClose }: { options: ChatOptions; onPick: (a: ChatAttachment) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  const versions = options.versions.filter((v) => match(`${v.title} ${v.month}`)).slice(0, 30);
  const months = options.months.filter((m) => match(m.title)).slice(0, 12);
  return (
    <div role="dialog" aria-label="Attach" className="absolute bottom-full left-4 right-4 mb-2 max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-2 shadow-lg">
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder="Find a resource or month"
        aria-label="Find"
        className="mb-2 w-full rounded-md border border-border bg-bg px-2 py-1 text-xs"
      />
      <p className="px-1 text-micro font-semibold uppercase text-ink-faint">Resources</p>
      {versions.map((v) => (
        <button key={v.id} type="button" onClick={() => onPick({ kind: "version", id: v.id, title: v.title })} className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-surface-2">
          {v.title} <span className="text-ink-faint">· {v.month}</span>
        </button>
      ))}
      <p className="mt-2 px-1 text-micro font-semibold uppercase text-ink-faint">Reviews</p>
      {months.map((m) => (
        <button key={m.id} type="button" onClick={() => onPick({ kind: "review", id: m.id, title: m.title })} className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-surface-2">
          {m.title}
        </button>
      ))}
    </div>
  );
}
