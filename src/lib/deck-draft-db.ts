import type { Prisma } from "@/generated/prisma/client";
import { deckLabels, NEW_SI, type DeckContent, type DeckMapping, type StoredPlan } from "@/lib/deck-charters";
import { isAiKey, isProposal, isWaiting, itemToken, namesRetirement, PROPOSES, proposalState, quoteNote, retireChange, retiringCode, sameProposal, storedFromState, type Proposal } from "@/lib/deck-draft";
import { DECK_SELECT, deckChanges, readDeckInDraft, refreshInDraft, type DeckInDraft, type DeckRow } from "@/lib/deck-draft-plan";
import { activeDraft, addChangesIn, DraftRefused, hold, loadDraft, MAX_CHANGES_PER_CALL, run, undoChangesIn, type DraftResult, type NewChange, type Tx } from "@/lib/plan-draft-db";
import { loadDraftAccess } from "@/lib/plan-draft-access";
import { getAiFeatures } from "@/lib/ai-features";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// Deck review into the plan draft (design §8; PR P5), while the `plan.draft`
// setting is on and the active plan has a draft. Nothing here writes live:
// accepting a proposal adds a draft change, and an admin publishes the draft.
//
// Every write takes the draft's lock first (design §6: a deck and the draft
// share it), so the draft can't move while a deck is compared with it, and two
// people can't accept the same proposal. Deck work is for admins (P6 opened the
// draft's own edits to others, not the deck review).
// An AI-inferred proposal (deck-ai-fill-db.ts) is accepted the same way, but
// only on its own, with AI features on, and its change is marked aiInferred.
// ---------------------------------------------------------------------------

export const OPEN = ["DRAFT", "IN_DRAFT"];
/** At most this many of the open decks' changes are read for the list's counts. */
const MAX_STANDING = 20_000;
const FORBIDDEN = "Only admins can review charter decks.";
export const STALE = "The draft changed since this proposal was worked out. Compare with the draft again, then decide.";
export const CHANGED = "This item changed since you opened the page; refresh and review it again.";

/** The active plan's draft, while the setting is on; null means the deck review works against live, as before. */
export const deckDraft = activeDraft;

/** The draft as the stored plan a new upload is matched against. */
export async function draftStoredPlan(db: Tx, draft: { draftId: string; plan: { code: string; title: string } }): Promise<StoredPlan> {
  const loaded = await loadDraft(db, draft.draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  return storedFromState(loaded.state, draft.plan).plan;
}

/** Runs one deck write under the draft's lock, with the deck read after it. `aiOn`: AI features are on. */
export async function withDeck<T extends object>(actor: Actor, id: unknown, work: (tx: Tx, deck: DeckRow, draftId: string, aiOn: boolean) => Promise<T>): Promise<DraftResult<T>> {
  const aiOn = (await getAiFeatures()).available;
  return run(async (tx) => {
    const draft = await deckDraft(tx);
    // From the person's own row, in this transaction: a session's role may be out of date.
    if (!(await loadDraftAccess(tx, actor, draft?.plan.id ?? "")).admin) throw new DraftRefused(FORBIDDEN, 403);
    if (typeof id !== "string" || !id) throw new DraftRefused("Not found.", 404);
    if (!draft) throw new DraftRefused("The plan draft is switched off.", 403);
    // Held, not bumped: a comparison or a rejection changes nothing in the draft, and an accept or undo bumps the revision itself.
    await hold(tx, draft.draftId);
    // The deck's row is locked too, while it is open: a discard (which doesn't
    // take the draft's lock) lands before this and refuses it, or waits for it.
    const { count } = await tx.deckExtraction.updateMany({ where: { id, status: { in: OPEN } }, data: { updatedAt: new Date() } });
    const deck = await tx.deckExtraction.findUnique({ where: { id }, select: DECK_SELECT });
    if (!deck) throw new DraftRefused("Not found.", 404);
    if (count === 0) throw new DraftRefused("This deck review is closed.");
    if (deck.draftId && deck.draftId !== draft.draftId) throw new DraftRefused("This deck belongs to another plan's draft.");
    return work(tx, deck, draft.draftId, aiOn);
  }, 60_000);
}

export const auditDeck = (tx: Tx, actor: Actor, deckId: string, before: object, after: object) =>
  tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "DeckExtraction", entityId: deckId, before: before as Prisma.InputJsonValue, after: after as Prisma.InputJsonValue } });

