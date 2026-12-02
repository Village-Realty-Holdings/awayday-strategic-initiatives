import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { loadDraftAccess, mayChange, mayUndo, writesAnything, type DraftAccess } from "@/lib/plan-draft-access";
import {
  CHANGE_SOURCES,
  applyChange,
  checkStale,
  editsSinceBase,
  openChanges,
  planRedo,
  planStepBack,
  planUndo,
  retiredByUndo,
  retiredEdit,
  slotOf,
  validateChange,
  type ChangeInput,
  type ChangeSource,
  type DraftChange,
  type Target,
} from "@/lib/plan-draft";
import type { ImportSnapshot } from "@/lib/charter-import-plan";
import { DraftRefused, loadDraft, lock, MAX_CHANGES_PER_CALL, MAX_OPEN_CHANGES, planDraftEnabled, type Conflict, type Tx } from "@/lib/plan-draft-load";
import { getAiFeatures } from "@/lib/ai-features";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// The plan draft's database side (design approved 2026-12-02, phase P2): load
// a draft, add changes, undo, step back and redo, each in one transaction that
// takes the draft's write lock (updating its revision row) before it reads the
// draft, so writers queue on that row and each one sees every change committed
// before it. Read committed is enough for that and doesn't fail writers that
// merely waited (serializable did, under load). Every write is audited inside
// the same transaction. The rules themselves are in plan-draft.ts.
//
// Writes need the `plan.draft` setting "on". Each change is checked against who
// may make it (plan-draft-access.ts, design §9; P6): admins anything, editors
// and an SI's own lead what they may edit, and nobody else.
// ---------------------------------------------------------------------------

// Reading and locking live in plan-draft-load.ts (the CLI uses them too); re-exported here for the app.
export { activeDraft, DraftRefused, hold, loadDraft, lock, MAX_CHANGES_PER_CALL, MAX_OPEN_CHANGES, PLAN_DRAFT_SETTING_KEY, planDraftEnabled, type ActiveDraft, type Conflict, type LoadedDraft, type Tx } from "@/lib/plan-draft-load";

export type DraftResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; status: number; conflict?: Conflict };

const FORBIDDEN = "You can't change the plan draft.";
const OFF = "The plan draft is switched off.";

const json = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

async function guard(db: Tx): Promise<void> {
  if (!(await planDraftEnabled(db))) throw new DraftRefused(OFF, 403);
}

/** What this person may write in the draft, read now; refused when that is nothing. */
async function access(db: Tx, actor: Actor, planVersionId: string): Promise<DraftAccess> {
  const a = await loadDraftAccess(db, actor, planVersionId);
  if (!writesAnything(a)) throw new DraftRefused(FORBIDDEN, 403);
  return a;
}

function mustChange(a: DraftAccess, targets: readonly Target[]): void {
  const no = targets.find((t) => !mayChange(a, t));
  if (no) throw new DraftRefused(`You can't change ${no.key} ${no.field} in the plan draft.`, 403);
}

/** Refuses an edit to an SI the draft holds retired (see retiredEdit). */
export function refuseRetired(...args: Parameters<typeof retiredEdit>): void {
  const code = retiredEdit(...args);
  if (code) throw new DraftRefused(`${code} is retired in the draft; bring it back there before editing its charter.`);
}

/**
 * Refuses a retirement of an SI the draft has edited: its edits could never be
 * published (a publish writes a retired SI's retirement only), and whoever
 * publishes would have to find and undo other people's changes one by one.
 * `after`: the draft with the call's changes made (a restore sets the values
 * back in the same batch, and passes).
 */
function mustRetireClean(after: ImportSnapshot, base: ImportSnapshot, changes: readonly Target[]): void {
  for (const c of changes) {
    if (c.entity !== "INITIATIVE" || c.field !== "retire") continue;
    const edits = editsSinceBase(after, base, c.key);
    if (edits.length > 0) throw new DraftRefused(`${c.key} has unpublished changes in the draft (${edits.join(", ")}), and a retired SI's values can't be published. Undo them, or publish them first; then retire it.`);
  }
}

