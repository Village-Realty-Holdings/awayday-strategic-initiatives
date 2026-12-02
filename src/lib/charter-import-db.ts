import type { Prisma } from "@/generated/prisma/client";
import type { CharterExport } from "./charter-export";
import { readSnapshot, snapshotFromExport, TABLES, type CharterTables, type CurrentSi, type Decisions, type ImportPlan, type ImportSnapshot, type PlanInput, type SiField, type Table } from "./charter-import-plan";

// ---------------------------------------------------------------------------
// The database side of a charter import: load the state a plan compares
// against, and write an approved plan. Shared by the CLI importer
// (prisma/import-charters.ts) and the deck review in the app (deck-extraction.ts),
// so both write exactly the same way. Call both inside one serializable
// transaction: the state the preview shows is the state the writes are based on.
//
// Only types are imported from Prisma, so the CLI can pass its own client's
// transaction.
// ---------------------------------------------------------------------------

export type Tx = Prisma.TransactionClient;

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v);

/** True for the ImportRun a review brief writes (summary.kind "review-brief"). */
export function isReviewBriefRun(summary: unknown): boolean {
  return !!summary && typeof summary === "object" && (summary as Record<string, unknown>).kind === "review-brief";
}

/** True for the ImportRun a plan-draft publish writes (summary.kind "draft-publish"): the draft's values, not a source file's. */
export function isDraftPublishRun(summary: unknown): boolean {
  return !!summary && typeof summary === "object" && (summary as Record<string, unknown>).kind === "draft-publish";
}

/** A refusal to explain to the person importing, not a crash. */
export class Refused extends Error {}

export type ExportFile = { data: CharterExport; hash: string; file: string };

/** The Initiative columns a charter import compares and writes (also read for a plan's published snapshot, plan-baseline.ts). */
export const SI_SELECT = {
  id: true, code: true, name: true, sourceKey: true, sourceManaged: true, retiredAt: true, retiredReason: true,
  teamLead: true, secondaryLead: true, valueWhenComplete: true, quantMetric: true, quantTarget: true,
  baseline: true, ebitdaValue: true, investmentCost: true, status: true,
  planVersion: { select: { code: true } },
  strategicArea: { select: { code: true } },
  // Rows the app added can share an order (add appends at the count, remove doesn't renumber): the id breaks the tie, so the read order is stable.
  riskLog: { orderBy: [{ order: "asc" }, { id: "asc" }], select: { risk: true, mitigation: true, owner: true } },
  actionItems: { where: { kind: "DEPENDENCY" }, orderBy: [{ order: "asc" }, { id: "asc" }], select: { title: true, owner: true, dueAt: true, byWhen: true } },
  milestones: { orderBy: [{ order: "asc" }, { id: "asc" }], select: { title: true, owner: true, dueAt: true } },
} as const satisfies Prisma.InitiativeSelect;

export type SiRow = Prisma.InitiativeGetPayload<{ select: typeof SI_SELECT }>;

/** One stored SI as the importer compares it: managed fields, normalised tables. */
export function currentSi(r: SiRow): CurrentSi {
  return {
    code: r.code,
    name: r.name,
    planCode: r.planVersion?.code ?? null,
    sourceKey: r.sourceKey,
    sourceManaged: r.sourceManaged,
    retiredAt: r.retiredAt,
    fields: {
      name: r.name,
      strategicArea: r.strategicArea?.code ?? null,
      teamLead: r.teamLead,
      secondaryLead: r.secondaryLead,
      valueWhenComplete: r.valueWhenComplete,
      quantMetric: r.quantMetric,
      quantTarget: r.quantTarget,
      baseline: r.baseline,
      ebitdaValue: r.ebitdaValue,
      investmentCost: r.investmentCost,
      status: r.status,
    },
    tables: {
      risks: r.riskLog.map((x) => ({ risk: x.risk, mitigation: blank(x.mitigation), owner: blank(x.owner) })),
      dependencies: r.actionItems.map((x) => ({ title: x.title, owner: blank(x.owner), dueAt: iso(x.dueAt), byWhen: x.byWhen })),
      milestones: r.milestones.map((x) => ({ title: x.title, owner: blank(x.owner), dueAt: iso(x.dueAt) })),
    },
  };
}

export type CharterState = Awaited<ReturnType<typeof loadCharterState>>;

/**
 * Load everything the plan compares against, inside the transaction that may
 * write. `baseline` stands in for a prior import that recorded no snapshot, and
 * only when it is provably that import's input.
 */