/** Compares the deck with the draft as it is now. */
export const refreshDeckDraft = (actor: Actor, id: unknown) => withDeck(actor, id, (tx, deck, draftId, aiOn) => refreshInDraft(tx, deck.id, draftId, actor.name, { aiOn }));

/** The chosen items, each with the token of what its page showed: form fields in the same order. */
function readChosen(keys: unknown, tokens: unknown): Map<string, unknown> {
  if (!Array.isArray(keys)) return new Map();
  const list: unknown[] = Array.isArray(tokens) ? tokens : [];
  return new Map(keys.flatMap((k, i): [string, unknown][] => (typeof k === "string" && k !== "" ? [[k, list[i]]] : [])));
}

/**
 * The proposal as it is now, when it is what the person saw (design §6):
 * - the stored row is out of date: comparing again shows what it is now;
 * - the stored row is right but isn't what their page showed: reloading does.
 */
function seenProposal(deck: DeckRow, now: DeckInDraft, key: string, token: unknown): Proposal {
  const item = deck.items.find((i) => i.key === key);
  if (!item || !isProposal(item.status)) throw new DraftRefused(CHANGED);
  const fresh = now.items.find((i) => i.key === key);
  if (!fresh || !isProposal(fresh.status) || !sameProposal(item, fresh)) throw new DraftRefused(`${STALE} (${item.target})`);
  if (token !== itemToken(fresh)) throw new DraftRefused(`${CHANGED} (${item.target})`);
  return fresh;
}

const priorDecisions = (items: DeckRow["items"]) => items.map((i) => ({ key: i.key, decision: i.decision, decidedBy: i.decidedBy, decidedAt: i.decidedAt?.toISOString() ?? null, changeId: i.changeId }));

export type RetirementInput = { reason: unknown; effectiveDate?: unknown; noteSlide?: unknown };

/** The retirement an admin filled in: a reason always, the deck's date unless they give one, and the note it is based on. */
function readRetirement(deck: DeckRow, input: RetirementInput | undefined): { reason: string; effectiveDate: string; noteSlide: number | null } {
  const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new DraftRefused("Give the reason for the retirement.", 400);
  const given = typeof input?.effectiveDate === "string" ? input.effectiveDate.trim() : "";
  const effectiveDate = given || deckLabels(deck.fileName).deckDate;
  if (!effectiveDate) throw new DraftRefused("Give the retirement day: the deck's file name has no date.", 400);
  const slide = input?.noteSlide === undefined || input.noteSlide === null || input.noteSlide === "" ? null : Number(input.noteSlide);
  return { reason, effectiveDate, noteSlide: slide };
}

/**
 * Accepts proposals into the draft as one batch (one change when there is one).
 * Each is worked out again from the draft as it is now: one whose draft value,
 * or the deck's value, is no longer what the person saw refuses the whole call.
 * A retirement is accepted on its own, with its own reason; an AI-inferred
 * value on its own too, so each is checked against its quote.
 */