/** An undo is theirs to make: their own change, or one they could make now (each member of a batch, too). */
async function mustUndo(tx: Tx, a: DraftAccess, changes: readonly DraftChange[], ids: readonly string[]): Promise<void> {
  if (a.admin) return;
  const by = new Map((await tx.planChange.findMany({ where: { id: { in: [...ids] } }, select: { id: true, createdById: true } })).map((r) => [r.id, r.createdById]));
  const no = changes.find((c) => ids.includes(c.id) && !mayUndo(a, { ...c, createdById: by.get(c.id) ?? null }));
  if (no) throw new DraftRefused(`You can't undo change ${no.seq} (${no.key} ${no.field}).`, 403);
}

async function locked(tx: Tx, actor: Actor, draftId: string) {
  await guard(tx);
  const { nextSeq } = await lock(tx, draftId);
  const loaded = await loadDraft(tx, draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  return { ...loaded, nextSeq, access: await access(tx, actor, loaded.draft.planVersionId) };
}

const newId = () => crypto.randomUUID();

/** Refuses a write that would take the draft past the most active changes it can hold (loading it would then refuse everything, publish too). */
function mustFit(changes: readonly DraftChange[], adding: number): void {
  const open = openChanges(changes).length;
  if (open + adding > MAX_OPEN_CHANGES) throw new DraftRefused(`The draft holds ${open} unpublished changes and can take ${MAX_OPEN_CHANGES} at most; publish, or undo some, before adding ${adding === 1 ? "another" : `${adding} more`}.`);
}

/** Nothing to write after all: `run` rolls the transaction back and answers ok with `value`. */
export class NothingToDo<T extends object> extends Error {
  constructor(readonly value: T) {
    super("nothing to do");
  }
}

/** A redo copy's note: the member's own note, then one link to what it redoes (a redo of a redo doesn't stack links). */
function redoNote(note: string | null, redoOf: string): string {
  const own = (note ?? "").replace(/^Redo of [^()]*$/, "").replace(/ \(Redo of [^()]*\)$/, "");
  return own ? `${own} (${redoOf})` : redoOf;
}

/** Who made the newest active, unpublished change to this target's slot, for a stale-edit refusal. Null when the value is the base version's. */
export async function lastSetBy(tx: Tx, changes: readonly DraftChange[], t: Target) {
  const slot = slotOf(t);
  const last = openChanges(changes).filter((c) => slotOf(c) === slot).at(-1);
  if (!last) return null;
  const row = await tx.planChange.findUnique({ where: { id: last.id }, select: { createdBy: true, createdAt: true } });
  return row ? { changeId: last.id, by: row.createdBy, at: row.createdAt } : null;
}

/** One change to add, with the value the person's screen showed (`expectedBefore`). */
export type NewChange = ChangeInput & {
  expectedBefore: unknown;
  /** The deck item and slide this one change comes from, when a call accepts several (wins over the call's own). */
  deck?: { itemKey: string; slide: number | null };
  /** The assistant message that staged this one change, when a call adds several messages' (wins over the call's own). */
  assistantMessageId?: string | null;
};
export type AddOptions = {
  source: ChangeSource;
  /** Several changes always form one batch; set this to make a single change a batch too. */
  batch?: boolean;
  note?: string | null;
  deck?: { extractionId: string; itemKey?: string | null; slide?: number | null } | null;
  restoredFromReleaseId?: string | null;
  aiInferred?: boolean;
  assistantMessageId?: string | null;
  /** How the batch came, for its audit row, beside who and what. */
  via?: { via: "assistant"; thread: string };
};

/**
 * Adds changes to the end of the draft, in order. Each must pass validation,
 * still match what the person saw, and apply to the draft as it is (with the
 * changes before it in the same call). One stale or invalid change refuses
 * the whole call; nothing is written.
 */
export async function addChangesIn(tx: Tx, actor: Actor, draftId: string, input: readonly NewChange[], opts: AddOptions): Promise<{ ids: string[]; batchId: string | null }> {
  if (input.length === 0) throw new DraftRefused("Nothing to add.", 400);
  if (input.length > MAX_CHANGES_PER_CALL) throw new DraftRefused(`At most ${MAX_CHANGES_PER_CALL} changes at once.`, 400);
  if (!(CHANGE_SOURCES as readonly string[]).includes(opts.source)) throw new DraftRefused("Unknown change source.", 400);
  const loaded = await locked(tx, actor, draftId);
  mustChange(loaded.access, input);
  mustFit(loaded.changes, input.length);
  const trial = structuredClone(loaded.state);
  const touched = new Set<string>();
  for (const [index, c] of input.entries()) {
    const invalid = validateChange(c);
    if (invalid) throw new DraftRefused(invalid, 400, { index });
    const stale = checkStale(trial, c, c.expectedBefore);
    if (!stale.ok) {
      // Stale against an earlier edit in this same call: no one else set it.
      const setBy = touched.has(slotOf(c)) ? null : await lastSetBy(tx, loaded.changes, c);
      throw new DraftRefused("Someone changed this in the draft since you loaded it.", 409, { index, current: stale.current, setBy });
    }
    touched.add(slotOf(c));
    const problem = applyChange(trial, { ...c, before: c.expectedBefore });
    if (problem) throw new DraftRefused(problem, 409, { index });
  }
  mustRetireClean(trial, loaded.base, input);
  const batchId = input.length > 1 || opts.batch ? newId() : null;
  const ids = input.map(() => newId());
  await tx.planChange.createMany({
    data: input.map((c, i) => ({
      id: ids[i],
      draftId,
      seq: loaded.nextSeq + i,
      batchId,
      entity: c.entity,
      targetKey: c.key,
      field: c.field,
      before: json(c.expectedBefore),
      after: json(c.after),
      source: opts.source,
      deckExtractionId: opts.deck?.extractionId ?? null,
      deckItemKey: c.deck?.itemKey ?? opts.deck?.itemKey ?? null,
      deckSlide: c.deck ? c.deck.slide : (opts.deck?.slide ?? null),
      restoredFromReleaseId: opts.restoredFromReleaseId ?? null,
      aiInferred: opts.aiInferred ?? false,
      assistantMessageId: c.assistantMessageId ?? opts.assistantMessageId ?? null,
      note: c.note ?? opts.note ?? null,
      createdById: actor.id,
      createdBy: actor.name,
    })),
  });
  await tx.planDraft.update({ where: { id: draftId }, data: { nextSeq: { increment: input.length } } });
  await tx.auditLog.create({
    data: {
      userId: actor.id,
      action: "CREATE",
      entity: "PlanChange",
      entityId: batchId ?? ids[0],
      after: { draftId, source: opts.source, batchId, ...(opts.via ? { ...opts.via, batch: batchId } : {}), changes: input.map((c, i) => ({ id: ids[i], seq: loaded.nextSeq + i, entity: c.entity, key: c.key, field: c.field })) },
    },
  });
  return { ids, batchId };
}

async function markUndone(tx: Tx, actor: Actor, draftId: string, ids: string[], action: string) {
  const undoBatchId = ids.length > 1 ? newId() : null;
  const { count } = await tx.planChange.updateMany({
    where: { id: { in: ids }, draftId, undoneAt: null, releaseId: null },
    data: { undoneAt: new Date(), undoneById: actor.id, undoneBy: actor.name, undoBatchId },
  });
  if (count !== ids.length) throw new DraftRefused("The draft changed while undoing; nothing was undone. Reload and try again.");
  await tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "PlanChange", entityId: undoBatchId ?? ids[0], after: { draftId, [action]: ids, undoBatchId } } });
  return undoBatchId;
}

