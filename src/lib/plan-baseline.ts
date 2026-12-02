import type { Prisma } from "@/generated/prisma/client";
import { currentSi, isReviewBriefRun, SI_SELECT } from "./charter-import-db";
import { readSnapshot, type ImportSnapshot } from "./charter-import-plan";
import { snapshotFromRows, snapshotHash, type SnapshotRows } from "./plan-draft";

// ---------------------------------------------------------------------------
// Version 1 of a plan (design §4, "How existing data moves over"; PR P3): a
// snapshot of the plan's live managed fields as they are, published as the
// BASELINE version, and the plan's empty draft built on it. Nothing live is
// written. Used by prisma/backfill-plan-draft.ts, which runs it as a dry run
// by default; the pure planner is tested on its own.
//
// Only types are imported from Prisma, so the CLI can pass its own client's
// transaction (as with charter-import-db.ts).
// ---------------------------------------------------------------------------

export type Tx = Prisma.TransactionClient;

/** The `source` the backfill writes on its audit rows and snapshot file. */
export const BASELINE_SET = "plan-draft-baseline";
/** How many characters of the snapshot hash the dry run prints and --apply must repeat. */
export const EXPECT_LENGTH = 12;

export type CharterRun = { id: string; sourceFileName: string; sourceRevision: string | null; createdAt: Date };

export type BaselineState = {
  plan: { id: string; code: string } | null;
  releases: { id: string; number: number; kind: string }[];
  draft: { id: string; baseReleaseId: string | null } | null;
  rows: SnapshotRows;
  /** The newest confirmed charter import of the plan (review briefs are not charter imports). */
  latestCharterRun: CharterRun | null;
  /** Reviewed correction sets audited since that import (the `source` on their audit rows), oldest first. */
  correctionsSince: string[];
};

export type BaselineCounts = { sis: number; active: number; retired: number; areas: number; kpis: number; risks: number; dependencies: number; milestones: number };

export type BaselinePlan =
  | { kind: "refuse"; reason: string }
  | { kind: "done"; releaseId: string; draftId: string }
  | { kind: "create"; snapshot: ImportSnapshot; hash: string; note: string; counts: BaselineCounts };

/** Reads what the baseline is made of, inside the transaction that may write it. */
export async function loadBaselineState(tx: Tx, planCode: string): Promise<BaselineState> {
  const plan = await tx.planVersion.findUnique({ where: { code: planCode }, select: { id: true, code: true } });
  if (!plan) return { plan: null, releases: [], draft: null, rows: { sis: [], areas: [], kpis: [] }, latestCharterRun: null, correctionsSince: [] };
  // One query at a time: a transaction runs on one connection.
  const releases = await tx.planRelease.findMany({ where: { planVersionId: plan.id }, orderBy: { number: "asc" }, select: { id: true, number: true, kind: true } });
  const draft = await tx.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true, baseReleaseId: true } });
  const rows = await loadPlanRows(tx, plan);
  const runs = await tx.importRun.findMany({ where: { planVersionId: plan.id, status: "CONFIRMED" }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, sourceFileName: true, sourceRevision: true, createdAt: true, summary: true } });
  const run = runs.find((r) => !isReviewBriefRun(r.summary)) ?? null;
  // The newest 5000 audit rows since that import (newest first, then put in
  // order). An import's own rows (they carry its importRun) aren't corrections;
  // a set's revert (a row marked reverted, or a set named "… revert") takes it off.
  const audits = run
    ? await tx.auditLog.findMany({
        where: { createdAt: { gt: run.createdAt }, entity: { in: ["Initiative", "StrategicArea", "KpiDefinition", "KpiMeasureMapping"] } },
        orderBy: { createdAt: "desc" },
        take: 5000,
        select: { after: true },
      })
    : [];
  const correctionsSince: string[] = [];
  for (const a of audits.reverse()) {
    const after = a.after && typeof a.after === "object" && !Array.isArray(a.after) ? (a.after as Record<string, unknown>) : null;
    const source = after?.source;
    if (typeof source !== "string" || after?.importRun !== undefined) continue;
    const name = source.replace(/\s+/g, " ").trim();
    if (!/^[\w .:-]{1,100}$/.test(name)) continue;
    const reverted = after?.reverted === true ? name : /^(.+?) revert(ed)?$/i.exec(name)?.[1];
    if (reverted !== undefined) {
      const at = correctionsSince.findIndex((n) => n === reverted || n.startsWith(`${reverted} `));
      if (at >= 0) correctionsSince.splice(at, 1);
      continue;
    }
    if (!correctionsSince.includes(name)) correctionsSince.push(name);
  }
  return {
    plan,
    releases,
    draft,
    rows,
    latestCharterRun: run ? { id: run.id, sourceFileName: run.sourceFileName, sourceRevision: run.sourceRevision, createdAt: run.createdAt } : null,
    correctionsSince,
  };
}

