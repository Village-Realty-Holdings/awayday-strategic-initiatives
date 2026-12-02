import "dotenv/config";
import { readFile } from "node:fs/promises";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { SCRIPT_TRANSACTION, refuseExistingSnapshot, setAsideIfUncommitted, snapshotPath as snapshotFile, writeNewSnapshot } from "./script-snapshot";
import { describeStep, planStep, readStepRecord, revertStep, writeStep, type StepInput } from "../src/lib/deck-draft-step";
import type { Tx } from "../src/lib/plan-draft-load";

// Moves the open v3 charter deck review into the FY27 plan draft (design §4 and
// §8; PR P5): slide 40 is remapped from "new" to FY27-SI-010 (a move, not a
// retirement), the items are compared with the draft, and the deck is linked to
// it (IN_DRAFT). No draft change is added; no live row is changed.
//
//   npx tsx prisma/deck-v3-into-draft.ts                                          # dry run
//   npx tsx prisma/deck-v3-into-draft.ts --apply --expect <hash> --snapshot .deck-into-draft-fy27.json
//   npx tsx prisma/deck-v3-into-draft.ts --revert --snapshot .deck-into-draft-fy27.json
//   (--deck <id> picks the deck when more than one v3 review is open)
//
// Safety (see prisma/script-snapshot.ts): dry run by default; --apply needs the
// dry run's hash, so a change to the deck or the draft since then refuses; one
// serializable transaction that plans again inside itself, takes the draft's
// lock and writes an audit row; the undo record is written before the commit
// and never overwritten; --revert only while nothing has used what it wrote.
// Run by engineering after a database backup, after the version 1 backfill.

const SET_FILE = ".deck-into-draft.json";
const INPUT: Omit<StepInput, "deckId"> = {
  planCode: "FY27",
  revision: "v3",
  remaps: [{ slide: 40, charter: "OTAs: most lookers and bookers", from: "new", code: "FY27-SI-010", si: "Listing Optimization" }],
  by: "Data step (engineering)",
};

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
  const input: StepInput = { ...INPUT, deckId: arg(args, "--deck") };
  try {
    if (args.includes("--revert")) {
      const path = snapshotFile(args, SET_FILE);
      const record = readStepRecord(JSON.parse(await readFile(path, "utf8")));
      if (typeof record === "string") throw new Error(`Refusing to revert: ${path} is ${record}. Nothing was written.`);
      await prisma.$transaction((tx) => revertStep(tx as unknown as Tx, record), SCRIPT_TRANSACTION);
      console.log(`Reverted: deck ${record.deckId} is ${record.before.status} again with its ${record.before.items.length} earlier items.`);
      return;
    }
    if (args.includes("--apply")) {
      const expect = arg(args, "--expect");
      if (!expect) throw new Error("--apply needs --expect <hash> from the dry run. Nothing was written.");
      const now = await prisma.$transaction((tx) => planStep(tx as unknown as Tx, input), { ...SCRIPT_TRANSACTION, isolationLevel: "RepeatableRead" });
      if (now.kind === "done") return void console.log(describeStep(now, input));
      const path = snapshotFile(args, SET_FILE);
      refuseExistingSnapshot(path);
      const record = await setAsideIfUncommitted(path, () =>
        prisma.$transaction(async (tx) => {
          const written = await writeStep(tx as unknown as Tx, input, expect, new Date());
          // Before the commit: a failed write rolls the rows back, and a committed run always has its undo record.
          await writeNewSnapshot(path, written);
          return written;
        }, SCRIPT_TRANSACTION),
      );
      console.log(`Linked deck ${record.deckId} to the ${record.planCode} draft ${record.draftId}. Undo record: ${path}`);
      return;
    }
    console.log(`Dry run for ${input.planCode}. Nothing is written.\n`);
    console.log(describeStep(await prisma.$transaction((tx) => planStep(tx as unknown as Tx, input), { ...SCRIPT_TRANSACTION, isolationLevel: "RepeatableRead" }), input));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