/** Undoes changes (each with its whole batch). Refused, naming what blocks it, when later changes depend on them. */
export async function undoChangesIn(tx: Tx, actor: Actor, draftId: string, ids: readonly string[]) {
  if (ids.length === 0) throw new DraftRefused("Choose the changes to undo.", 400);
  if (ids.length > MAX_CHANGES_PER_CALL) throw new DraftRefused(`At most ${MAX_CHANGES_PER_CALL} changes can be undone at once; step back to an earlier point instead.`, 400);
  const loaded = await locked(tx, actor, draftId);
  const plan = planUndo(loaded.changes, ids);
  if (!plan.ok) {
    if (plan.reason === "blocked") throw new DraftRefused(`Later changes depend on this one: undo them too (${plan.cascade.length} changes in all), or keep it.`, 409, { cascade: plan.cascade });
    throw new DraftRefused(plan.reason === "published" ? "That change is published; restore an earlier version instead." : plan.reason === "undone" ? "That change is already undone." : "Not found.", plan.reason === "not-found" ? 404 : 409);
  }
  await mustUndo(tx, loaded.access, loaded.changes, plan.ids);
  const retired = retiredByUndo(loaded, plan.ids);
  if (retired) throw new DraftRefused(`${retired} is retired in the draft, and undoing this would leave it with an edit that can't be published; bring it back there first.`);
  const undoBatchId = await markUndone(tx, actor, draftId, plan.ids, "undone");
  return { ids: plan.ids, undoBatchId };
}

