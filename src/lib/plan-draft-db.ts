import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { readSnapshot, type ImportSnapshot } from "@/lib/charter-import-plan";
import {
  CHANGE_SOURCES,
  applyChange,
  checkStale,
  openChanges,
  planRedo,
  planStepBack,
  planUndo,
  replay,
  slotOf,
  validateChange,
  type ChangeInput,
  type ChangeSource,
  type DraftChange,
  type Entity,
  type Problem,
  type Target,
} from "@/lib/plan-draft";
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
// Dark in P2: nothing in the app calls this yet, writes need the
// `plan.draft` setting "on", and only admins may write. P6 opens the draft to
// editors and leads through the permission matrix (design §9).
// ---------------------------------------------------------------------------

export type Tx = Prisma.TransactionClient;
/** Why a write was refused: which change in the call was stale (and the draft's value now), or what an undo would also take. */
export type Conflict = { index?: number; current?: unknown; setBy?: { changeId: string; by: string | null; at: Date } | null; cascade?: string[] };
export type DraftResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; status: number; conflict?: Conflict };

/** Setting that switches draft writes on ("on"); anything else, or none, keeps them off. */
export const PLAN_DRAFT_SETTING_KEY = "plan.draft";
/** At most this many changes in one call (an accept-all, a restore). */
export const MAX_CHANGES_PER_CALL = 500;
/** At most this many unpublished changes are read for one draft. */
export const MAX_OPEN_CHANGES = 5000;

const FORBIDDEN = "Only admins can change the plan draft for now.";
const OFF = "The plan draft is switched off.";

/** A refusal to show the person, not a crash. Thrown inside a transaction to roll it back. */
export class DraftRefused extends Error {
  constructor(
    message: string,
    readonly status = 409,
    readonly conflict?: Conflict,
  ) {
    super(message);
  }
}

export async function planDraftEnabled(db: Pick<Tx, "setting">): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: PLAN_DRAFT_SETTING_KEY } });
  return row?.value === "on";
}

/** Who may write the draft in P2: admins. P6 replaces this with the per-target matrix. */
export const mayWriteDraft = (actor: Actor) => actor.role === "admin";

type ChangeRow = {
  id: string;
  seq: number;
  batchId: string | null;
  entity: string;
  targetKey: string;
  field: string;
  before: unknown;
  after: unknown;
  source: string;
  undoneAt: Date | null;
  releaseId: string | null;
};

const toChange = (r: ChangeRow): DraftChange => ({
  id: r.id,
  seq: r.seq,
  batchId: r.batchId,
  entity: r.entity as Entity,
  key: r.targetKey,
  field: r.field,
  before: r.before,
  after: r.after,
  source: r.source as ChangeSource,
  undone: r.undoneAt !== null,
  releaseId: r.releaseId,
});

const json = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

export type LoadedDraft = {
  draft: { id: string; planVersionId: string; baseReleaseId: string; revision: number; nextSeq: number };
  base: ImportSnapshot;
  /** The draft's unpublished changes, active and undone, in order. */
  changes: DraftChange[];
  state: ImportSnapshot;
  problems: Problem[];
};

/** The draft, its base version and its unpublished changes, and the state they make. Null when there is no such draft. */
export async function loadDraft(db: Tx, draftId: string): Promise<LoadedDraft | null> {
  const draft = await db.planDraft.findUnique({ where: { id: draftId }, select: { id: true, planVersionId: true, baseReleaseId: true, revision: true, nextSeq: true } });
  if (!draft) return null;
  if (!draft.baseReleaseId) throw new DraftRefused("The plan has no published version yet, so the draft has nothing to build on.");
  const release = await db.planRelease.findUnique({ where: { id: draft.baseReleaseId }, select: { snapshot: true, planVersionId: true } });
  const base = release ? readSnapshot(release.snapshot) : null;
  if (!release || release.planVersionId !== draft.planVersionId || !base || base.version !== 2) throw new DraftRefused("The draft's base version can't be read.");
  const rows = await db.planChange.findMany({
    where: { draftId, releaseId: null },
    orderBy: { seq: "asc" },
    take: MAX_OPEN_CHANGES + 1,
    select: { id: true, seq: true, batchId: true, entity: true, targetKey: true, field: true, before: true, after: true, source: true, undoneAt: true, releaseId: true },
  });
  if (rows.length > MAX_OPEN_CHANGES) throw new DraftRefused(`The draft has more than ${MAX_OPEN_CHANGES} unpublished changes; publish before adding more.`);
  const changes = rows.map(toChange);
  const { state, problems } = replay(base, changes);
  return { draft: { ...draft, baseReleaseId: draft.baseReleaseId }, base, changes, state, problems };
}

