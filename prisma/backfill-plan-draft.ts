import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath as snapshotFile, writeNewSnapshot } from "./script-snapshot";
import { describeBaseline, loadBaselineState, planBaseline, readBaselineRecord, revertBaseline, writeBaseline, type Tx } from "../src/lib/plan-baseline";

// Creates version 1 of a plan (a BASELINE snapshot of its live managed fields)
// and the plan's empty draft built on it (design §4; PR P3). No live row is
// changed; the draft stays dark until the `plan.draft` setting is "on".
//
//   npx tsx prisma/backfill-plan-draft.ts                                        # dry run (FY27)
//   npx tsx prisma/backfill-plan-draft.ts --apply --expect <hash> --snapshot .plan-draft-baseline-fy27.json
//   npx tsx prisma/backfill-plan-draft.ts --revert --snapshot .plan-draft-baseline-fy27.json
//   (--plan <code> picks another plan; FY27 by default)
//
// Safety (see prisma/script-snapshot.ts): dry run by default; --apply needs the
// dry run's snapshot hash, so a live change since the dry run refuses; one
// serializable transaction that re-plans inside itself, with an audit row per
// row written; the undo record is written before the commit and never
// overwritten; --revert removes the two rows only while nothing has used them.
// Run by engineering after a database backup.

const SET_FILE = ".plan-draft-baseline.json";
const BY = "Backfill (engineering)";

function arg(args: readonly string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value. Nothing was written.`);
  return value;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Set DATABASE_URL to the target Postgres connection string.");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const args = process.argv.slice(2);
  const planCode = arg(args, "--plan") ?? "FY27";
  try {
    if (args.includes("--revert")) {
      const path = snapshotFile(args, SET_FILE);
      const record = readBaselineRecord(JSON.parse(await readFile(path, "utf8")));
      if (typeof record === "string") throw new Error(`Refusing to revert: ${path} is ${record}. Nothing was written.`);
      if (args.includes("--plan") && record.planCode !== planCode) throw new Error(`Refusing to revert: ${path} is for ${record.planCode}, not ${planCode}. Nothing was written.`);
      await prisma.$transaction((tx) => revertBaseline(tx as unknown as Tx, record), SCRIPT_TRANSACTION);
      console.log(`Reverted: removed the ${record.planCode} draft ${record.draftId} and version 1 ${record.releaseId}.`);
      return;
    }
    if (args.includes("--apply")) {
      const expect = arg(args, "--expect");
      if (!expect) throw new Error("--apply needs --expect <hash> from the dry run. Nothing was written.");
      const now = planBaseline(await loadBaselineState(prisma as unknown as Tx, planCode), new Date());
      if (now.kind === "done") return void console.log(describeBaseline(now));
      const path = snapshotFile(args, SET_FILE);
      refuseExistingSnapshot(path);
      const record = await setAsideIfUncommitted(path, () =>
        prisma.$transaction(async (tx) => {
          const written = await writeBaseline(tx as unknown as Tx, planCode, expect, new Date(), BY);
          // Before the commit: a failed write rolls the rows back, and a committed run always has its undo record.
          await writeNewSnapshot(path, written);
          return written;
        }, SCRIPT_TRANSACTION),
      );
      console.log(`Wrote ${planCode} version 1 (${record.releaseId}) and its draft (${record.draftId}). Undo record: ${path}`);
      return;
    }
    const state = await loadBaselineState(prisma as unknown as Tx, planCode);
    console.log(`Dry run for ${planCode}. Nothing is written.\n`);
    console.log(describeBaseline(planBaseline(state, new Date())));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