/** Undoes every unpublished change after `seq` (stepping back further past a batch that straddles it). */
export async function stepBackIn(tx: Tx, actor: Actor, draftId: string, seq: number) {
  if (!Number.isInteger(seq) || seq < 0) throw new DraftRefused("Choose a point in the list.", 400);
  // Nothing after that point: answer without taking the lock, so the revision
  // (which other screens watch for new changes) doesn't move.
  await guard(tx);
  const peek = await loadDraft(tx, draftId);
  if (!peek) throw new DraftRefused("Not found.", 404);
  await access(tx, actor, peek.draft.planVersionId);
  const nothing = planStepBack(peek.changes, seq);
  if (nothing.ids.length === 0) return { ids: [], to: nothing.to, undoBatchId: null };
  const loaded = await locked(tx, actor, draftId);
  const plan = planStepBack(loaded.changes, seq);
  // Another step back got there first: roll back, so the revision doesn't move either.
  if (plan.ids.length === 0) throw new NothingToDo({ ids: [], to: plan.to, undoBatchId: null });
  await mustUndo(tx, loaded.access, loaded.changes, plan.ids);
  const undoBatchId = await markUndone(tx, actor, draftId, plan.ids, "steppedBack");
  return { ids: plan.ids, to: plan.to, undoBatchId };
}

