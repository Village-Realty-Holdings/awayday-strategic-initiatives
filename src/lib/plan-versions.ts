import { isReviewBriefRun } from "@/lib/charter-import-db";
import { readSnapshot, type ImportSnapshot } from "@/lib/charter-import-plan";
import { planDraftEnabled } from "@/lib/plan-draft-db";
import { prisma } from "@/lib/prisma";

// ---------------------------------------------------------------------------
// The plan draft's Versions tab (design §11; PR P3), read-only: the plan's
// published versions, each viewable as its snapshot, and the charter imports
// from before the draft, listed as history that can't be restored (their runs
// recorded no snapshot). Compare and Restore come with publishing (P4).
// ---------------------------------------------------------------------------

export type VersionRow = {
  id: string;
  number: number;
  kind: string;
  publishedAt: Date;
  publishedBy: string | null;
  note: string | null;
  counts: Record<string, number> | null;
};

export type HistoryRow = { id: string; sourceFileName: string; sourceRevision: string | null; createdAt: Date; createdBy: string | null; hasSnapshot: boolean };

export type PlanVersions = {
  plan: { id: string; code: string; title: string };
  draft: { id: string; baseNumber: number | null; openChanges: number } | null;
  versions: VersionRow[];
  history: HistoryRow[];
};

const VERSION_SELECT = { id: true, number: true, kind: true, publishedAt: true, publishedBy: true, note: true, counts: true } as const;

/** Numeric counts only (the column is JSON). */
export function readCounts(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return Object.keys(out).length ? out : null;
}

/** The charter imports, newest first: confirmed runs that aren't review briefs. */
export function charterHistory(runs: readonly { id: string; sourceFileName: string; sourceRevision: string | null; createdAt: Date; createdBy: string | null; summary: unknown }[]): HistoryRow[] {
  return runs
    .filter((r) => !isReviewBriefRun(r.summary))
    .map((r) => ({
      id: r.id,
      sourceFileName: r.sourceFileName,
      sourceRevision: r.sourceRevision,
      createdAt: r.createdAt,
      createdBy: r.createdBy,
      hasSnapshot: readSnapshot((r.summary as Record<string, unknown> | null)?.snapshot) !== null,
    }));
}

/** Whether the draft's pages show: the `plan.draft` setting is "on" and there is an active plan. */
export async function draftPlan(): Promise<{ id: string; code: string; title: string } | null> {
  if (!(await planDraftEnabled(prisma))) return null;
  return prisma.planVersion.findFirst({ where: { active: true }, orderBy: { updatedAt: "desc" }, select: { id: true, code: true, title: true } });
}

export async function loadPlanVersions(plan: { id: string; code: string; title: string }): Promise<PlanVersions> {
  const [versions, draft, runs] = await Promise.all([
    prisma.planRelease.findMany({ where: { planVersionId: plan.id }, orderBy: { number: "desc" }, take: 200, select: VERSION_SELECT }),
    prisma.planDraft.findUnique({ where: { planVersionId: plan.id }, select: { id: true, baseRelease: { select: { number: true } }, _count: { select: { changes: { where: { undoneAt: null, releaseId: null } } } } } }),
    prisma.importRun.findMany({
      where: { planVersionId: plan.id, status: "CONFIRMED" },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, sourceFileName: true, sourceRevision: true, createdAt: true, createdBy: true, summary: true },
    }),
  ]);
  // A publish writes through the importer, so its own run is a version, not history.
  const published = new Set((await prisma.planRelease.findMany({ where: { planVersionId: plan.id, importRunId: { not: null } }, select: { importRunId: true } })).map((r) => r.importRunId));
  return {
    plan,
    draft: draft ? { id: draft.id, baseNumber: draft.baseRelease?.number ?? null, openChanges: draft._count.changes } : null,
    versions: versions.map((v) => ({ ...v, counts: readCounts(v.counts) })),
    history: charterHistory(runs.filter((r) => !published.has(r.id))),
  };
}

export async function loadPlanVersion(planId: string, number: number): Promise<{ version: VersionRow; snapshot: ImportSnapshot | null } | null> {
  if (!Number.isInteger(number) || number < 1) return null;
  const row = await prisma.planRelease.findUnique({ where: { planVersionId_number: { planVersionId: planId, number } }, select: { ...VERSION_SELECT, snapshot: true } });
  if (!row) return null;
  const { snapshot, ...version } = row;
  return { version: { ...version, counts: readCounts(version.counts) }, snapshot: readSnapshot(snapshot) };
}

export type SnapshotSiView = { code: string; name: string; retired: string | null; fields: { field: string; value: string | null }[]; tables: { table: string; rows: string[] }[] };
export type SnapshotAreaView = { code: string; name: string; fields: { field: string; value: string | null }[]; kpi: { name: string | null; target: string | null } | null; sis: SnapshotSiView[] };

const text = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/** A snapshot grouped by area for reading: each area's fields and measure, then its SIs (SIs with no known area last). */
export function snapshotView(snapshot: ImportSnapshot, planCode: string, siFields: readonly string[], areaFields: readonly string[]): SnapshotAreaView[] {
  const areas: SnapshotAreaView[] = Object.entries(snapshot.areas)
    .sort(([, a], [, b]) => Number(a.order ?? 0) - Number(b.order ?? 0))
    .map(([code, f]) => {
      const kpi = snapshot.kpis[`${planCode}:${code}`];
      return { code, name: text(f.name) ?? code, fields: areaFields.map((field) => ({ field, value: text(f[field as keyof typeof f]) })), kpi: kpi ? { name: text(kpi.name), target: text(kpi.target) } : null, sis: [] };
    });
  const none: SnapshotAreaView = { code: "", name: "No pillar", fields: [], kpi: null, sis: [] };
  for (const [code, si] of Object.entries(snapshot.sis)) {
    const view: SnapshotSiView = {
      code,
      name: text(si.fields.name) ?? code,
      retired: si.retiredAt ? `${si.retiredAt}${si.retiredReason ? ` · ${si.retiredReason}` : ""}` : null,
      fields: siFields.map((field) => ({ field, value: text(si.fields[field as keyof typeof si.fields]) })),
      tables: (["risks", "dependencies", "milestones"] as const).map((table) => ({
        table,
        rows: si.tables[table].map((r) => Object.values(r).filter((v) => v !== null && v !== "").join(" · ")),
      })),
    };
    (areas.find((a) => a.code === si.fields.strategicArea) ?? none).sis.push(view);
  }
  return none.sis.length ? [...areas, none] : areas;
}
