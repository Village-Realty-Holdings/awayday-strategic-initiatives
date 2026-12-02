import type { Prisma } from "@/generated/prisma/client";
import { deckLabels, type DeckContent, type DeckMapping } from "./deck-charters";
import { fillsOf, mergeItems, planDeckDraft, rejectedSince, type AiFill, type DeckDraftPlan, type ItemChange, type ItemDecision, type ItemEvidence, type ItemRow } from "./deck-draft";
import { DraftRefused, loadDraft, type LoadedDraft, type Tx } from "./plan-draft-load";

// ---------------------------------------------------------------------------
// Reads a stored deck against the plan draft and writes its review items
// (PR P5). Only types are imported from Prisma, so the app and the data step
// (prisma/deck-v3-into-draft.ts) share it. The caller holds the draft's lock.
// ---------------------------------------------------------------------------

const ITEM_SELECT = { key: true, slide: true, subject: true, target: true, field: true, current: true, incoming: true, status: true, decision: true, decidedBy: true, decidedAt: true, changeId: true, origin: true, evidence: true } as const;
export const DECK_SELECT = { id: true, fileName: true, contentHash: true, planCode: true, status: true, content: true, mapping: true, draftId: true, items: { orderBy: { order: "asc" }, take: 2000, select: ITEM_SELECT } } as const satisfies Prisma.DeckExtractionSelect;
export type DeckRow = Prisma.DeckExtractionGetPayload<{ select: typeof DECK_SELECT }>;

/** At most this many codes or deck changes are read. */
const MAX_ROWS = 5000;

export const itemRows = (deck: DeckRow): ItemRow[] => deck.items.map((i) => ({ ...i, decision: i.decision as ItemDecision, evidence: i.evidence as ItemEvidence | null }));

/** The draft changes made from a deck's items, in order. */
export async function deckChanges(tx: Tx, deckId: string, draftId: string): Promise<(ItemChange & { targetKey: string })[]> {
  const rows = await tx.planChange.findMany({
    where: { draftId, deckExtractionId: deckId },
    orderBy: { seq: "desc" },
    take: MAX_ROWS,
    select: { id: true, seq: true, deckItemKey: true, field: true, targetKey: true, before: true, after: true, createdBy: true, createdAt: true, undoneAt: true, releaseId: true },
  });
  return rows.reverse().map((r) => ({ id: r.id, seq: r.seq, itemKey: r.deckItemKey, field: r.field, targetKey: r.targetKey, before: r.before, after: r.after, by: r.createdBy, at: r.createdAt, undone: r.undoneAt !== null, released: r.releaseId !== null }));
}

export type DeckInDraft = DeckDraftPlan & { loaded: LoadedDraft; plan: { id: string; code: string; title: string }; areaNames: Record<string, string>; changes: Awaited<ReturnType<typeof deckChanges>> };

/** `added`: AI fills not stored yet. `aiOn`: false while AI features are off (planDeckDraft). */
export type FillOptions = { added?: readonly AiFill[]; aiOn?: boolean };

/** What the deck proposes against the draft as it is now, with the AI fills its items keep (and `added` ones). Reads only. */
export async function readDeckInDraft(tx: Tx, deck: DeckRow, draftId: string, reviewer: string, opts: FillOptions = {}): Promise<DeckInDraft> {
  const loaded = await loadDraft(tx, draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  const plan = await tx.planVersion.findUniqueOrThrow({ where: { id: loaded.draft.planVersionId }, select: { id: true, code: true, title: true } });
  if (deck.planCode !== plan.code) throw new DraftRefused(`This deck was read against ${deck.planCode}, not ${plan.code}. Upload it again.`);
  const changes = await deckChanges(tx, deck.id, draftId);
  // A code assigned once is never reused: live ones, and any a draft change created (undone too).
  const prefix = `${plan.code}-SI-`;
  const live = await tx.initiative.findMany({ where: { code: { startsWith: prefix } }, take: MAX_ROWS, select: { code: true } });
  const created = await tx.planChange.findMany({ where: { draftId, entity: "INITIATIVE", field: "create" }, take: MAX_ROWS, select: { targetKey: true } });
  const labels = deckLabels(deck.fileName);
  // The latest standing change per item: a rejection made after it still counts (mergeItems).
  const standing = new Map(changes.filter((c) => !c.undone && c.itemKey).map((c) => [c.itemKey!, c]));
  const result = planDeckDraft({
    deck: deck.content as unknown as DeckContent,
    mapping: deck.mapping as DeckMapping,
    state: loaded.state,
    plan,
    reservedCodes: [...live.map((r) => r.code), ...created.map((r) => r.targetKey)],
    createdFromDeck: new Set(changes.filter((c) => c.field === "create").map((c) => c.targetKey)),
    skipSlides: new Set(deck.items.flatMap((i) => (i.decision === "REJECT" && /^create:slide\d+$/.test(i.key) ? [Number(i.key.slice("create:slide".length))] : []))),
    source: { name: deck.fileName, revision: labels.revision, deckDate: labels.deckDate, reviewedBy: reviewer },
    fills: [...fillsOf(deck.items), ...(opts.added ?? [])],
    rejected: new Map(deck.items.filter((i) => i.decision === "REJECT" && (!standing.has(i.key) || rejectedSince(i, standing.get(i.key)!))).map((i) => [i.key, i])),
    aiOn: opts.aiOn,
  });
  const areaNames = Object.fromEntries(Object.entries(loaded.state.areas).map(([code, f]) => [code, String(f.name ?? code)]));
  return { ...result, loaded, plan, areaNames, changes };
}

/** The columns an item row is stored with. */
export const itemData = (extractionId: string, rows: readonly ItemRow[]) =>
  rows.map((r, order) => ({
    extractionId,
    order,
    key: r.key.slice(0, 300),
    slide: r.slide,
    subject: r.subject.slice(0, 300),
    target: r.target.slice(0, 500),
    field: r.field,
    current: r.current,
    incoming: r.incoming,
    status: r.status,
    decision: r.decision,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    changeId: r.changeId,
    origin: r.origin ?? "PARSER",
    ...(r.evidence ? { evidence: r.evidence as unknown as Prisma.InputJsonValue } : {}),
  }));

/** Replaces the deck's stored items with these rows. */
export async function writeItems(tx: Tx, deckId: string, rows: readonly ItemRow[]): Promise<void> {
  await tx.deckExtractionItem.deleteMany({ where: { extractionId: deckId } });
  await tx.deckExtractionItem.createMany({ data: itemData(deckId, rows) });
}

/** Compares the deck with the draft again and stores the result, keeping decisions (mergeItems) and AI fills, with `added` ones. */
export async function refreshInDraft(tx: Tx, deckId: string, draftId: string, reviewer: string, opts: FillOptions = {}): Promise<{ items: number }> {
  const deck = await tx.deckExtraction.findUnique({ where: { id: deckId }, select: DECK_SELECT });
  if (!deck) throw new DraftRefused("Not found.", 404);
  const now = await readDeckInDraft(tx, deck, draftId, reviewer, opts);
  const rows = mergeItems(itemRows(deck), now.items, now.changes, now.areaNames);
  await writeItems(tx, deckId, rows);
  return { items: rows.length };
}