/** Takes the draft's write lock (bumps its revision) and returns the next free seq. 404 when there is no such draft. */
export async function lock(tx: Tx, draftId: string): Promise<{ revision: number; nextSeq: number }> {
  try {
    return await tx.planDraft.update({ where: { id: draftId }, data: { revision: { increment: 1 } }, select: { revision: true, nextSeq: true } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") throw new DraftRefused("Not found.", 404);
    throw e;
  }
}

async function guard(db: Tx, actor: Actor): Promise<void> {
  if (!(await planDraftEnabled(db))) throw new DraftRefused(OFF, 403);
  if (!mayWriteDraft(actor)) throw new DraftRefused(FORBIDDEN, 403);
}

async function locked(tx: Tx, actor: Actor, draftId: string) {
  await guard(tx, actor);
  const { nextSeq } = await lock(tx, draftId);
  const loaded = await loadDraft(tx, draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  return { ...loaded, nextSeq };
}

const newId = () => crypto.randomUUID();

/** Nothing to write after all: `run` rolls the transaction back and answers ok with `value`. */
class NothingToDo<T extends object> extends Error {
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
async function lastSetBy(tx: Tx, changes: readonly DraftChange[], t: Target) {
  const slot = slotOf(t);
  const last = openChanges(changes).filter((c) => slotOf(c) === slot).at(-1);
  if (!last) return null;
  const row = await tx.planChange.findUnique({ where: { id: last.id }, select: { createdBy: true, createdAt: true } });
  return row ? { changeId: last.id, by: row.createdBy, at: row.createdAt } : null;
}

/** One change to add, with the value the person's screen showed (`expectedBefore`). */
export type NewChange = ChangeInput & { expectedBefore: unknown };
export type AddOptions = {
  source: ChangeSource;
  /** Several changes always form one batch; set this to make a single change a batch too. */
  batch?: boolean;
  note?: string | null;
  deck?: { extractionId: string; itemKey?: string | null; slide?: number | null } | null;
  restoredFromReleaseId?: string | null;
  aiInferred?: boolean;
  assistantMessageId?: string | null;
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
      deckItemKey: opts.deck?.itemKey ?? null,
      deckSlide: opts.deck?.slide ?? null,
      restoredFromReleaseId: opts.restoredFromReleaseId ?? null,
      aiInferred: opts.aiInferred ?? false,
      assistantMessageId: opts.assistantMessageId ?? null,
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
      after: { draftId, source: opts.source, batchId, changes: input.map((c, i) => ({ id: ids[i], seq: loaded.nextSeq + i, entity: c.entity, key: c.key, field: c.field })) },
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
  if (ids.length === 0 || ids.length > MAX_CHANGES_PER_CALL) throw new DraftRefused("Choose the changes to undo.", 400);
  const loaded = await locked(tx, actor, draftId);
  const plan = planUndo(loaded.changes, ids);
  if (!plan.ok) {
    if (plan.reason === "blocked") throw new DraftRefused(`Later changes depend on this one: undo them too (${plan.cascade.length} changes in all), or keep it.`, 409, { cascade: plan.cascade });
    throw new DraftRefused(plan.reason === "published" ? "That change is published; restore an earlier version instead." : plan.reason === "undone" ? "That change is already undone." : "Not found.", plan.reason === "not-found" ? 404 : 409);
  }
  const undoBatchId = await markUndone(tx, actor, draftId, plan.ids, "undone");
  return { ids: plan.ids, undoBatchId };
}

/** Undoes every unpublished change after `seq` (stepping back further past a batch that straddles it). */
export async function stepBackIn(tx: Tx, actor: Actor, draftId: string, seq: number) {
  if (!Number.isInteger(seq) || seq < 0) throw new DraftRefused("Choose a point in the list.", 400);
  // Nothing after that point: answer without taking the lock, so the revision
  // (which other screens watch for new changes) doesn't move.
  await guard(tx, actor);
  const peek = await loadDraft(tx, draftId);
  if (!peek) throw new DraftRefused("Not found.", 404);
  const nothing = planStepBack(peek.changes, seq);
  if (nothing.ids.length === 0) return { ids: [], to: nothing.to, undoBatchId: null };
  const loaded = await locked(tx, actor, draftId);
  const plan = planStepBack(loaded.changes, seq);
  // Another step back got there first: roll back, so the revision doesn't move either.
  if (plan.ids.length === 0) throw new NothingToDo({ ids: [], to: plan.to, undoBatchId: null });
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
  await tx.planDraft.update({ where: { id: draftId }, data: { nextSeq: { increment: ids.length } } });
  await tx.auditLog.create({ data: { userId: actor.id, action: "CREATE", entity: "PlanChange", entityId: batchId ?? ids[0], after: { draftId, redoOf: original.batchId ?? original.id, ids, batchId } } });
  return { ids, batchId };
}

// --- Entry points: one transaction each, refusals as results ---------------------------

const ATTEMPTS = 3;
const SERIALIZABLE_ATTEMPTS = 8;
const BUSY = "The draft is busy; try again.";

/** Runs one draft write: read committed after the lock, retried on a deadlock, refusals as results. A publish passes a longer timeout. */
/**
 * A write conflict or deadlock: Prisma's P2034, or one Postgres reports at
 * COMMIT, which the pg adapter raises with no code and kind
 * "TransactionWriteConflict" on its cause.
 */
export function isWriteConflict(e: unknown): boolean {
  if ((e as { code?: string } | null)?.code === "P2034") return true;
  for (let c: unknown = e, depth = 0; c && typeof c === "object" && depth < 4; c = (c as { cause?: unknown }).cause, depth++) {
    if ((c as { kind?: unknown }).kind === "TransactionWriteConflict") return true;
  }
  return false;
}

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
