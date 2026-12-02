import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { deckLabels, type DeckContent, type DeckMapping } from "./deck-charters";
import { isProposal, mergeItems, type ItemRow } from "./deck-draft";
import { DECK_SELECT, itemData, itemRows, readDeckInDraft, writeItems, type DeckRow } from "./deck-draft-plan";
import { lock, type Tx } from "./plan-draft-load";
import { stableJson } from "./plan-draft";

// Not imported from ./ai-features: that module loads the app's Prisma client, and the CLI passes its own.
const AI_FEATURES_SETTING_KEY = "ai.features";

// ---------------------------------------------------------------------------
// The data step that moves an open deck review into the plan draft (design §4
// and §8; PR P5): remap its reviewed slides, compare it with the draft, and
// link it (status IN_DRAFT). Run by prisma/deck-v3-into-draft.ts, as a dry run
// by default. It adds no draft change and writes nothing live.
//
// Only types are imported from Prisma, so the CLI passes its own transaction.
// ---------------------------------------------------------------------------

export const STEP_SET = "deck-into-draft";
export const EXPECT_LENGTH = 12;

/** A reviewed remap. Both names must still be what was reviewed, so it can't land on another charter or SI. */
export type Remap = { slide: number; charter: string; from: string; code: string; si: string };
export type StepInput = { planCode: string; revision: string; deckId?: string | null; remaps: readonly Remap[]; by: string };

type Counts = Record<string, number>;
const countBy = (rows: readonly { status: string }[]): Counts => {
  const out: Counts = {};
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
};

export type StepPlan =
  | { kind: "refuse"; reason: string }
  | { kind: "done"; deckId: string; draftId: string }
  | {
      kind: "write";
      deck: DeckRow;
      draftId: string;
      mapping: DeckMapping;
      rows: ItemRow[];
      before: Counts;
      after: Counts;
      decided: { approved: number; rejected: number; dropped: number };
      hash: string;
    };