/**
 * A plan's live managed rows, as a published version snapshots them: the SIs
 * the importer manages (source-managed, retired ones too), every pillar, and
 * each pillar's measure (`<plan>:<pillar>`). Used for version 1 and after each
 * publish (plan-publish-db.ts).
 */
export async function loadPlanRows(tx: Tx, plan: { id: string; code: string }): Promise<SnapshotRows> {
  const siRows = await tx.initiative.findMany({ where: { planVersionId: plan.id, sourceManaged: true }, orderBy: { code: "asc" }, select: SI_SELECT });
  const areaRows = await tx.strategicArea.findMany({ where: { planVersionId: plan.id }, orderBy: { code: "asc" }, select: { code: true, kind: true, name: true, goal: true, kpiName: true, kpiTarget: true, owner: true, order: true } });
  const kpiRows = await tx.kpiDefinition.findMany({ where: { metricKey: { in: areaRows.map((a) => `${plan.code}:${a.code}`) } }, orderBy: { metricKey: "asc" }, select: { metricKey: true, name: true, target: true } });
  return {
    sis: siRows.map((r) => {
      const si = currentSi(r);
      return { code: si.code, sourceKey: si.sourceKey, retiredAt: r.retiredAt, retiredReason: r.retiredReason, fields: si.fields, tables: si.tables };
    }),
    areas: areaRows.map(({ code, ...fields }) => ({ code, fields })),
    kpis: kpiRows.map(({ metricKey, ...fields }) => ({ metricKey, fields })),
  };
}

export function baselineCounts(snapshot: ImportSnapshot): BaselineCounts {
  const sis = Object.values(snapshot.sis);
  const sum = (f: (s: (typeof sis)[number]) => number) => sis.reduce((n, s) => n + f(s), 0);
  const retired = sis.filter((s) => s.retiredAt).length;
  return {
    sis: sis.length,
    active: sis.length - retired,
    retired,
    areas: Object.keys(snapshot.areas).length,
    kpis: Object.keys(snapshot.kpis).length,
    risks: sum((s) => s.tables.risks.length),
    dependencies: sum((s) => s.tables.dependencies.length),
    milestones: sum((s) => s.tables.milestones.length),
  };
}

/** What the backfill would do for a plan: create version 1 and the draft, nothing (already done), or refuse. */
export function planBaseline(state: BaselineState, at: Date): BaselinePlan {
  if (!state.plan) return { kind: "refuse", reason: "The plan does not exist." };
  const base = state.releases[0];
  if (base) {
    if (state.draft && state.draft.baseReleaseId && state.releases.some((r) => r.id === state.draft!.baseReleaseId)) return { kind: "done", releaseId: base.id, draftId: state.draft.id };
    return { kind: "refuse", reason: `${state.plan.code} already has ${state.releases.length} published version(s) but no draft built on one; the backfill only creates the first version. Nothing was written.` };
  }
  if (state.draft) return { kind: "refuse", reason: `${state.plan.code} has a draft but no published version; check it by hand. Nothing was written.` };
  if (state.rows.sis.length === 0) return { kind: "refuse", reason: `${state.plan.code} has no source-managed SIs to snapshot. Nothing was written.` };

  const snapshot = snapshotFromRows(state.rows);
  const run = state.latestCharterRun;
  const note = [
    `Baseline: live ${state.plan.code} as it was on ${at.toISOString().slice(0, 16).replace("T", " ")} UTC, before the plan draft.`,
    run ? `Latest charter import: ${run.sourceFileName}${run.sourceRevision ? ` (revision ${run.sourceRevision})` : ""}, run ${run.id}, ${run.createdAt.toISOString().slice(0, 10)}.` : "No charter import recorded.",
    state.correctionsSince.length ? `Reviewed corrections since: ${state.correctionsSince.join(", ")}.` : "No reviewed corrections audited since.",
  ].join(" ");
  return { kind: "create", snapshot, hash: snapshotHash(snapshot), note, counts: baselineCounts(snapshot) };
}

