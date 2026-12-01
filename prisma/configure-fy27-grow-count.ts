import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { GROW_METRIC_KEY, growRevertDrift, planGrowCount, type GrowWrite } from "../src/lib/grow-count-measure";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath, writeNewSnapshot } from "./script-snapshot";

// Prints — or, with --apply, writes — FY27:GROW as a count of unit adds (unit and
// display format only). See src/lib/grow-count-measure.ts for what is left alone.
//
//   npx tsx prisma/configure-fy27-grow-count.ts                                   # dry run
//   npx tsx prisma/configure-fy27-grow-count.ts --apply --snapshot grow.json      # write
//   npx tsx prisma/configure-fy27-grow-count.ts --revert --snapshot grow.json     # undo

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("Set DATABASE_URL to the target Postgres connection string.");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
const args = process.argv.slice(2);
const SNAPSHOT = snapshotPath(args, ".fy27-grow-count-before.json");
const describe = (w: GrowWrite) => `${w.kind} ${w.id}: ${JSON.stringify(w.before)} → ${JSON.stringify(w.after)}`;

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function load(db: PrismaClient | Tx = prisma) {
  const row = await db.kpiDefinition.findUnique({
    where: { metricKey: GROW_METRIC_KEY },
    select: { id: true, metricKey: true, unit: true, displayFormat: true, measureMapping: { select: { id: true, displayFormat: true } } },
  });
  return row ? { ...row, mapping: row.measureMapping } : null;
}

async function main() {
  if (args.includes("--revert")) {
    const writes = JSON.parse(await readFile(SNAPSHOT, "utf8")) as GrowWrite[];
    await prisma.$transaction(async (tx) => {
      // Revert only what still holds exactly what the correction wrote.
      const drift = growRevertDrift(await load(tx), writes);
      if (drift.length) throw new Error(`Refusing to revert: ${drift.join(" ")} Nothing was written.`);
      for (const w of writes) {
        if (w.kind === "definition") await tx.kpiDefinition.update({ where: { id: w.id }, data: w.before });
        else await tx.kpiMeasureMapping.update({ where: { id: w.id }, data: w.before });
        await tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: w.kind === "definition" ? "KpiDefinition" : "KpiMeasureMapping", entityId: w.id, before: w.after, after: { ...w.before, source: "fy27-grow-count revert" } } });
      }
    }, SCRIPT_TRANSACTION);
    console.log(`Reverted ${writes.length} write(s) from ${SNAPSHOT}.`);
    return;
  }
  const plan = planGrowCount(await load());
  console.log(`FY27:GROW as a count: ${plan.state}${plan.found ? ` (found ${plan.found})` : ""}`);
  for (const w of plan.writes) console.log(`  ${describe(w)}`);
  console.log("Targets (23% budget; 28% stretch and the mapping's 23 / 28), observations and the active flag are untouched.");
  if (plan.state === "missing" || plan.state === "drifted") throw new Error("Refusing: FY27:GROW is missing or not as expected. Nothing was written.");
  if (!args.includes("--apply") || plan.writes.length === 0) return;
  refuseExistingSnapshot(SNAPSHOT);
  await setAsideIfUncommitted(SNAPSHOT, () => prisma.$transaction(
    async (tx) => {
      if (planGrowCount(await load(tx)).writes.length !== plan.writes.length) throw new Error("FY27:GROW changed while applying. Nothing was written.");
      for (const w of plan.writes) {
        if (w.kind === "definition") await tx.kpiDefinition.update({ where: { id: w.id }, data: w.after });
        else await tx.kpiMeasureMapping.update({ where: { id: w.id }, data: w.after });
        await tx.auditLog.create({ data: { userId: null, action: "UPDATE", entity: w.kind === "definition" ? "KpiDefinition" : "KpiMeasureMapping", entityId: w.id, before: w.before, after: { ...w.after, metricKey: GROW_METRIC_KEY, source: "fy27-grow-count 2026-12-01" } } });
      }
      // Written before the commit: a failed write rolls the change back.
      await writeNewSnapshot(SNAPSHOT, plan.writes);
    },
    SCRIPT_TRANSACTION,
  ));
  console.log(`Wrote ${plan.writes.length} change(s). Snapshot: ${SNAPSHOT}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
