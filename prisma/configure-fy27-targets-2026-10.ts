import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath, writeNewSnapshot } from "./script-snapshot";
import { FY27_TARGET_CORRECTIONS, describeTargetCorrection, planTargetCorrections, type CurrentValue, type TargetCorrection } from "../src/lib/fy27-target-corrections";

// Prints — or, with --apply, writes — the FY27 targets from the board pre-read
// (as the October 2026 Results page and the v3 charter deck state them) on the
// plan's areas, the FY27 planning definitions and mappings, the October primary
// measures' goal lines and the plan's EBITDA line. See
// src/lib/fy27-target-corrections.ts for every value and why.
//
//   npx tsx prisma/configure-fy27-targets-2026-10.ts                                    # dry run
//   npx tsx prisma/configure-fy27-targets-2026-10.ts --apply --snapshot fy27-targets.json
//   npx tsx prisma/configure-fy27-targets-2026-10.ts --revert --snapshot fy27-targets.json
//
// Safety: dry run by default; each value must be exactly what the correction
// expects (a newer edit is drift and stops the run); one serializable
// transaction with an audit row per change; the snapshot lets --revert put the
// old values back, and refuses if anything changed since.

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("Set DATABASE_URL to the target Postgres connection string.");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const REVERT = args.includes("--revert");
const SNAPSHOT = snapshotPath(args, ".fy27-targets-before.json");
const PLAN_CODE = "FY27";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type Db = PrismaClient | Tx;
type Snapshot = { version: 1; capturedAt: string; changes: { entity: TargetCorrection["entity"]; id: string; key: string; field: TargetCorrection["field"]; before: string | number | null; after: string | number | null }[] };

const keysOf = (entity: TargetCorrection["entity"]) => [...new Set(FY27_TARGET_CORRECTIONS.filter((c) => c.entity === entity).map((c) => c.key))];

async function loadCurrent(db: Db): Promise<CurrentValue[]> {
  const [areas, definitions, mappings, plans] = await Promise.all([
    db.strategicArea.findMany({ where: { planVersion: { code: PLAN_CODE }, code: { in: keysOf("StrategicArea") } }, select: { id: true, code: true, kpiTarget: true } }),
    db.kpiDefinition.findMany({ where: { metricKey: { in: keysOf("KpiDefinition") } }, select: { id: true, metricKey: true, target: true } }),
    db.kpiMeasureMapping.findMany({ where: { measureKpi: { metricKey: { in: keysOf("KpiMeasureMapping") } } }, select: { id: true, targetBudget: true, targetStretch: true, measureKpi: { select: { metricKey: true } } } }),
    db.planVersion.findMany({ where: { code: { in: keysOf("PlanVersion") } }, select: { id: true, code: true, goal: true } }),
  ]);
  return [
    ...areas.map((a) => ({ entity: "StrategicArea" as const, key: a.code, field: "kpiTarget" as const, id: a.id, value: a.kpiTarget })),
    ...definitions.map((d) => ({ entity: "KpiDefinition" as const, key: d.metricKey, field: "target" as const, id: d.id, value: d.target })),
    ...mappings.flatMap((m) => [
      { entity: "KpiMeasureMapping" as const, key: m.measureKpi.metricKey, field: "targetBudget" as const, id: m.id, value: m.targetBudget },
      { entity: "KpiMeasureMapping" as const, key: m.measureKpi.metricKey, field: "targetStretch" as const, id: m.id, value: m.targetStretch },
    ]),
    ...plans.map((p) => ({ entity: "PlanVersion" as const, key: p.code, field: "goal" as const, id: p.id, value: p.goal })),
  ];
}

async function write(tx: Tx, entity: TargetCorrection["entity"], id: string, field: TargetCorrection["field"], value: string | number | null) {
  if (entity === "StrategicArea") await tx.strategicArea.update({ where: { id }, data: { kpiTarget: value as string | null } });
  else if (entity === "KpiDefinition") await tx.kpiDefinition.update({ where: { id }, data: { target: value as string | null } });
  else if (entity === "PlanVersion") await tx.planVersion.update({ where: { id }, data: { goal: value as string | null } });
  else await tx.kpiMeasureMapping.update({ where: { id }, data: { [field]: value as number | null } });
}

