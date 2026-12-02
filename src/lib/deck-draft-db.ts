import type { Prisma } from "@/generated/prisma/client";
import { deckLabels, NEW_SI, type DeckContent, type DeckMapping, type StoredPlan } from "@/lib/deck-charters";
import { isProposal, namesRetirement, quoteNote, retireChange, retiringCode, sameProposal, storedFromState } from "@/lib/deck-draft";
import { DECK_SELECT, deckChanges, readDeckInDraft, refreshInDraft, type DeckRow } from "@/lib/deck-draft-plan";
import { addChangesIn, DraftRefused, loadDraft, lock, MAX_CHANGES_PER_CALL, mayWriteDraft, planDraftEnabled, run, undoChangesIn, type DraftResult, type NewChange, type Tx } from "@/lib/plan-draft-db";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// Deck review into the plan draft (design §8; PR P5), while the `plan.draft`
// setting is on and the active plan has a draft. Nothing here writes live:
// accepting a proposal adds a draft change, and an admin publishes the draft.
//
// Every write takes the draft's lock first (design §6: a deck and the draft
// share it), so the draft can't move while a deck is compared with it, and two
// people can't accept the same proposal. Permissions are the draft's own:
// addChangesIn and undoChangesIn check them; mapping stays with admins.
// ---------------------------------------------------------------------------

const OPEN = ["DRAFT", "IN_DRAFT"];
const FORBIDDEN = "Only admins can review charter decks.";
export const STALE = "The draft changed since this proposal was worked out. Compare with the draft again, then decide.";

/** The active plan's draft, while the setting is on; null means the deck review works against live, as before. */
export async function deckDraft(db: Tx): Promise<{ draftId: string; plan: { id: string; code: string; title: string } } | null> {
  if (!(await planDraftEnabled(db))) return null;
  const plan = await db.planVersion.findFirst({ where: { active: true }, orderBy: { updatedAt: "desc" }, select: { id: true, code: true, title: true } });
  if (!plan) return null;
  const draft = await db.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true } });
  return draft ? { draftId: draft.id, plan } : null;
}

/** The draft as the stored plan a new upload is matched against. */
export async function draftStoredPlan(db: Tx, draft: { draftId: string; plan: { code: string; title: string } }): Promise<StoredPlan> {
  const loaded = await loadDraft(db, draft.draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  return storedFromState(loaded.state, draft.plan).plan;
}

/** Runs one deck write under the draft's lock, with the deck read after it. */
function withDeck<T extends object>(actor: Actor, id: unknown, work: (tx: Tx, deck: DeckRow, draftId: string) => Promise<T>): Promise<DraftResult<T>> {
  return run(async (tx) => {
    if (!mayWriteDraft(actor)) throw new DraftRefused(FORBIDDEN, 403);
    if (typeof id !== "string" || !id) throw new DraftRefused("Not found.", 404);
    const draft = await deckDraft(tx);
    if (!draft) throw new DraftRefused("The plan draft is switched off.", 403);
    await lock(tx, draft.draftId);
    const deck = await tx.deckExtraction.findUnique({ where: { id }, select: DECK_SELECT });
    if (!deck) throw new DraftRefused("Not found.", 404);
    if (!OPEN.includes(deck.status)) throw new DraftRefused("This deck review is closed.");
    if (deck.draftId && deck.draftId !== draft.draftId) throw new DraftRefused("This deck belongs to another plan's draft.");
    return work(tx, deck, draft.draftId);
  }, 60_000);
}

const auditDeck = (tx: Tx, actor: Actor, deckId: string, before: object, after: object) =>
  tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "DeckExtraction", entityId: deckId, before: before as Prisma.InputJsonValue, after: after as Prisma.InputJsonValue } });

/** Compares the deck with the draft as it is now. */
export const refreshDeckDraft = (actor: Actor, id: unknown) => withDeck(actor, id, (tx, deck, draftId) => refreshInDraft(tx, deck.id, draftId, actor.name));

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
 */