export async function acceptDeckItems(actor: Actor, input: { id: unknown; keys: unknown; tokens: unknown; retirement?: RetirementInput }): Promise<DraftResult<{ accepted: number; changeIds: string[] }>> {
  const chosen = readChosen(input.keys, input.tokens);
  const keys = [...chosen.keys()];
  const ai = keys.some(isAiKey);
  const aiFeatures = ai ? await getAiFeatures() : null;
  return withDeck(actor, input.id, async (tx, deck, draftId, aiOn) => {
    if (aiFeatures && !aiFeatures.available) throw new DraftRefused(aiFeatures.reason ?? "AI features are unavailable.", 409);
    if (keys.length === 0) throw new DraftRefused("Nothing chosen.", 400);
    if (keys.length > MAX_CHANGES_PER_CALL) throw new DraftRefused(`At most ${MAX_CHANGES_PER_CALL} proposals at once.`, 400);
    if (keys.length > 1 && keys.some((k) => retiringCode(k))) throw new DraftRefused("Retire one SI at a time, with its own reason.", 400);
    if (keys.length > 1 && ai) throw new DraftRefused("Accept AI-inferred values one at a time, each checked against its slide.", 400);
    const now = await readDeckInDraft(tx, deck, draftId, actor.name, { aiOn });
    const stored = new Map(deck.items.map((i) => [i.key, i]));
    const active = new Set(now.changes.filter((c) => !c.undone).map((c) => c.id));
    const content = deck.content as unknown as DeckContent;

    const changes: NewChange[] = keys.map((key) => {
      const item = stored.get(key);
      const label = item?.target ?? key;
      if (item?.decision === "REJECT") throw new DraftRefused(`${label} was rejected or kept; clear that first.`);
      if (item?.changeId && active.has(item.changeId)) throw new DraftRefused(`${label} is already in the draft.`);
      const f = seenProposal(deck, now, key, chosen.get(key));
      if (f.problem && !(f.unlessWith && chosen.has(f.unlessWith))) throw new DraftRefused(`${label}: ${f.problem}`);
      const code = retiringCode(key);
      if (code) {
        const r = readRetirement(deck, input.retirement);
        const slide = f.status === "RETIRE" ? f.slide : r.noteSlide;
        const charter = slide === null ? undefined : content.charters.find((c) => c.slide === slide);
        if (slide !== null && (!charter?.notes || !namesRetirement(charter))) throw new DraftRefused("That slide has no note naming a retirement or a merge.", 400);
        const change = retireChange(now.loaded.state, code, { effectiveDate: r.effectiveDate, reason: r.reason, note: charter?.notes ? quoteNote(charter.slide, charter.notes) : null });
        return { ...change, expectedBefore: change.before, deck: { itemKey: key, slide } };
      }
      if (!f.change || (f.origin === "AI") !== ai) throw new DraftRefused(`${label} can't be accepted.`, 400);
      return { ...f.change, expectedBefore: f.change.before, deck: { itemKey: key, slide: f.slide } };
    });

    let added: Awaited<ReturnType<typeof addChangesIn>>;
    try {
      added = await addChangesIn(tx, actor, draftId, changes, { source: "DECK", deck: { extractionId: deck.id }, aiInferred: ai });
    } catch (e) {
      // Name the proposal the draft refused.
      if (e instanceof DraftRefused && e.conflict?.index !== undefined) throw new DraftRefused(`${stored.get(keys[e.conflict.index])!.target}: ${e.message}`, e.status, e.conflict);
      throw e;
    }

    // A new SI's slide updates it from now on.
    const mapping = { ...(deck.mapping as DeckMapping) };
    for (const c of changes) if (c.field === "create" && c.deck?.slide != null) mapping[c.deck.slide] = c.key;
    await tx.deckExtraction.update({ where: { id: deck.id }, data: { draftId, status: "IN_DRAFT", mapping } });
    await auditDeck(tx, actor, deck.id, { status: deck.status, draftId: deck.draftId, items: priorDecisions(keys.map((k) => stored.get(k)!)) }, { status: "IN_DRAFT", draftId, accepted: keys, changes: added.ids, batchId: added.batchId });
    // Links each item to its change, by its key, with who accepted it.
    await refreshInDraft(tx, deck.id, draftId, actor.name, { aiOn });
    return { accepted: keys.length, changeIds: added.ids };
  });
}