export function describeBaseline(plan: BaselinePlan): string {
  if (plan.kind === "refuse") return `Refusing: ${plan.reason}`;
  if (plan.kind === "done") return `Nothing to do: version 1 (${plan.releaseId}) and the draft (${plan.draftId}) already exist.`;
  const c = plan.counts;
  return [
    "Would create version 1 (BASELINE) and an empty draft built on it. No live row changes.",
    `  SIs: ${c.sis} (${c.active} active, ${c.retired} retired) · areas: ${c.areas} · measures: ${c.kpis}`,
    `  rows: ${c.risks} risks, ${c.dependencies} dependencies, ${c.milestones} milestones`,
    `  note: ${plan.note}`,
    `  snapshot hash: ${plan.hash}`,
    `To write it, run again with: --apply --expect ${plan.hash.slice(0, EXPECT_LENGTH)} --snapshot .plan-draft-baseline-<plan>.json (a new file)`,
  ].join("\n");
}

/** The undo record the backfill writes before it commits. */
export type BaselineRecord = { version: 1; set: typeof BASELINE_SET; capturedAt: string; planCode: string; releaseId: string; draftId: string; snapshotHash: string };

/**
 * Writes version 1 and the draft, each with an audit row, after re-planning
 * inside the transaction. Refuses unless the snapshot hash still starts with
 * `expect` (the dry run's), so nothing written differs from what was reviewed.
 */
export async function writeBaseline(tx: Tx, planCode: string, expect: string, at: Date, by: string): Promise<BaselineRecord> {
  if (expect.length < EXPECT_LENGTH) throw new Error(`--expect needs the first ${EXPECT_LENGTH} characters of the dry run's snapshot hash. Nothing was written.`);
  const state = await loadBaselineState(tx, planCode);
  const plan = planBaseline(state, at);
  if (plan.kind !== "create") throw new Error(describeBaseline(plan));
  if (!plan.hash.startsWith(expect)) throw new Error(`Refusing to write: the live plan changed since the dry run (snapshot hash ${plan.hash.slice(0, EXPECT_LENGTH)}, expected ${expect}). Run the dry run again. Nothing was written.`);
  const planId = state.plan!.id;
  const release = await tx.planRelease.create({
    data: { planVersionId: planId, number: 1, kind: "BASELINE", snapshot: plan.snapshot as unknown as Prisma.InputJsonValue, snapshotHash: plan.hash, note: plan.note, counts: plan.counts, publishedById: null, publishedBy: by },
    select: { id: true },
  });
  await tx.auditLog.create({ data: { userId: null, action: "CREATE", entity: "PlanRelease", entityId: release.id, before: {}, after: { plan: planCode, number: 1, kind: "BASELINE", snapshotHash: plan.hash, counts: plan.counts, source: BASELINE_SET } } });
  const draft = await tx.planDraft.create({ data: { planVersionId: planId, baseReleaseId: release.id }, select: { id: true } });
  await tx.auditLog.create({ data: { userId: null, action: "CREATE", entity: "PlanDraft", entityId: draft.id, before: {}, after: { plan: planCode, baseReleaseId: release.id, source: BASELINE_SET } } });
  return { version: 1, set: BASELINE_SET, capturedAt: at.toISOString(), planCode, releaseId: release.id, draftId: draft.id, snapshotHash: plan.hash };
}