export function acceptDeckItems(actor: Actor, input: { id: unknown; keys: unknown; retirement?: RetirementInput }): Promise<DraftResult<{ accepted: number; changeIds: string[] }>> {
  return withDeck(actor, input.id, async (tx, deck, draftId) => {
    const keys = Array.isArray(input.keys) ? [...new Set(input.keys.filter((k): k is string => typeof k === "string" && k !== ""))] : [];
    if (keys.length === 0) throw new DraftRefused("Nothing chosen.", 400);
    if (keys.length > MAX_CHANGES_PER_CALL) throw new DraftRefused(`At most ${MAX_CHANGES_PER_CALL} proposals at once.`, 400);
    const now = await readDeckInDraft(tx, deck, draftId, actor.name);
    const fresh = new Map(now.items.map((i) => [i.key, i]));
    const stored = new Map(deck.items.map((i) => [i.key, i]));
    const active = new Set(now.changes.filter((c) => !c.undone).map((c) => c.id));
    const content = deck.content as unknown as DeckContent;

    const changes: NewChange[] = keys.map((key) => {
      const item = stored.get(key);
      if (!item || !isProposal(item.status)) throw new DraftRefused("Unknown proposal.", 400);
      const label = item.target;
      if (item.decision === "REJECT") throw new DraftRefused(`${label} was rejected or kept; clear that first.`);
      if (item.changeId && active.has(item.changeId)) throw new DraftRefused(`${label} is already in the draft.`);
      const f = fresh.get(key);
      if (!f || !isProposal(f.status) || !sameProposal(item, f)) throw new DraftRefused(`${STALE} (${label})`);
      if (f.problem) throw new DraftRefused(`${label}: ${f.problem}`);
      const code = retiringCode(key);
      if (code) {
        const r = readRetirement(deck, input.retirement);
        const slide = item.status === "RETIRE" ? f.slide : r.noteSlide;
        const charter = slide === null ? undefined : content.charters.find((c) => c.slide === slide);
        if (slide !== null && (!charter?.notes || !namesRetirement(charter))) throw new DraftRefused("That slide has no note naming a retirement or a merge.", 400);
        const change = retireChange(now.loaded.state, code, { effectiveDate: r.effectiveDate, reason: r.reason, note: charter?.notes ? quoteNote(charter.slide, charter.notes) : null });
        return { ...change, expectedBefore: change.before, deck: { itemKey: key, slide } };
      }
      if (!f.change) throw new DraftRefused(`${label} can't be accepted.`, 400);
      return { ...f.change, expectedBefore: f.change.before, deck: { itemKey: key, slide: f.slide } };
    });

    let added: Awaited<ReturnType<typeof addChangesIn>>;
    try {
      added = await addChangesIn(tx, actor, draftId, changes, { source: "DECK", deck: { extractionId: deck.id } });
    } catch (e) {
      // Name the proposal the draft refused.
      if (e instanceof DraftRefused && e.conflict?.index !== undefined) throw new DraftRefused(`${stored.get(keys[e.conflict.index])!.target}: ${e.message}`, e.status, e.conflict);
      throw e;
    }

    // A new SI's slide updates it from now on.
    const mapping = { ...(deck.mapping as DeckMapping) };
    for (const c of changes) if (c.field === "create" && c.deck?.slide != null) mapping[c.deck.slide] = c.key;
    await tx.deckExtraction.update({ where: { id: deck.id }, data: { draftId, status: "IN_DRAFT", mapping } });
    for (const [i, key] of keys.entries()) {
      await tx.deckExtractionItem.update({ where: { extractionId_key: { extractionId: deck.id, key } }, data: { decision: "APPROVE", decidedBy: actor.name, decidedAt: new Date(), changeId: added.ids[i] } });
    }
    await auditDeck(tx, actor, deck.id, { status: deck.status, draftId: deck.draftId }, { status: "IN_DRAFT", draftId, accepted: keys, changes: added.ids, batchId: added.batchId });
    await refreshInDraft(tx, deck.id, draftId, actor.name);
    return { accepted: keys.length, changeIds: added.ids };
  });
}