/** Redoes an undone change (with its whole batch) by adding it again at the end. */
export async function redoChangeIn(tx: Tx, actor: Actor, draftId: string, id: string) {
  const loaded = await locked(tx, actor, draftId);
  const plan = planRedo(loaded.state, loaded.changes, id);
  if (!plan.ok) {
    const message =
      plan.reason === "changed-since" ? "This field changed since; make a new edit." : plan.reason === "published" ? "That change is published." : plan.reason === "not-undone" ? "That change isn't undone." : plan.reason === "no-longer-applies" ? (plan.message ?? "It no longer applies.") : "Not found.";
    throw new DraftRefused(message, plan.reason === "not-found" ? 404 : 409);
  }
  const original = loaded.changes.find((c) => c.id === id)!;
  // The same members, in the same order, as planRedo returns: each copy keeps its member's source.
  const members = original.batchId ? loaded.changes.filter((x) => x.batchId === original.batchId && x.undone && x.releaseId === null).sort((a, b) => a.seq - b.seq) : [original];
  mustChange(loaded.access, plan.changes);
  mustFit(loaded.changes, plan.changes.length);
  // Redoing a restore is restoring, and redoing a deck's change accepts its proposal again: both are admins' (design §9).
  if (!loaded.access.admin && members.some((m) => m.source === "RESTORE")) throw new DraftRefused("Only admins can restore a version, and redo a restore.", 403);
  if (!loaded.access.admin && members.some((m) => m.source === "DECK")) throw new DraftRefused("Only admins can accept a deck's proposals, and redo one.", 403);
  refuseRetired(loaded.state, plan.changes, loaded.base);
  if (plan.changes.some((c) => c.field === "retire")) {
    const after = structuredClone(loaded.state);
    for (const c of plan.changes) applyChange(after, c);
    mustRetireClean(after, loaded.base, plan.changes);
  }
  // AI features off (the switch, or no key): the deck page hides AI-inferred proposals and refuses to accept them, and so does a redo.
  if (members.some((m) => m.aiInferred) && !(await getAiFeatures()).available) throw new DraftRefused("AI features are off, so an AI-inferred value can't be put back in the draft.");
  // Each copy keeps its member's provenance: the deck item, restored version, AI and assistant marks.
  const provenance = new Map(
    (
      await tx.planChange.findMany({
        where: { draftId, id: { in: members.map((m) => m.id) } },
        select: { id: true, deckExtractionId: true, deckItemKey: true, deckSlide: true, restoredFromReleaseId: true, aiInferred: true, assistantMessageId: true, note: true },
      })
    ).map(({ id: rowId, ...rest }) => [rowId, rest] as const),
  );
  const redoOf = `Redo of ${original.batchId ? `batch ${original.batchId}` : `change ${original.id}`}.`;
  const batchId = plan.batch ? newId() : null;
  const ids = plan.changes.map(() => newId());
  await tx.planChange.createMany({
    data: plan.changes.map((c, i) => {
      const from = members[i] ? provenance.get(members[i].id) : undefined;
      return {
        ...from,
        id: ids[i],
        draftId,
        seq: loaded.nextSeq + i,
        batchId,
        entity: c.entity,
        targetKey: c.key,
        field: c.field,
        before: json(c.before),
        after: json(c.after),
        source: members[i]?.source ?? original.source,
        // The member's own note (a deck quote, say) stays; the redo link follows it.
        note: redoNote(from?.note ?? null, redoOf),
        createdById: actor.id,
        createdBy: actor.name,
      };
    }),
  });
  // A deck proposal follows its change: the copy stands for it now. What its item said before is audited, as the deck review's decisions are.
  const fromDeck = members.filter((m) => provenance.get(m.id)?.deckExtractionId).map((m) => m.id);
  const prior = fromDeck.length > 0 ? await tx.deckExtractionItem.findMany({ where: { changeId: { in: fromDeck } }, select: { extractionId: true, key: true, decision: true, decidedBy: true, decidedAt: true, changeId: true } }) : [];
  for (const [i, m] of members.entries()) {
    if (!fromDeck.includes(m.id)) continue;
    await tx.deckExtractionItem.updateMany({ where: { changeId: m.id }, data: { changeId: ids[i], decision: "APPROVE", decidedBy: actor.name, decidedAt: new Date() } });
  }
  for (const deckId of new Set(prior.map((i) => i.extractionId))) {
    const items = prior.filter((i) => i.extractionId === deckId);
    const before = { items: items.map((i) => ({ key: i.key, decision: i.decision, decidedBy: i.decidedBy, decidedAt: i.decidedAt?.toISOString() ?? null, changeId: i.changeId })) };
    const after = { decision: "APPROVE", keys: items.map((i) => i.key), changes: items.map((i) => ids[members.findIndex((m) => m.id === i.changeId)]), redoOf: original.batchId ?? original.id };
    await tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "DeckExtraction", entityId: deckId, before, after } });
  }
  await tx.planDraft.update({ where: { id: draftId }, data: { nextSeq: { increment: ids.length } } });
  await tx.auditLog.create({ data: { userId: actor.id, action: "CREATE", entity: "PlanChange", entityId: batchId ?? ids[0], after: { draftId, redoOf: original.batchId ?? original.id, ids, batchId } } });
  return { ids, batchId };
}