/** Reads an undo record back, or explains why it isn't one. */
export function readBaselineRecord(value: unknown): BaselineRecord | string {
  const r = value as Partial<BaselineRecord> | null;
  if (!r || typeof r !== "object" || r.version !== 1 || r.set !== BASELINE_SET) return `not a version 1 ${BASELINE_SET} snapshot`;
  for (const k of ["planCode", "releaseId", "draftId", "snapshotHash"] as const) if (typeof r[k] !== "string" || !r[k]) return `its ${k} is missing`;
  return r as BaselineRecord;
}

/**
 * Removes the draft and version 1 a backfill wrote, only while nothing has
 * used them: the draft is untouched (no change, no linked deck or chat) and
 * version 1 is still the plan's only version, unchanged. Audited.
 */
export async function revertBaseline(tx: Tx, record: BaselineRecord): Promise<void> {
  const refuse = (why: string) => {
    throw new Error(`Refusing to revert: ${why}. Nothing was written.`);
  };
  const draft = await tx.planDraft.findUnique({ where: { id: record.draftId }, select: { id: true, planVersionId: true, baseReleaseId: true, revision: true, nextSeq: true, planVersion: { select: { code: true } } } });
  if (!draft) refuse(`draft ${record.draftId} no longer exists`);
  if (draft!.planVersion.code !== record.planCode) refuse(`draft ${record.draftId} belongs to ${draft!.planVersion.code}, not ${record.planCode}`);
  if (draft!.baseReleaseId !== record.releaseId) refuse("the draft is no longer built on version 1");
  if (draft!.revision !== 0 || draft!.nextSeq !== 1) refuse("the draft has been written to");
  const changes = await tx.planChange.count({ where: { draftId: record.draftId } });
  const decks = await tx.deckExtraction.count({ where: { draftId: record.draftId } });
  const threads = await tx.reviewChatThread.count({ where: { draftId: record.draftId } });
  const releases = await tx.planRelease.findMany({ where: { planVersionId: draft!.planVersionId }, select: { id: true, number: true, kind: true, snapshotHash: true } });
  const linked = await tx.planChange.count({ where: { OR: [{ releaseId: record.releaseId }, { restoredFromReleaseId: record.releaseId }] } });
  if (changes) refuse(`the draft has ${changes} change(s)`);
  if (decks) refuse(`${decks} deck(s) are linked to the draft`);
  if (threads) refuse(`${threads} assistant thread(s) belong to the draft`);
  if (linked) refuse(`${linked} change(s) refer to version 1`);
  const release = releases.find((r) => r.id === record.releaseId);
  if (!release || release.number !== 1 || release.kind !== "BASELINE" || release.snapshotHash !== record.snapshotHash) refuse("version 1 is not the one the backfill wrote");
  const stored = await tx.planRelease.findUnique({ where: { id: record.releaseId }, select: { snapshot: true } });
  const snapshot = stored ? readSnapshot(stored.snapshot) : null;
  if (!snapshot || snapshotHash(snapshot) !== record.snapshotHash) refuse("version 1's snapshot no longer matches what the backfill wrote");
  if (releases.length !== 1) refuse(`the plan has ${releases.length} published versions`);
  await tx.planDraft.delete({ where: { id: record.draftId } });
  await tx.auditLog.create({ data: { userId: null, action: "DELETE", entity: "PlanDraft", entityId: record.draftId, before: { plan: record.planCode, baseReleaseId: record.releaseId }, after: { reverted: true, source: BASELINE_SET } } });
  await tx.planRelease.delete({ where: { id: record.releaseId } });
  await tx.auditLog.create({ data: { userId: null, action: "DELETE", entity: "PlanRelease", entityId: record.releaseId, before: { plan: record.planCode, number: 1, kind: "BASELINE", snapshotHash: record.snapshotHash }, after: { reverted: true, source: BASELINE_SET } } });
}