const blocking = (plan: ReturnType<typeof planTargetCorrections>) => plan.drift.filter((d) => d.state !== "already-applied");

function report(plan: ReturnType<typeof planTargetCorrections>) {
  console.log(`\nFY27 targets — ${plan.changes.length} change(s), ${plan.drift.length} untouched.`);
  for (const change of plan.changes) console.log(`\n${describeTargetCorrection(change)}`);
  for (const d of plan.drift) {
    const label = d.state === "already-applied" ? "already applied" : d.state === "missing" ? "RECORD MISSING" : "CHANGED SINCE THE CORRECTION WAS WRITTEN";
    console.log(`\n${d.correction.entity} ${d.correction.key} · ${d.correction.field}: ${label}${d.state === "missing" ? "" : `\n  found: ${d.found ?? "(empty)"}`}`);
  }
  if (blocking(plan).length) console.log("\nRefusing to write while any record is missing or has drifted. Nothing was written.");
}

async function apply() {
  const plan = planTargetCorrections(await loadCurrent(prisma));
  if (blocking(plan).length) {
    report(plan);
    throw new Error("Refusing to apply: a record is missing or has changed.");
  }
  if (plan.changes.length === 0) return console.log("Nothing to do: every FY27 target already reads as reviewed.");
  refuseExistingSnapshot(SNAPSHOT);
  const body: Snapshot = {
    version: 1,
    capturedAt: new Date().toISOString(),
    changes: plan.changes.map(({ correction: c, id }) => ({ entity: c.entity, id, key: c.key, field: c.field, before: c.from, after: c.to })),
  };
  await setAsideIfUncommitted(SNAPSHOT, () => prisma.$transaction(
    async (tx: Tx) => {
      const recheck = planTargetCorrections(await loadCurrent(tx));
      if (blocking(recheck).length || recheck.changes.length !== plan.changes.length) throw new Error("Refusing to write: a record changed while the correction was being applied.");
      for (const { correction: c, id } of plan.changes) {
        await write(tx, c.entity, id, c.field, c.to);
        await tx.auditLog.create({
          data: { userId: null, action: "UPDATE", entity: c.entity, entityId: id, before: { [c.field]: c.from }, after: { [c.field]: c.to, key: c.key, source: "fy27-targets-board-pre-read" } },
        });
      }
      // Written before the commit: a failed write rolls the change back.
      await writeNewSnapshot(SNAPSHOT, body);
    },
    SCRIPT_TRANSACTION,
  ));
  console.log(`\nWrote ${plan.changes.length} FY27 target change(s). Snapshot: ${SNAPSHOT}`);
}

async function revert() {
  const body = JSON.parse(await readFile(SNAPSHOT, "utf8")) as Snapshot;
  if (body.version !== 1 || !Array.isArray(body.changes)) throw new Error(`Refusing to revert: ${SNAPSHOT} is not a version 1 snapshot. Nothing was written.`);
  await prisma.$transaction(
    async (tx: Tx) => {
      const current = await loadCurrent(tx);
      for (const c of body.changes) {
        const row = current.find((r) => r.entity === c.entity && r.id === c.id && r.field === c.field);
        if (!row || String(row.value) !== String(c.after)) throw new Error(`Refusing to revert: ${c.entity} ${c.key} · ${c.field} no longer holds what the correction wrote. Nothing was written.`);
      }
      for (const c of body.changes) {
        await write(tx, c.entity, c.id, c.field, c.before);
        await tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: c.entity, entityId: c.id, before: { [c.field]: c.after }, after: { [c.field]: c.before, key: c.key, reverted: true } } });
      }
    },
    SCRIPT_TRANSACTION,
  );
  console.log(`\nReverted ${body.changes.length} FY27 target change(s) from ${SNAPSHOT}.`);
}

async function main() {
  if (REVERT) await revert();
  else if (APPLY) await apply();
  else report(planTargetCorrections(await loadCurrent(prisma)));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
