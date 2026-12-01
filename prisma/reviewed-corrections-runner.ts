import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath as snapshotFile, writeNewSnapshot } from "./script-snapshot";
import {
  blockingDrift,
  describeChange,
  describeDrift,
  planCorrections,
  sameMapping,
  storedField,
  type Correction,
  type CorrectionPlan,
  type FieldCorrection,
  type MappingConfig,
  type StoredState,
} from "../src/lib/reviewed-corrections";

// Shared runner for reviewed content corrections (src/lib/reviewed-corrections.ts).
// The entry scripts name the corrections; this prints them, or with --apply
// writes them, or with --revert puts the snapshot's old values back.
//
// Safety: dry run by default; every value must be exactly what the correction
// expects (a newer edit is drift and stops the run); one serializable
// transaction that re-plans inside itself, with an audit row per change; the
// snapshot lets --revert restore the old values, and refuses if anything
// changed since. Revert removes only a mapping this run created and that still
// holds exactly what was written; the snapshot records it in full.

const PLAN_CODE = "FY27";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Db = PrismaClient | Tx;

type SnapshotChange =
  | { kind: "field"; entity: FieldCorrection["entity"]; id: string; key: string; field: FieldCorrection["field"]; before: string | null; after: string | null }
  | { kind: "mapping"; entity: "KpiMeasureMapping"; id: string; key: string; definitionId: string; before: null; after: MappingConfig & { active: true } };
type Snapshot = { version: 1; set: string; capturedAt: string; changes: SnapshotChange[] };

async function loadState(db: Db): Promise<StoredState> {
  const [areas, definitions, mappings] = await Promise.all([
    db.strategicArea.findMany({ where: { planVersion: { code: PLAN_CODE } }, select: { id: true, code: true, goal: true, owner: true, kpiName: true, kpiTarget: true } }),
    db.kpiDefinition.findMany({ select: { id: true, metricKey: true, name: true, target: true, strategicArea: { select: { code: true, planVersion: { select: { code: true } } } } } }),
    db.kpiMeasureMapping.findMany({
      select: {
        id: true,
        active: true,
        calculation: true,
        inputMetricKey: true,
        denominatorMetricKey: true,
        timeBasis: true,
        displayFormat: true,
        higherIsBetter: true,
        targetBudget: true,
        targetStretch: true,
        measureKpi: { select: { metricKey: true, strategicArea: { select: { code: true, planVersion: { select: { code: true } } } } } },
      },
    }),
  ]);
  const areaCode = (a: { code: string; planVersion: { code: string } } | null) => (a && a.planVersion.code === PLAN_CODE ? a.code : null);
  return {
    areas,
    definitions: definitions.map((d) => ({ id: d.id, metricKey: d.metricKey, name: d.name, target: d.target, areaCode: areaCode(d.strategicArea) })),
    mappings: mappings.map(({ measureKpi, ...m }) => ({ ...m, metricKey: measureKpi.metricKey, areaCode: areaCode(measureKpi.strategicArea) }) as StoredState["mappings"][number]),
  };
}

async function writeField(tx: Tx, state: StoredState, c: Pick<FieldCorrection, "entity" | "field">, id: string, value: string | null) {
  if (c.entity === "StrategicArea") return void (await tx.strategicArea.update({ where: { id }, data: { [c.field]: value } }));
  if (c.field === "strategicArea") {
    const area = value === null ? null : state.areas.find((a) => a.code === value);
    if (value !== null && !area) throw new Error(`Refusing to write: area ${value} is missing. Nothing was written.`);
    return void (await tx.kpiDefinition.update({ where: { id }, data: { strategicAreaId: area?.id ?? null } }));
  }
  await tx.kpiDefinition.update({ where: { id }, data: { [c.field]: value } });
}

function report(set: string, plan: CorrectionPlan) {
  console.log(`\n${set} — ${plan.changes.length} change(s), ${plan.drift.length} untouched.`);
  for (const change of plan.changes) console.log(`\n${describeChange(change)}`);
  for (const d of plan.drift) console.log(`\n${describeDrift(d)}`);
  if (blockingDrift(plan).length) console.log("\nRefusing to write while any record is missing or has drifted. Nothing was written.");
}

