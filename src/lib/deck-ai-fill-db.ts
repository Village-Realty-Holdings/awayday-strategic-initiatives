import { createHash } from "node:crypto";
import { AI_MODEL, complete } from "@/lib/ai";
import { AiBudgetExceededError, assertAiBudget } from "@/lib/ai-budget";
import { getAiFeatures } from "@/lib/ai-features";
import { chargeAiCall } from "@/lib/ai-rate-limit";
import { audit } from "@/lib/audit";
import { batchGaps, buildFillPrompt, checkFills, parseFillResponse, slideBlocks, type Gap } from "@/lib/deck-ai-fill";
import type { DeckContent } from "@/lib/deck-charters";
import { askableGaps, fillsOf, type AiFill } from "@/lib/deck-draft";
import { auditDeck, deckDraft, OPEN, withDeck } from "@/lib/deck-draft-db";
import { refreshInDraft } from "@/lib/deck-draft-plan";
import { loadDraftAccess } from "@/lib/plan-draft-access";
import type { DraftResult } from "@/lib/plan-draft-db";
import { PptxError, readPptx, type Slide } from "@/lib/pptx";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";
import { getAttachment, type Bucket } from "@/lib/storage";

// ---------------------------------------------------------------------------
// "Fill gaps with AI" on a deck review (scope A-2): run only when an admin
// presses it, only with AI features on and the plan draft on. Claude is asked
// about the charter fields the parser left blank, about ten slides a call, and
// each answer is checked against its own slide (deck-ai-fill.ts). What passes
// is stored as deck items with origin AI and their quote.
//
// Nothing here changes the draft or live. An AI item enters the draft only when
// someone accepts it, one at a time (acceptDeckItems), and reaches live only
// through an admin publish that confirms it (publishDraft).
//
// The model runs outside any transaction, so it never holds the draft's lock;
// what each call found is stored under the lock as soon as it answers, for the
// gaps still open by then, with one audit row per call.
// ---------------------------------------------------------------------------

/** Room for GAPS_PER_CALL fills, each with its longest value and quote; it takes well under TIMEOUT_MS to write. */
const MAX_OUTPUT_TOKENS = 8_000;
const TIMEOUT_MS = 3 * 60_000;
const FORBIDDEN = "Only admins can review charter decks.";
const NO_DRAFT = "Filling gaps with AI adds proposals for the plan draft, which is off.";
const NO_FILE = "This deck's file isn't kept in the app (it was uploaded as a SharePoint link), so its slides can't be read again. Upload the file itself to fill its gaps with AI.";
const FILE_GONE = "This deck's stored file can't be read. Upload the deck again to fill its gaps with AI.";
const CALL_FAILED = "Claude could not be reached. Try again later.";
const UNREADABLE = "Claude's answer couldn't be read.";
/** Some calls' answers couldn't be read; the others' finds are stored. */
const unreadableSome = (n: number, calls: number) => `Claude's answer couldn't be read for ${n} of the ${calls} calls; the slides they covered stay blank. Fill gaps again to retry them.`;

/** `stopped`: why the run ended before its last call; what it found by then is stored. */
export type AiFillRun = { calls: number; items: number; dropped: number; stopped: string | null };

/** The stored deck's slides, read again from its file, which must still be the one that was reviewed. */
async function readSlides(deck: { storageKey: string | null; contentHash: string }, bucket?: Bucket): Promise<Map<number, Slide> | string> {
  if (!deck.storageKey) return NO_FILE;
  try {
    const object = await getAttachment(deck.storageKey, bucket);
    if (!object) return FILE_GONE;
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== deck.contentHash) return FILE_GONE;
    return new Map((await readPptx(bytes)).map((s) => [s.number, s]));
  } catch (e) {
    if (e instanceof PptxError) return FILE_GONE;
    throw e;
  }
}

/** One call to Claude for one batch of gaps: the fills that passed the checks, how many didn't, and `unreadable` when the answer couldn't be read at all. */
async function askBatch(actor: Actor, gaps: readonly Gap[], slides: ReadonlyMap<number, Slide>): Promise<{ fills: AiFill[]; dropped: number; stopped: string | null; unreadable?: boolean }> {
  const { system, user } = buildFillPrompt(gaps, slides);
  // No retries: each call was charged to the rate limit once.
  const answer = parseFillResponse(await complete({ system, user, maxTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS, maxRetries: 0, context: { module: "INITIATIVES", feature: "deck-ai-fill", userId: actor.id } }));
  // An answer that isn't the JSON asked for (cut off, say) gives nothing: the checks never saw a value.
  if (!answer.ok) return { fills: [], dropped: 0, stopped: null, unreadable: true };
  const { kept, dropped } = checkFills(answer.fills, gaps, slides);
  const at = new Date().toISOString();
  return { fills: kept.map((f) => ({ ...f, model: AI_MODEL, at })), dropped: dropped.length + answer.dropped.length, stopped: null };
}