export async function loadCharterState(
  tx: Tx,
  data: CharterExport,
  opts: {
    baseline?: ExportFile | null;
    decisions: Decisions;
    /** A plan-draft publish: what the plan's base published version holds stands for the prior import (design §10). */
    prior?: { snapshot: ImportSnapshot; label: string } | null;
    keepUnlisted?: readonly string[];
    kpiOverride?: PlanInput["kpiOverride"];
  },
) {
  const baseline = opts.baseline ?? null;
  const decisions = opts.decisions;
  const plan = await tx.planVersion.findUnique({ where: { code: data.plan.code }, select: { id: true, active: true } });
  // The newest charter import of this plan. Review briefs also record an
  // ImportRun on the active plan; they are not charter imports, so skip them.
  // A plan-draft publish isn't either: its snapshot is the draft's values, not
  // what a source file last said, so a later import still compares against
  // the last file and sees the publish's writes as edits since it.
  // Publishes are left out in the query (their runs are the published versions'), so many of them never push the last file import out of the window.
  const publishRuns = plan ? (await tx.planRelease.findMany({ where: { planVersionId: plan.id, importRunId: { not: null } }, take: 1000, select: { importRunId: true } })).map((r) => r.importRunId as string) : [];
  const recentRuns = plan
    ? await tx.importRun.findMany({ where: { planVersionId: plan.id, status: "CONFIRMED", ...(publishRuns.length ? { id: { notIn: publishRuns } } : {}) }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, sourceHash: true, summary: true, createdAt: true } })
    : [];
  const priorRun = recentRuns.find((run) => !isReviewBriefRun(run.summary) && !isDraftPublishRun(run.summary)) ?? null;

  // What the prior import wrote: its own snapshot, else a baseline export that
  // is provably the input it ran on.
  let prior: PlanInput["prior"] = null;
  let priorLabel: string | null = null;
  const stored = readSnapshot((priorRun?.summary as Record<string, unknown> | null)?.snapshot);
  if (opts.prior) {
    prior = { source: "snapshot", snapshot: opts.prior.snapshot };
    priorLabel = opts.prior.label;
  } else if (stored) {
    prior = { source: "snapshot", snapshot: stored };
    priorLabel = `snapshot of import run ${priorRun!.id}`;
  } else if (baseline) {
    const matches = !priorRun || priorRun.sourceHash === baseline.hash || priorRun.sourceHash === baseline.data.source.legacyHash;
    if (!matches) {
      throw new Refused(
        `The baseline ${baseline.file} is not the input of the prior import run ${priorRun!.id} (source hash ${priorRun!.sourceHash?.slice(0, 12) ?? "none"}); it cannot stand in for it.`,
      );
    }
    prior = { source: "baseline", snapshot: snapshotFromExport(baseline.data) };
    priorLabel = `${baseline.file} (revision ${baseline.data.source.revision}${priorRun ? `, matches import run ${priorRun.id}` : ""})`;
  }

  const codes = [...data.initiatives.map((i) => i.code), ...data.retired.map((r) => r.code)];
  const rows = await tx.initiative.findMany({
    where: { OR: [{ code: { in: codes } }, ...(plan ? [{ planVersionId: plan.id, sourceManaged: true }] : [])] },
    select: SI_SELECT,
  });
  const ids = new Map(rows.map((r) => [r.code, r.id]));
  const sis: CurrentSi[] = rows.map(currentSi);

  const areaRows = plan
    ? await tx.strategicArea.findMany({ where: { planVersionId: plan.id }, select: { id: true, code: true, kind: true, name: true, goal: true, kpiName: true, kpiTarget: true, owner: true, order: true } })
    : [];
  const kpiKeys = data.areas.map((a) => `${data.plan.code}:${a.code}`);
  const kpiRows = await tx.kpiDefinition.findMany({ where: { metricKey: { in: kpiKeys } }, select: { metricKey: true, name: true, target: true } });

  const input: PlanInput = {
    data,
    sis,
    areas: areaRows.map(({ code, kind, name, goal, kpiName, kpiTarget, owner, order }) => ({ code, fields: { kind, name, goal, kpiName, kpiTarget, owner, order } })),
    kpis: kpiRows.map(({ metricKey, ...fields }) => ({ metricKey, fields })),
    prior,
    decisions,
    ...(opts.keepUnlisted ? { keepUnlisted: opts.keepUnlisted } : {}),
    ...(opts.kpiOverride ? { kpiOverride: opts.kpiOverride } : {}),
  };
  return { plan, priorRun, priorLabel, input, ids, areaIds: new Map(areaRows.map((a) => [a.code, a.id])) };
}

const STATUS_COLUMNS: Record<Exclude<SiField, "strategicArea">, true> = {
  name: true, teamLead: true, secondaryLead: true, valueWhenComplete: true, quantMetric: true,
  quantTarget: true, baseline: true, ebitdaValue: true, investmentCost: true, status: true,
};