/** What the step would write. Reads only. */
export async function planStep(tx: Tx, input: StepInput): Promise<StepPlan> {
  const refuse = (reason: string): StepPlan => ({ kind: "refuse", reason });
  const plan = await tx.planVersion.findUnique({ where: { code: input.planCode }, select: { id: true } });
  if (!plan) return refuse(`there is no plan ${input.planCode}`);
  const draft = await tx.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true } });
  if (!draft) return refuse(`${input.planCode} has no draft; run the version 1 backfill first`);
  const open = await tx.deckExtraction.findMany({ where: { planCode: input.planCode, status: { in: ["DRAFT", "IN_DRAFT"] }, ...(input.deckId ? { id: input.deckId } : {}) }, take: 50, select: { id: true, fileName: true, status: true, draftId: true } });
  const decks = open.filter((d) => deckLabels(d.fileName).revision === input.revision);
  if (decks.length !== 1) return refuse(`${decks.length} open ${input.revision} decks for ${input.planCode}; expected one${decks.length > 1 ? " (pass --deck <id>)" : ""}`);
  if (decks[0].status === "IN_DRAFT") return decks[0].draftId === draft.id ? { kind: "done", deckId: decks[0].id, draftId: draft.id } : refuse("the deck is linked to another draft");
  const deck = await tx.deckExtraction.findUniqueOrThrow({ where: { id: decks[0].id }, select: DECK_SELECT });

  const content = deck.content as unknown as DeckContent;
  const mapping: DeckMapping = { ...(deck.mapping as DeckMapping) };
  // The admin AI switch, as the app reads it (a missing or unknown value means on); the API key is the Worker's, not visible here.
  const switchRow = await tx.setting.findUnique({ where: { key: AI_FEATURES_SETTING_KEY }, select: { value: true } });
  const aiOn = !(typeof switchRow?.value === "string" && switchRow.value.replace(/"/g, "").trim() === "off");
  const first = await readDeckInDraft(tx, deck, draft.id, input.by, { aiOn });
  for (const r of input.remaps) {
    const charter = content.charters.find((c) => c.slide === r.slide);
    if (charter?.name !== r.charter) return refuse(`slide ${r.slide} is ${charter ? `“${charter.name}”` : "not a charter"}, not “${r.charter}”`);
    const si = Object.hasOwn(first.loaded.state.sis, r.code) ? first.loaded.state.sis[r.code] : undefined;
    if (!si || si.fields.name !== r.si || si.retiredAt) return refuse(`${r.code} is ${!si ? "not in the draft" : si.retiredAt ? "retired in the draft" : `“${String(si.fields.name)}”`}, not “${r.si}”`);
    if (mapping[r.slide] !== r.from && mapping[r.slide] !== r.code) return refuse(`slide ${r.slide} is mapped to ${mapping[r.slide] ?? "nothing"}, not ${r.from}`);
    const taken = Object.entries(mapping).find(([slide, code]) => code === r.code && Number(slide) !== r.slide);
    if (taken) return refuse(`${r.code} is already mapped from slide ${taken[0]}`);
    mapping[r.slide] = r.code;
  }
  if (deck.items.some((i) => i.changeId)) return refuse("some of the deck's items already have a draft change");

  const now = await readDeckInDraft(tx, { ...deck, mapping }, draft.id, input.by, { aiOn });
  const previous = itemRows(deck);
  const rows = mergeItems(previous, now.items, now.changes, now.areaNames);
  const decidedBefore = previous.filter((r) => r.decision).length;
  const approved = rows.filter((r) => r.decision === "APPROVE").length;
  const rejected = rows.filter((r) => r.decision === "REJECT").length;
  const hash = createHash("sha256")
    .update(stableJson({ deck: deck.id, draft: draft.id, mappingBefore: deck.mapping, itemsBefore: previous, mapping, rows }))
    .digest("hex");
  return { kind: "write", deck, draftId: draft.id, mapping, rows, before: countBy(previous), after: countBy(rows), decided: { approved, rejected, dropped: decidedBefore - approved - rejected }, hash };
}

const showCounts = (c: Counts) => Object.keys(c).sort().map((k) => `${c[k]} ${k}`).join(", ") || "none";

export function describeStep(plan: StepPlan, input: StepInput): string {
  if (plan.kind === "refuse") return `Refusing: ${plan.reason}.`;
  if (plan.kind === "done") return `Nothing to do: deck ${plan.deckId} is already linked to the draft ${plan.draftId}.`;
  const list = (status: string) => plan.rows.filter((r) => r.status === status).map((r) => `    ${r.subject}${r.slide !== null ? ` (slide ${r.slide})` : ""}${r.evidence?.reason ? `: ${r.evidence.reason}` : ""}`);
  return [
    `Would link ${plan.deck.fileName} (${plan.deck.id}) to the ${input.planCode} draft ${plan.draftId}. No draft change is added and nothing live changes.`,
    ...input.remaps.map((r) => `  remap: slide ${r.slide} “${r.charter}” ${(plan.deck.mapping as DeckMapping)[r.slide]} → ${r.code} ${r.si}`),
    `  items before: ${showCounts(plan.before)}`,
    `  items after:  ${showCounts(plan.after)} (${plan.rows.filter((r) => isProposal(r.status)).length} to decide)`,
    `  decisions kept: ${plan.decided.approved} approved (each still has to be accepted into the draft), ${plan.decided.rejected} rejected; ${plan.decided.dropped} no longer apply`,
    "  NEW:",
    ...list("NEW"),
    "  RETIRE (a note names each; an admin confirms):",
    ...list("RETIRE"),
    "  MISSING (Not in deck; stay active):",
    ...list("MISSING"),
    `  hash: ${plan.hash}`,
    `To write it, run again with: --apply --expect ${plan.hash.slice(0, EXPECT_LENGTH)} --snapshot .deck-into-draft-<plan>.json (a new file)`,
  ].join("\n");
}

type StoredRow = Prisma.DeckExtractionItemGetPayload<object>;
export type StepRecord = {
  version: 1;
  set: typeof STEP_SET;
  capturedAt: string;
  planCode: string;
  deckId: string;
  draftId: string;
  before: { status: string; draftId: string | null; mapping: unknown; items: unknown[] };
  /** The fingerprint of what the step wrote: a revert refuses if anything touched it. */
  wroteHash: string;
};

/**
 * The stored deck as the step wrote it: its link, mapping and items (without
 * their row ids). A parser row's origin is left out, as before AI items (P5),
 * so an undo record from then still reverts; an AI row's is part of it.
 */
async function storedHash(tx: Tx, deckId: string): Promise<string> {
  const deck = await tx.deckExtraction.findUniqueOrThrow({ where: { id: deckId }, select: DECK_SELECT });
  return createHash("sha256")
    .update(stableJson({ status: deck.status, draftId: deck.draftId, mapping: deck.mapping, items: itemData(deckId, itemRows(deck)).map(({ origin, ...i }) => (origin === "PARSER" ? i : { ...i, origin })) }))
    .digest("hex");
}

const auditStep = (tx: Tx, deckId: string, before: object, after: object) =>
  tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: "DeckExtraction", entityId: deckId, before: before as Prisma.InputJsonValue, after: { ...after, source: STEP_SET } as Prisma.InputJsonValue } });