/** Rejects proposals (keeps a missing SI), or clears that. Only marks them; the draft is untouched. */
export function rejectDeckItems(actor: Actor, input: { id: unknown; keys: unknown; tokens: unknown; decision: "REJECT" | "CLEAR" }): Promise<DraftResult<{ decided: number }>> {
  return withDeck(actor, input.id, async (tx, deck, draftId, aiOn) => {
    const chosen = readChosen(input.keys, input.tokens);
    if (chosen.size === 0) throw new DraftRefused("Nothing chosen.", 400);
    if (chosen.size > 1000) throw new DraftRefused("At most 1000 proposals at once.", 400);
    const now = await readDeckInDraft(tx, deck, draftId, actor.name, { aiOn });
    const items = deck.items.filter((i) => chosen.has(i.key));
    const active = new Set(now.changes.filter((c) => !c.undone).map((c) => c.id));
    const accepted = items.find((i) => i.changeId && active.has(i.changeId));
    if (accepted) throw new DraftRefused(`${accepted.target} is in the draft; undo it first.`);
    for (const [key, token] of chosen) seenProposal(deck, now, key, token);
    const clear = input.decision === "CLEAR";
    const { count } = await tx.deckExtractionItem.updateMany({
      where: { extractionId: deck.id, key: { in: items.map((i) => i.key) } },
      data: clear ? { decision: null, decidedBy: null, decidedAt: null } : { decision: "REJECT", decidedBy: actor.name, decidedAt: new Date() },
    });
    await auditDeck(tx, actor, deck.id, { items: priorDecisions(items) }, { decision: input.decision, keys: items.map((i) => i.key), count });
    // A rejected new SI gives its code back to the next one; a rejected AI value, its slot back to the slide's blank.
    if (items.some((i) => i.key.startsWith("create:")) || deck.items.some((i) => i.origin === "AI")) await refreshInDraft(tx, deck.id, draftId, actor.name, { aiOn });
    return { decided: count };
  });
}

/** Undoes the draft change an accepted proposal became (with its batch), so the proposal is open again. */
export function undoDeckItem(actor: Actor, input: { id: unknown; key: unknown; changeId: unknown }): Promise<DraftResult<{ undone: number }>> {
  return withDeck(actor, input.id, async (tx, deck, draftId, aiOn) => {
    const item = deck.items.find((i) => i.key === input.key);
    // Only the change their page showed: undone and accepted again since, it is another one.
    if (!item?.changeId || item.changeId !== input.changeId) throw new DraftRefused(item ? `${CHANGED} (${item.target})` : CHANGED);
    // A published change isn't among the draft's own any more, so the undo below wouldn't find it.
    const change = await tx.planChange.findUnique({ where: { id: item.changeId }, select: { releaseId: true } });
    if (change?.releaseId) throw new DraftRefused("That change is published; restore an earlier version instead.");
    let ids: string[];
    try {
      ({ ids } = await undoChangesIn(tx, actor, draftId, [item.changeId]));
    } catch (e) {
      // This page undoes one proposal's change; the ones that depend on it are undone together on the Changes list.
      if (e instanceof DraftRefused && e.conflict?.cascade) throw new DraftRefused(`${e.message} The plan draft's Changes list undoes them together.`, e.status, e.conflict);
      throw e;
    }
    await refreshInDraft(tx, deck.id, draftId, actor.name, { aiOn });
    return { undone: ids.length };
  });
}

export type MapInput = {
  id: unknown;
  slide: unknown;
  code: unknown;
  /** The SI (or "new") the page showed the slide mapped to. */
  from?: unknown;
  /** From "Not in deck": the SI's item and its token. */
  key?: unknown;
  token?: unknown;
};

/** Points a charter slide at an SI in the draft, or at a new one, and compares again. */
export function mapDeckSlide(actor: Actor, input: MapInput): Promise<DraftResult> {
  return withDeck(actor, input.id, async (tx, deck, draftId, aiOn) => {
    const slide = Number(input.slide);
    const content = deck.content as unknown as DeckContent;
    const mapping = deck.mapping as DeckMapping;
    if (!content.charters.some((c) => c.slide === slide)) throw new DraftRefused("Unknown slide.", 400);
    const now = await readDeckInDraft(tx, deck, draftId, actor.name, { aiOn });
    const code = input.code;
    if (typeof code !== "string" || (code !== NEW_SI && !Object.hasOwn(now.loaded.state.sis, code))) throw new DraftRefused("Choose an initiative in the draft.", 400);
    if (input.from !== (mapping[slide] ?? NEW_SI)) throw new DraftRefused(`${CHANGED} (slide ${slide})`);
    if (typeof input.key === "string" && input.key !== "") {
      if (retiringCode(input.key) !== code) throw new DraftRefused("Choose an initiative in the draft.", 400);
      seenProposal(deck, now, input.key, input.token);
    }
    const create = now.changes.find((c) => c.itemKey === `create:slide${slide}` && !c.undone && !c.released);
    if (create && create.targetKey !== code) throw new DraftRefused(`Slide ${slide} was accepted as the new ${create.targetKey}; undo that first.`);
    await tx.deckExtraction.update({ where: { id: deck.id }, data: { mapping: { ...mapping, [slide]: code } } });
    await auditDeck(tx, actor, deck.id, { slide, code: mapping[slide] ?? null }, { slide, code });
    await refreshInDraft(tx, deck.id, draftId, actor.name, { aiOn });
    return {};
  });
}