/** Asks Claude for the deck's blank charter fields and stores what it can quote as proposals. Admins only. */
export async function fillDeckGaps(actor: Actor, id: unknown, bucket?: Bucket): Promise<DraftResult<AiFillRun>> {
  const draft = await deckDraft(prisma);
  // From the person's own row (read again in the transaction that stores): a session's role may be out of date.
  if (!(await loadDraftAccess(prisma, actor, draft?.plan.id ?? "")).admin) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof id !== "string" || !id) return { ok: false, error: "Not found.", status: 404 };
  const off = async () => {
    const ai = await getAiFeatures();
    return ai.available ? null : (ai.reason ?? "AI features are unavailable.");
  };
  const unavailable = await off();
  if (unavailable) return { ok: false, error: unavailable, status: 409 };
  if (!draft) return { ok: false, error: NO_DRAFT, status: 409 };
  const deck = await prisma.deckExtraction.findUnique({
    where: { id },
    select: { status: true, planCode: true, storageKey: true, contentHash: true, content: true, items: { where: { origin: "AI" }, take: 2000, select: { origin: true, evidence: true } } },
  });
  if (!deck) return { ok: false, error: "Not found.", status: 404 };
  if (!OPEN.includes(deck.status)) return { ok: false, error: "This deck review is closed.", status: 409 };
  if (deck.planCode !== draft.plan.code) return { ok: false, error: `This deck was read against ${deck.planCode}, not ${draft.plan.code}. Upload it again.`, status: 409 };
  const content = deck.content as unknown as DeckContent;
  const open = askableGaps(content, fillsOf(deck.items));
  if (open.length === 0) return { ok: false, error: "This deck has no blank charter fields left to fill.", status: 409 };
  const slides = await readSlides(deck, bucket);
  if (typeof slides === "string") return { ok: false, error: slides, status: 409 };
  // A slide with no text the model may see has nothing to quote.
  const gaps = open.filter((g) => slides.has(g.slide) && slideBlocks(slides.get(g.slide)!).length > 0);
  if (gaps.length === 0) return { ok: false, error: "The slides with blank fields have no text to read.", status: 409 };

  const run = { calls: 0, items: 0, dropped: 0 };
  /** Stores one call's fills and its audit row, so nothing a later call or a cancelled request does can lose them. */
  const store = async (fills: readonly AiFill[], dropped: number): Promise<DraftResult<{ items: number }>> => {
    const counts = { model: AI_MODEL, calls: 1, items: 0, dropped };
    // The call was made, so it is on record even when its fills can't be stored.
    const record = (why: object) => audit(actor.id, "UPDATE", "DeckExtraction", id, { after: { aiFill: counts, ...why } });
    let saved: DraftResult<{ items: number }>;
    try {
      saved = await withDeck(actor, id, async (tx, row, draftId, aiOn) => {
        // Another run may have filled some of these meanwhile: the first one stands.
        const still = new Set(askableGaps(content, fillsOf(row.items)).map((g) => `${g.slide}:${g.field}`));
        const added = fills.filter((f) => still.has(`${f.slide}:${f.field}`));
        const summary = { model: AI_MODEL, calls: run.calls, items: run.items + added.length, dropped: run.dropped + dropped };
        const { aiRunAt } = await tx.deckExtraction.findUniqueOrThrow({ where: { id: row.id }, select: { aiRunAt: true } });
        await tx.deckExtraction.update({ where: { id: row.id }, data: { aiRunAt: new Date(), aiRunBy: actor.name, aiSummary: summary } });
        await auditDeck(tx, actor, row.id, { aiRunAt: aiRunAt?.toISOString() ?? null }, { aiFill: { ...counts, items: added.length } });
        await refreshInDraft(tx, row.id, draftId, actor.name, { added, aiOn });
        return { items: added.length };
      });
    } catch (e) {
      await record({ failed: true });
      throw e;
    }
    if (!saved.ok) await record({ refused: saved.error });
    return saved;
  };

  let stopped: string | null = null;
  let unreadable = 0;
  for (const batch of batchGaps(gaps)) {
    // Before each call: the switch may have gone off, the month's budget may be spent (checked before the charge, so a
    // call that is never made isn't counted), and each call counts against the shared limit.
    stopped = await off();
    if (!stopped) {
      try {
        await assertAiBudget();
      } catch (e) {
        if (!(e instanceof AiBudgetExceededError)) throw e;
        stopped = e.message;
      }
    }
    stopped ??= await chargeAiCall(actor.id);
    if (stopped) break;
    let answer: Awaited<ReturnType<typeof askBatch>>;
    try {
      answer = await askBatch(actor, batch, slides);
    } catch (e) {
      if (e instanceof AiBudgetExceededError) {
        stopped = e.message;
        break;
      }
      // The real error stays in the server log; it never holds slide text.
      console.error("[deck-ai-fill]", e);
      answer = { fills: [], dropped: 0, stopped: CALL_FAILED };
    }
    run.calls++;
    const saved = await store(answer.fills, answer.dropped);
    // What earlier calls found is stored: say so beside the refusal.
    if (!saved.ok) return run.items > 0 ? { ...saved, error: `${saved.error} The ${run.items} AI ${run.items === 1 ? "value" : "values"} found before that ${run.items === 1 ? "is" : "are"} saved.` } : saved;
    run.items += saved.items;
    run.dropped += answer.dropped;
    // An answer that can't be read (cut off, or prose) loses its own batch only: the batches are worked out the same
    // way every run, so stopping here would keep every later slide from ever being asked.
    if (answer.unreadable) unreadable++;
    stopped = answer.stopped;
    if (stopped) break;
  }
  // Nothing was asked: a refusal, not a run.
  if (run.calls === 0) return { ok: false, error: stopped ?? CALL_FAILED, status: 429 };
  const unread = unreadable === 0 ? null : run.calls === 1 ? UNREADABLE : unreadableSome(unreadable, run.calls);
  return { ok: true, ...run, stopped: stopped && unread ? `${stopped} ${unread}` : (stopped ?? unread) };
}
