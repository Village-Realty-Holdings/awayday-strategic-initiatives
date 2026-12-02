import type { Prisma } from "@/generated/prisma/client";
import { readSnapshot, type ImportSnapshot } from "./charter-import-plan";
import { replay, type ChangeSource, type DraftChange, type Entity, type Problem } from "./plan-draft";

// ---------------------------------------------------------------------------
// Reading the plan draft and taking its write lock. Split from plan-draft-db.ts
// because that file uses the app's own client: here only types are imported
// from Prisma, so a CLI script can pass its own transaction (as with
// charter-import-db.ts).
// ---------------------------------------------------------------------------

export type Tx = Prisma.TransactionClient;
/** Why a write was refused: which change in the call was stale (and the draft's value now), or what an undo would also take. */
export type Conflict = { index?: number; current?: unknown; setBy?: { changeId: string; by: string | null; at: Date } | null; cascade?: string[] };

/** Setting that switches draft writes on ("on"); anything else, or none, keeps them off. */
export const PLAN_DRAFT_SETTING_KEY = "plan.draft";
/** At most this many unpublished changes are read for one draft. */
export const MAX_OPEN_CHANGES = 5000;
/** At most this many changes in one call (an accept-all, a restore, an undo). */
export const MAX_CHANGES_PER_CALL = 500;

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

export type ActiveDraft = { draftId: string; plan: { id: string; code: string; title: string } };

/** The active plan's draft, while the setting is on; null means edits and deck reviews work against live, as before. */
export async function activeDraft(db: Tx): Promise<ActiveDraft | null> {
  if (!(await planDraftEnabled(db))) return null;
  const plan = await db.planVersion.findFirst({ where: { active: true }, orderBy: { updatedAt: "desc" }, select: { id: true, code: true, title: true } });
  if (!plan) return null;
  const draft = await db.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true } });
  return draft ? { draftId: draft.id, plan } : null;
}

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
  aiInferred: boolean;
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
  aiInferred: r.aiInferred,
});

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
    select: { id: true, seq: true, batchId: true, entity: true, targetKey: true, field: true, before: true, after: true, source: true, undoneAt: true, releaseId: true, aiInferred: true },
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