/** Rejects proposals (keeps a missing SI), or clears that. Only marks them; the draft is untouched. */
export function rejectDeckItems(actor: Actor, input: { id: unknown; keys: unknown; decision: "REJECT" | "CLEAR" }): Promise<DraftResult<{ decided: number }>> {
  return withDeck(actor, input.id, async (tx, deck, draftId) => {
    const keys = Array.isArray(input.keys) ? input.keys.filter((k): k is string => typeof k === "string").slice(0, 1000) : [];
    const items = deck.items.filter((i) => keys.includes(i.key) && isProposal(i.status));
    if (items.length === 0) throw new DraftRefused("Nothing chosen.", 400);
    const active = new Set((await deckChanges(tx, deck.id, draftId)).filter((c) => !c.undone).map((c) => c.id));
    const accepted = items.find((i) => i.changeId && active.has(i.changeId));
    if (accepted) throw new DraftRefused(`${accepted.target} is in the draft; undo it first.`);
    const clear = input.decision === "CLEAR";
    const { count } = await tx.deckExtractionItem.updateMany({
      where: { extractionId: deck.id, key: { in: items.map((i) => i.key) } },
      data: clear ? { decision: null, decidedBy: null, decidedAt: null } : { decision: "REJECT", decidedBy: actor.name, decidedAt: new Date() },
    });
    await auditDeck(tx, actor, deck.id, {}, { decision: input.decision, keys: items.map((i) => i.key), count });
    // A rejected new SI gives its code back to the next one.
    if (items.some((i) => i.key.startsWith("create:"))) await refreshInDraft(tx, deck.id, draftId, actor.name);
    return { decided: count };
  });
}

/** Undoes the draft change an accepted proposal became (with its batch), so the proposal is open again. */
export function undoDeckItem(actor: Actor, input: { id: unknown; key: unknown }): Promise<DraftResult<{ undone: number }>> {
  return withDeck(actor, input.id, async (tx, deck, draftId) => {
    const item = deck.items.find((i) => i.key === input.key);
    if (!item?.changeId) throw new DraftRefused("That proposal isn't in the draft.", 400);
    const { ids } = await undoChangesIn(tx, actor, draftId, [item.changeId]);
    await refreshInDraft(tx, deck.id, draftId, actor.name);
    return { undone: ids.length };
  });
}

/** Points a charter slide at an SI in the draft, or at a new one, and compares again. */
export function mapDeckSlide(actor: Actor, input: { id: unknown; slide: unknown; code: unknown }): Promise<DraftResult> {
  return withDeck(actor, input.id, async (tx, deck, draftId) => {
    const slide = Number(input.slide);
    const content = deck.content as unknown as DeckContent;
    const mapping = deck.mapping as DeckMapping;
    if (!content.charters.some((c) => c.slide === slide)) throw new DraftRefused("Unknown slide.", 400);
    const loaded = await loadDraft(tx, draftId);
    const code = input.code;
    if (typeof code !== "string" || (code !== NEW_SI && !Object.hasOwn(loaded!.state.sis, code))) throw new DraftRefused("Choose an initiative in the draft.", 400);
    const create = (await deckChanges(tx, deck.id, draftId)).find((c) => c.itemKey === `create:slide${slide}` && !c.undone && !c.released);
    if (create && create.targetKey !== code) throw new DraftRefused(`Slide ${slide} was accepted as the new ${create.targetKey}; undo that first.`);
    await tx.deckExtraction.update({ where: { id: deck.id }, data: { mapping: { ...mapping, [slide]: code } } });
    await auditDeck(tx, actor, deck.id, { slide, code: mapping[slide] ?? null }, { slide, code });
    await refreshInDraft(tx, deck.id, draftId, actor.name);
    return {};
  });
}

export type DeckDraftView = {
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
      const stored = await draftStoredPlan(tx, draft);
      const changes = await deckChanges(tx, deck.id, draft.draftId);
      return { draftId: draft.draftId, sis: stored.sis, areas: stored.areas, changes: Object.fromEntries(changes.map((c) => [c.id, c.undone ? "undone" : c.released ? "published" : "active"])) };
    },
    { isolationLevel: "RepeatableRead", timeout: 30_000 },
  );
}