// --- Entry points: one transaction each, refusals as results ---------------------------

const ATTEMPTS = 3;
const SERIALIZABLE_ATTEMPTS = 8;
const BUSY = "The draft is busy; try again.";

/**
 * A write conflict or deadlock: Prisma's P2034, one a raw statement reports
 * (the driver's error under meta), or one Postgres reports at COMMIT, which the pg adapter raises with no code and kind
 * "TransactionWriteConflict" on its cause.
 */
export function isWriteConflict(e: unknown): boolean {
  if ((e as { code?: string } | null)?.code === "P2034") return true;
  // A raw statement (a row lock) carries the driver's error under meta: the same kind, one level down.
  const adapter = (e as { meta?: { driverAdapterError?: { cause?: { kind?: unknown } } } } | null)?.meta?.driverAdapterError;
  if (adapter?.cause?.kind === "TransactionWriteConflict") return true;
  for (let c: unknown = e, depth = 0; c && typeof c === "object" && depth < 4; c = (c as { cause?: unknown }).cause, depth++) {
    if ((c as { kind?: unknown }).kind === "TransactionWriteConflict") return true;
  }
  return false;
}

/** Runs one draft write: read committed after the lock, retried on a deadlock, refusals as results. A publish passes a longer timeout. */
export async function run<T extends object>(work: (tx: Tx) => Promise<T>, timeout = 30_000, isolationLevel: "ReadCommitted" | "Serializable" = "ReadCommitted"): Promise<DraftResult<T>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const value = await prisma.$transaction(work, { isolationLevel, timeout });
      return { ok: true, ...value };
    } catch (e) {
      if (e instanceof NothingToDo) return { ok: true, ...(e.value as T) };
      if (e instanceof DraftRefused) return { ok: false, error: e.message, status: e.status, ...(e.conflict ? { conflict: e.conflict } : {}) };
      // A write conflict or deadlock (rare: writers queue on the draft's row): try again on the new state, then give up politely.
      if (!isWriteConflict(e)) throw e;
      // A serializable publish also conflicts with unrelated serializable work (imports, applies) on shared tables: more tries before giving up.
      if (attempt >= (isolationLevel === "Serializable" ? SERIALIZABLE_ATTEMPTS : ATTEMPTS)) return { ok: false, error: BUSY, status: 409 };
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt + Math.floor(Math.random() * 25)));
    }
  }
}

export const addDraftChanges = (actor: Actor, draftId: string, input: readonly NewChange[], opts: AddOptions) => run((tx) => addChangesIn(tx, actor, draftId, input, opts));
export const undoDraftChanges = (actor: Actor, draftId: string, ids: readonly string[]) => run((tx) => undoChangesIn(tx, actor, draftId, ids));
export const stepBackDraft = (actor: Actor, draftId: string, seq: number) => run((tx) => stepBackIn(tx, actor, draftId, seq));
export const redoDraftChange = (actor: Actor, draftId: string, id: string) => run((tx) => redoChangeIn(tx, actor, draftId, id));

const MOVED = "The draft changed since you looked, so this would undo other changes than the ones listed. Nothing was undone; look again.";
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** Undoes exactly these changes, or nothing: refused when the undo would take any other (what the confirmation listed). */
export const undoExactly = (actor: Actor, draftId: string, ids: readonly string[]) =>
  run(async (tx) => {
    const done = await undoChangesIn(tx, actor, draftId, ids);
    if (!sameIds(done.ids, ids)) throw new DraftRefused(MOVED);
    return done;
  });

/** Steps back to `seq`, or does nothing: refused when that would undo other changes than `ids`. */
export const stepBackExactly = (actor: Actor, draftId: string, seq: number, ids: readonly string[]) =>
  run(async (tx) => {
    const done = await stepBackIn(tx, actor, draftId, seq);
    if (!sameIds(done.ids, ids)) throw new DraftRefused(MOVED);
    return done;
  });