async function apply(prisma: PrismaClient, set: string, corrections: readonly Correction[], snapshotPath: string) {
  const plan = planCorrections(await loadState(prisma), corrections);
  if (blockingDrift(plan).length) {
    report(set, plan);
    throw new Error("Refusing to apply: a record is missing or has changed.");
  }
  if (plan.changes.length === 0) return console.log(`Nothing to do: every ${set} correction is already in place.`);
  refuseExistingSnapshot(snapshotPath);
  const changes: SnapshotChange[] = [];
  await setAsideIfUncommitted(snapshotPath, () => prisma.$transaction(
    async (tx: Tx) => {
      const state = await loadState(tx);
      const recheck = planCorrections(state, corrections);
      if (blockingDrift(recheck).length || recheck.changes.length !== plan.changes.length) throw new Error("Refusing to write: a record changed while the correction was being applied.");
      for (const { correction: c, id } of recheck.changes) {
        if (c.kind === "field") {
          await writeField(tx, state, c, id, c.to);
          await tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: c.entity, entityId: id, before: { [c.field]: c.from }, after: { [c.field]: c.to, key: c.key, source: set } } });
          changes.push({ kind: "field", entity: c.entity, id, key: c.key, field: c.field, before: c.from, after: c.to });
        } else {
          const created = await tx.kpiMeasureMapping.create({ data: { measureKpiId: id, active: true, inputMetricKey: null, denominatorMetricKey: null, ...c.to } });
          await tx.auditLog.create({ data: { userId: null, action: "CREATE", entity: "KpiMeasureMapping", entityId: created.id, before: {}, after: { ...c.to, active: true, measureKpiId: id, key: c.key, source: set } } });
          changes.push({ kind: "mapping", entity: "KpiMeasureMapping", id: created.id, key: c.key, definitionId: id, before: null, after: { ...c.to, active: true } });
        }
      }
      // Written before the commit (the created mapping ids are known only here): a failed write rolls the change back.
      const body: Snapshot = { version: 1, set, capturedAt: new Date().toISOString(), changes };
      await writeNewSnapshot(snapshotPath, body);
    },
    SCRIPT_TRANSACTION,
  ));
  console.log(`\nWrote ${changes.length} ${set} change(s). Snapshot: ${snapshotPath}`);
}

async function revert(prisma: PrismaClient, set: string, snapshotPath: string) {
  const body = JSON.parse(await readFile(snapshotPath, "utf8")) as Snapshot;
  if (body.version !== 1 || body.set !== set || !Array.isArray(body.changes)) throw new Error(`Refusing to revert: ${snapshotPath} is not a version 1 ${set} snapshot. Nothing was written.`);
  await prisma.$transaction(
    async (tx: Tx) => {
      const state = await loadState(tx);
      for (const c of body.changes) {
        if (c.kind === "mapping") {
          const row = state.mappings.find((m) => m.id === c.id);
          if (!row || !sameMapping(row, c.after)) throw new Error(`Refusing to revert: mapping ${c.key} no longer holds what the correction wrote. Nothing was written.`);
        } else {
          const row = storedField(state, { kind: "field", entity: c.entity, key: c.key, field: c.field, from: null, to: null, reason: "" } as FieldCorrection);
          if (!row || row.id !== c.id || row.value !== c.after) throw new Error(`Refusing to revert: ${c.entity} ${c.key} · ${c.field} no longer holds what the correction wrote. Nothing was written.`);
        }
      }
      for (const c of [...body.changes].reverse()) {
        if (c.kind === "mapping") {
          await tx.kpiMeasureMapping.delete({ where: { id: c.id } });
          await tx.auditLog.create({ data: { userId: null, action: "DELETE", entity: "KpiMeasureMapping", entityId: c.id, before: { ...c.after, measureKpiId: c.definitionId }, after: { key: c.key, reverted: true, source: set } } });
        } else {
          await writeField(tx, state, c, c.id, c.before);
          await tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: c.entity, entityId: c.id, before: { [c.field]: c.after }, after: { [c.field]: c.before, key: c.key, reverted: true, source: set } } });
        }
      }
    },
    SCRIPT_TRANSACTION,
  );
  console.log(`\nReverted ${body.changes.length} ${set} change(s) from ${snapshotPath}.`);
}

/** Entry point for a correction script: dry run, --apply or --revert, with --snapshot <file>. */
export function runCorrections(set: string, corrections: readonly Correction[], defaultSnapshot: string) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Set DATABASE_URL to the target Postgres connection string.");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const args = process.argv.slice(2);
  const snapshot = snapshotFile(args, defaultSnapshot);
  const run = args.includes("--revert")
    ? revert(prisma, set, snapshot)
    : args.includes("--apply")
      ? apply(prisma, set, corrections, snapshot)
      : loadState(prisma).then((state) => report(set, planCorrections(state, corrections)));
  run
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