/**
 * How many proposals of each open deck wait for a decision, as its page counts
 * them: against the draft, one whose change was undone waits again (and one only
 * approved before the draft still has to be accepted). A deck that isn't
 * against the draft waits only while it is in review, and for the values that
 * review decides. AI proposals count only where they can be decided: against
 * the draft, with AI features on.
 */
export async function deckWaiting(db: Tx, decks: readonly { id: string; planCode: string; status: string }[]): Promise<Map<string, number>> {
  const opened = decks.filter((d) => OPEN.includes(d.status));
  if (opened.length === 0) return new Map();
  const draft = await deckDraft(db);
  const againstDraft = new Set(opened.filter((d) => d.planCode === draft?.plan.code).map((d) => d.id));
  const ids = opened.filter((d) => againstDraft.has(d.id) || d.status === "DRAFT").map((d) => d.id);
  if (ids.length === 0) return new Map();
  const ai = (await getAiFeatures()).available;
  const items = await db.deckExtractionItem.findMany({
    where: { extractionId: { in: ids }, status: { in: [...PROPOSES] }, OR: [{ decision: null }, { decision: "APPROVE" }] },
    take: ids.length * 2000,
    select: { extractionId: true, status: true, origin: true, decision: true, changeId: true },
  });
  const standing = await db.planChange.findMany({ where: { deckExtractionId: { in: [...againstDraft] }, undoneAt: null }, take: MAX_STANDING, select: { id: true, releaseId: true } });
  const change = new Map(standing.map((c) => [c.id, c.releaseId ? ("published" as const) : ("active" as const)]));
  const out = new Map(ids.map((id) => [id, 0]));
  for (const i of items) {
    const waits = againstDraft.has(i.extractionId)
      ? (ai || i.origin !== "AI") && isWaiting(proposalState(i.decision, i.changeId ? (change.get(i.changeId) ?? "undone") : undefined))
      : i.origin !== "AI" && i.status !== "MISSING" && i.decision === null;
    if (waits) out.set(i.extractionId, out.get(i.extractionId)! + 1);
  }
  return out;
}

export type DeckDraftView = {
  /** The draft can't be read (its message): the page says so, and nothing can be decided. */
  error?: string;
  draftId: string;
  sis: StoredPlan["sis"];
  areas: StoredPlan["areas"];
  /** What became of each accepted proposal's change, by change id. */
  changes: Record<string, "active" | "published" | "undone">;
};

/** What the deck page needs about the draft; null when the review works against live. */
export async function loadDeckDraftView(deck: { id: string; planCode: string; status: string }): Promise<DeckDraftView | null> {
  if (!OPEN.includes(deck.status)) return null;
  return prisma.$transaction(
    async (tx) => {
      const draft = await deckDraft(tx);
      if (!draft || draft.plan.code !== deck.planCode) return null;
      let stored: StoredPlan;
      try {
        stored = await draftStoredPlan(tx, draft);
      } catch (e) {
        if (e instanceof DraftRefused) return { error: e.message, draftId: draft.draftId, sis: [], areas: [], changes: {} };
        throw e;
      }
      const changes = await deckChanges(tx, deck.id, draft.draftId);
      return { draftId: draft.draftId, sis: stored.sis, areas: stored.areas, changes: Object.fromEntries(changes.map((c) => [c.id, c.undone ? "undone" : c.released ? "published" : "active"])) };
    },
    { isolationLevel: "RepeatableRead", timeout: 30_000 },
  );
}
