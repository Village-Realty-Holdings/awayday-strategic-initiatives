import { createHash } from "node:crypto";
import { AI_MODEL, complete } from "@/lib/ai";
import { AiBudgetExceededError } from "@/lib/ai-budget";
import { getAiFeatures } from "@/lib/ai-features";
import { chargeAiCall } from "@/lib/ai-rate-limit";
import { audit } from "@/lib/audit";
import { batchGaps, buildFillPrompt, checkFills, parseFillResponse, slideBlocks, type Gap } from "@/lib/deck-ai-fill";
import type { DeckContent } from "@/lib/deck-charters";
import { askableGaps, fillsOf, type AiFill } from "@/lib/deck-draft";
import { auditDeck, deckDraft, OPEN, withDeck } from "@/lib/deck-draft-db";
import { refreshInDraft } from "@/lib/deck-draft-plan";
import { mayWriteDraft, type DraftResult } from "@/lib/plan-draft-db";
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
// what it found is stored under the lock, for the gaps still open by then.
// ---------------------------------------------------------------------------

const MAX_OUTPUT_TOKENS = 8_000;
const TIMEOUT_MS = 3 * 60_000;
const FORBIDDEN = "Only admins can review charter decks.";
const NO_DRAFT = "Filling gaps with AI adds proposals for the plan draft, which is off.";
const NO_FILE = "This deck's file isn't kept in the app (it was uploaded as a SharePoint link), so its slides can't be read again. Upload the file itself to fill its gaps with AI.";
const FILE_GONE = "This deck's stored file can't be read. Upload the deck again to fill its gaps with AI.";
const CALL_FAILED = "Claude could not be reached. Try again later.";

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

/** One call to Claude for one batch of gaps: the fills that passed the checks, and how many didn't. */
async function askBatch(actor: Actor, gaps: readonly Gap[], slides: ReadonlyMap<number, Slide>): Promise<{ fills: AiFill[]; dropped: number }> {
  const { system, user } = buildFillPrompt(gaps, slides);
  // No retries: each call was charged to the rate limit once.
  const answer = parseFillResponse(await complete({ system, user, maxTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS, maxRetries: 0, context: { module: "INITIATIVES", feature: "deck-ai-fill", userId: actor.id } }));
  // An answer that isn't the JSON asked for gives nothing (and counts as one drop).
  if (!answer.ok) return { fills: [], dropped: 1 };
  const { kept, dropped } = checkFills(answer.fills, gaps, slides);
  const at = new Date().toISOString();
  return { fills: kept.map((f) => ({ ...f, model: AI_MODEL, at })), dropped: dropped.length + answer.dropped.length };
}

/** Asks Claude for the deck's blank charter fields and stores what it can quote as proposals. Admins only. */
export async function fillDeckGaps(actor: Actor, id: unknown, bucket?: Bucket): Promise<DraftResult<AiFillRun>> {
  if (!mayWriteDraft(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof id !== "string" || !id) return { ok: false, error: "Not found.", status: 404 };
  const off = async () => {
    const ai = await getAiFeatures();
    return ai.available ? null : (ai.reason ?? "AI features are unavailable.");
  };
  const unavailable = await off();
  if (unavailable) return { ok: false, error: unavailable, status: 409 };
  const draft = await deckDraft(prisma);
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

  const found: AiFill[] = [];
  let calls = 0;
  let dropped = 0;
  let stopped: string | null = null;
  for (const batch of batchGaps(gaps)) {
    // Before each call: the switch may have gone off, and each call counts against the shared limit.
    stopped = (await off()) ?? (await chargeAiCall(actor.id));
    if (stopped) break;
    try {
      const r = await askBatch(actor, batch, slides);
      calls++;
      found.push(...r.fills);
      dropped += r.dropped;
    } catch (e) {
      if (e instanceof AiBudgetExceededError) stopped = e.message;
      else {
        // The real error stays in the server log; it never holds slide text.
        console.error("[deck-ai-fill]", e);
        calls++;
        stopped = CALL_FAILED;
      }
      break;
    }
  }
  // Nothing was asked: a refusal, not a run.
  if (calls === 0) return { ok: false, error: stopped ?? CALL_FAILED, status: 429 };

  const saved = await withDeck(actor, id, async (tx, row, draftId) => {
    // Another run may have filled some of these meanwhile: the first one stands.
    const still = new Set(askableGaps(content, fillsOf(row.items)).map((g) => `${g.slide}:${g.field}`));
    const added = found.filter((f) => still.has(`${f.slide}:${f.field}`));
    const summary = { model: AI_MODEL, calls, items: added.length, dropped };
    const { aiRunAt } = await tx.deckExtraction.findUniqueOrThrow({ where: { id: row.id }, select: { aiRunAt: true } });
    await tx.deckExtraction.update({ where: { id: row.id }, data: { aiRunAt: new Date(), aiRunBy: actor.name, aiSummary: summary } });
    await auditDeck(tx, actor, row.id, { aiRunAt: aiRunAt?.toISOString() ?? null }, { aiFill: summary });
    await refreshInDraft(tx, row.id, draftId, actor.name, added);
    return { items: added.length };
  });
  if (!saved.ok) {
    // The calls were made, so the run is on record even when the deck moved on and nothing was stored.
    await audit(actor.id, "UPDATE", "DeckExtraction", id, { after: { aiFill: { model: AI_MODEL, calls, items: 0, dropped }, refused: saved.error } });
    return saved;
  }
  return { ok: true, calls, items: saved.items, dropped, stopped };
}