/** Writes the step after planning it again inside the transaction; refuses unless the plan still hashes to `expect`. */
export async function writeStep(tx: Tx, input: StepInput, expect: string, at: Date): Promise<StepRecord> {
  if (expect.length < EXPECT_LENGTH) throw new Error(`--expect needs the first ${EXPECT_LENGTH} characters of the dry run's hash. Nothing was written.`);
  const first = await planStep(tx, input);
  if (first.kind !== "write") throw new Error(`${describeStep(first, input)} Nothing was written.`);
  // The draft's write lock: a draft writer running now fails this transaction instead of moving the draft under it.
  await lock(tx, first.draftId);
  if (!first.hash.startsWith(expect)) throw new Error(`Refusing to write: the deck or the draft changed since the dry run (hash ${first.hash.slice(0, EXPECT_LENGTH)}, expected ${expect}). Run the dry run again. Nothing was written.`);
  const items = await tx.deckExtractionItem.findMany({ where: { extractionId: first.deck.id }, orderBy: { order: "asc" } });
  if (items.length !== first.deck.items.length) throw new Error(`Refusing to write: the deck has ${items.length} items, more than the step reads. Nothing was written.`);
  await tx.deckExtraction.update({ where: { id: first.deck.id }, data: { status: "IN_DRAFT", draftId: first.draftId, mapping: first.mapping } });
  await writeItems(tx, first.deck.id, first.rows);
  await auditStep(
    tx,
    first.deck.id,
    { status: first.deck.status, draftId: first.deck.draftId, mapping: first.deck.mapping, items: first.before },
    { status: "IN_DRAFT", draftId: first.draftId, mapping: first.mapping, items: first.after },
  );
  return {
    version: 1,
    set: STEP_SET,
    capturedAt: at.toISOString(),
    planCode: input.planCode,
    deckId: first.deck.id,
    draftId: first.draftId,
    before: { status: first.deck.status, draftId: first.deck.draftId, mapping: first.deck.mapping, items },
    wroteHash: await storedHash(tx, first.deck.id),
  };
}

/** Reads an undo record back, or explains why it isn't one. */
export function readStepRecord(value: unknown): StepRecord | string {
  const r = value as Partial<StepRecord> | null;
  if (!r || typeof r !== "object" || r.version !== 1 || r.set !== STEP_SET) return `not a version 1 ${STEP_SET} snapshot`;
  for (const k of ["planCode", "deckId", "draftId", "wroteHash"] as const) if (typeof r[k] !== "string" || !r[k]) return `its ${k} is missing`;
  if (!r.before || typeof r.before.status !== "string" || !Array.isArray(r.before.items) || !r.before.mapping) return "its before values are missing";
  return r as StepRecord;
}

/** Puts the deck back as it was, only while nothing has used what the step wrote. Audited. */
export async function revertStep(tx: Tx, record: StepRecord): Promise<void> {
  const refuse = (why: string): never => {
    throw new Error(`Refusing to revert: ${why}. Nothing was written.`);
  };
  const deck = await tx.deckExtraction.findUnique({ where: { id: record.deckId }, select: { id: true, planCode: true, status: true, draftId: true, mapping: true } });
  if (!deck) return refuse(`deck ${record.deckId} no longer exists`);
  if (deck.planCode !== record.planCode || deck.draftId !== record.draftId || deck.status !== "IN_DRAFT") return refuse("the deck is no longer linked to the draft as the step left it");
  await lock(tx, record.draftId);
  const changes = await tx.planChange.count({ where: { deckExtractionId: record.deckId } });
  if (changes) return refuse(`${changes} draft change(s) came from this deck`);
  if ((await storedHash(tx, record.deckId)) !== record.wroteHash) return refuse("the deck's items, decisions or mapping changed since the step");
  await tx.deckExtractionItem.deleteMany({ where: { extractionId: record.deckId } });
  await tx.deckExtractionItem.createMany({
    data: (record.before.items as StoredRow[]).map(({ decidedAt, evidence, ...i }) => ({ ...i, extractionId: record.deckId, decidedAt: decidedAt ? new Date(decidedAt) : null, ...(evidence ? { evidence: evidence as Prisma.InputJsonValue } : {}) })),
  });
  await tx.deckExtraction.update({ where: { id: record.deckId }, data: { status: record.before.status, draftId: record.before.draftId, mapping: record.before.mapping as Prisma.InputJsonValue } });
  await auditStep(tx, record.deckId, { status: deck.status, draftId: deck.draftId, mapping: deck.mapping }, { status: record.before.status, draftId: record.before.draftId, mapping: record.before.mapping, items: record.before.items.length, reverted: true });
}