/** The Initiative columns for a set of import fields; the area becomes its id and cimDriver. */
function columns(fields: Partial<Record<SiField, unknown>>, areaIds: Map<string, string>) {
  const data: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (field === "strategicArea") {
      const id = areaIds.get(String(value));
      if (!id) throw new Error(`Missing strategic area ${String(value)}`);
      data.strategicAreaId = id;
      data.cimDriver = value;
    } else if (field in STATUS_COLUMNS) {
      data[field] = value;
    }
  }
  return data;
}

/**
 * Replace the charter tables the plan writes. Completion carries over by
 * title, so a milestone or dependency someone ticked off stays done.
 */
export async function replaceTables(tx: Tx, initiativeId: string, tables: Table[], rows: CharterTables) {
  if (tables.includes("risks")) {
    await tx.initiativeRisk.deleteMany({ where: { initiativeId } });
    await tx.initiativeRisk.createMany({ data: rows.risks.map((r, order) => ({ initiativeId, risk: r.risk, mitigation: r.mitigation, owner: r.owner, order })) });
  }
  if (tables.includes("dependencies")) {
    const old = await tx.initiativeActionItem.findMany({ where: { initiativeId, kind: "DEPENDENCY" }, select: { title: true, status: true } });
    const status = new Map(old.map((d) => [d.title, d.status]));
    await tx.initiativeActionItem.deleteMany({ where: { initiativeId, kind: "DEPENDENCY" } });
    await tx.initiativeActionItem.createMany({
      data: rows.dependencies.map((d, order) => ({
        initiativeId,
        kind: "DEPENDENCY",
        title: d.title,
        owner: d.owner ?? "",
        dueAt: d.dueAt ? new Date(`${d.dueAt}T00:00:00.000Z`) : null,
        byWhen: d.byWhen,
        status: status.get(d.title) ?? "OPEN",
        order,
      })),
    });
  }
  if (tables.includes("milestones")) {
    const old = await tx.initiativeMilestone.findMany({ where: { initiativeId }, select: { title: true, completedAt: true } });
    const completed = new Map(old.map((m) => [m.title, m.completedAt]));
    await tx.initiativeMilestone.deleteMany({ where: { initiativeId } });
    await tx.initiativeMilestone.createMany({
      data: rows.milestones.map((m, order) => ({
        initiativeId,
        title: m.title,
        owner: m.owner,
        dueAt: m.dueAt ? new Date(`${m.dueAt}T00:00:00.000Z`) : null,
        completedAt: completed.get(m.title) ?? null,
        order,
      })),
    });
  }
}

/**
 * Write a plan that readyToApply() accepted. One ImportRun records the source,
 * its hash, the decisions and the snapshot; every write is audited with it.
 * `userId` is the person applying in the app (null for the CLI).
 */
export async function applyCharterPlan(
  tx: Tx,
  state: CharterState,
  plan: ImportPlan,
  opts: { data: CharterExport; sourceHash: string; createdBy: string | null; userId?: string | null; extra?: Record<string, unknown>; auditExtra?: Record<string, unknown> },
) {
  const { data } = opts;
  const source = { hash: opts.sourceHash };
  const now = new Date();
  await tx.planVersion.updateMany({ where: { code: { not: data.plan.code } }, data: { active: false } });
  const version = await tx.planVersion.upsert({
    where: { code: data.plan.code },
    update: { title: data.plan.title, sourceFileName: data.source.name, sourceHash: source.hash, sourceRevision: data.source.revision, active: true, importedAt: now },
    create: {
      code: data.plan.code,
      title: data.plan.title,
      mission: data.plan.house?.mission ?? null,
      goal: data.plan.house?.goal ?? null,
      values: data.plan.house?.values ?? [],
      sourceFileName: data.source.name,
      sourceHash: source.hash,
      sourceRevision: data.source.revision,
      active: true,
      importedAt: now,
    },
  });

  const accepted = plan.flags.filter((f) => f.decision === "accept").map((f) => f.key);
  const kept = plan.flags.filter((f) => f.decision === "keep").map((f) => f.key);
  const counts = {
    created: plan.initiatives.filter((i) => i.kind === "create").length,
    updated: plan.initiatives.filter((i) => i.kind === "update").length,
    unchanged: plan.initiatives.filter((i) => i.kind === "unchanged").length,
    retired: plan.retirements.filter((r) => r.write).length,
    flagged: plan.flags.length,
    accepted: accepted.length,
    kept: kept.length,
  };
  const run = await tx.importRun.create({
    data: {
      planVersionId: version.id,
      sourceFileName: data.source.name,
      sourceHash: source.hash,
      sourceRevision: data.source.revision,
      status: "CONFIRMED",
      createdBy: opts.createdBy,
      summary: {
        ...counts,
        decisions: { accept: accepted, keep: kept },
        prior: { source: state.input.prior?.source ?? null, label: state.priorLabel, runId: state.priorRun?.id ?? null },
        snapshot: plan.snapshot,
        ...(opts.extra ?? {}),
      } as Prisma.InputJsonValue,
      warnings: plan.warnings,
    },
  });
  const provenance = { importRun: run.id, source: data.source.name, revision: data.source.revision, ...(opts.auditExtra ?? {}) };
  const audit = (action: string, entity: string, entityId: string, before: unknown, after: unknown) =>
    tx.auditLog.create({ data: { userId: opts.userId ?? null, action, entity, entityId, before: before as Prisma.InputJsonValue, after: { ...(after as object), ...provenance } as Prisma.InputJsonValue } });

  const areaIds = new Map(state.areaIds);
  for (const area of plan.areas) {
    if (area.kind === "create") {
      const row = await tx.strategicArea.create({ data: { ...(area.write as Omit<Prisma.StrategicAreaUncheckedCreateInput, "planVersionId" | "code">), planVersionId: version.id, code: area.code } });
      areaIds.set(area.code, row.id);
      await audit("CREATE", "StrategicArea", row.id, null, area.write);
    } else if (area.kind === "update") {
      await tx.strategicArea.update({ where: { id: areaIds.get(area.code)! }, data: area.write as Prisma.StrategicAreaUncheckedUpdateInput });
      await audit("UPDATE", "StrategicArea", areaIds.get(area.code)!, Object.fromEntries(area.changes.map((c) => [c.field, c.from])), area.write);
    }
  }
  for (const kpi of plan.kpis) {
    const strategicAreaId = areaIds.get(kpi.areaCode)!;
    if (kpi.kind === "create") {
      const row = await tx.kpiDefinition.create({ data: { metricKey: kpi.metricKey, name: String(kpi.write.name), target: (kpi.write.target as string | null) ?? null, sourceType: "MANUAL", strategicAreaId } });
      await audit("CREATE", "KpiDefinition", row.id, null, kpi.write);
    } else if (kpi.kind === "update") {
      const row = await tx.kpiDefinition.update({ where: { metricKey: kpi.metricKey }, data: { ...kpi.write, strategicAreaId } as Prisma.KpiDefinitionUncheckedUpdateInput });
      await audit("UPDATE", "KpiDefinition", row.id, Object.fromEntries(kpi.changes.map((c) => [c.field, c.from])), kpi.write);
    }
  }

  const items = new Map(data.initiatives.map((i) => [i.code, i]));
  for (const si of plan.initiatives) {
    const item = items.get(si.code)!;
    const rows = plan.snapshot.sis[si.code].tables;
    if (si.kind === "create") {
      const row = await tx.initiative.create({
        data: {
          ...(columns(si.write.fields, areaIds) as Omit<Prisma.InitiativeUncheckedCreateInput, "code" | "name">),
          code: si.code,
          name: item.name,
          planVersionId: version.id,
          sourceKey: item.sourceKey,
          sourceManaged: true,
          value: 3,
          lift: 3,
          quadrant: "FILL_IN",
          pctComplete: 0,
        },
      });
      await replaceTables(tx, row.id, [...TABLES], rows);
      await audit("CREATE", "Initiative", row.id, null, { code: si.code, ...si.write.fields });
      continue;
    }
    if (si.kind === "unchanged") continue;
    const id = state.ids.get(si.code)!;
    await tx.initiative.update({
      where: { id },
      data: {
        ...columns(si.write.fields, areaIds),
        planVersionId: version.id,
        sourceKey: item.sourceKey,
        sourceManaged: true,
        ...(si.write.restore ? { retiredAt: null, retiredReason: null } : {}),
      },
    });
    await replaceTables(tx, id, si.write.tables, rows);
    await audit(
      "UPDATE",
      "Initiative",
      id,
      { ...Object.fromEntries(si.changes.map((c) => [c.field, c.from])), ...(si.write.tables.length ? { tablesReplaced: si.write.tables } : {}) },
      { ...si.write.fields, ...(si.write.restore ? { retiredAt: null } : {}) },
    );
  }

  for (const r of plan.retirements.filter((x) => x.write)) {
    const id = state.ids.get(r.code)!;
    await tx.initiative.update({ where: { id }, data: { retiredAt: r.to, retiredReason: r.reason } });
    await audit("UPDATE", "Initiative", id, { retiredAt: r.from }, { retiredAt: r.to, retiredReason: r.reason });
  }
  await audit("IMPORT", "PlanVersion", version.id, null, { hash: source.hash, ...counts });
  return { run: run.id, plan: version.code, ...counts };
}

