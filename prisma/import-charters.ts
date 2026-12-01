import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import "dotenv/config";
import { PrismaClient } from "./generated/node/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { parseCharterExport, type CharterExport } from "../src/lib/charter-export";
import { formatImportPlan, parseDecisionsFile, parseImportArgs, planCharterImport, readyToApply } from "../src/lib/charter-import-plan";
import { applyCharterPlan, loadCharterState, Refused, type Tx } from "../src/lib/charter-import-db";

// ---------------------------------------------------------------------------
// Import a plan from a validated charter export (see src/lib/charter-export.ts).
//
//   npm run db:import:charters -- --source export.json [--baseline prior.json]
//        [--accept KEY]… [--keep KEY]… [--decisions decisions.json] [--by NAME] [--apply]
//
// Dry run by default: it reads, prints exactly what --apply would write, and
// writes nothing. --apply refuses while there are errors or flags without a
// decision. Nothing is ever deleted: SIs the export retires get an effective
// date. Every write is audited, and the import run records the source, its
// revision and hash, the decisions and a snapshot of what was written, which
// the next import uses to tell app edits from deck changes.
// ---------------------------------------------------------------------------

const args = parseImportArgs(process.argv.slice(2));

function readExport(path: string, what: string): { data: CharterExport; hash: string; file: string } {
  const text = readFileSync(path, "utf8");
  const parsed = parseCharterExport(text);
  if (!parsed.ok) {
    console.error(`The ${what} ${path} is not a valid charter export:\n${parsed.errors.map((e) => `  ✗ ${e}`).join("\n")}`);
    process.exit(1);
  }
  return { data: parsed.data, hash: createHash("sha256").update(text).digest("hex"), file: basename(path) };
}

const source = readExport(args.source, "source");
const baseline = args.baseline ? readExport(args.baseline, "baseline") : null;
if (baseline && baseline.data.plan.code !== source.data.plan.code) {
  console.error(`The baseline is for plan ${baseline.data.plan.code}, the source for ${source.data.plan.code}.`);
  process.exit(1);
}
const fileDecisions = args.decisions ? parseDecisionsFile(readFileSync(args.decisions, "utf8")) : { accept: [], keep: [] };
const decisions = { accept: [...fileDecisions.accept, ...args.accept], keep: [...fileDecisions.keep, ...args.keep] };

const connectionString = process.env.DIRECT_URL;
if (!connectionString) throw new Error("Set DIRECT_URL to the target Postgres connection string.");
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

async function main() {
  // One serializable transaction: the state the preview shows is the state the
  // writes are based on, and a concurrent edit aborts the import instead of being overwritten.
  const outcome = await prisma.$transaction(
    async (tx) => {
      const state = await loadCharterState(tx as unknown as Tx, source.data, { baseline, decisions });
      const plan = planCharterImport(state.input);
      const report = (apply: boolean) =>
        formatImportPlan(plan, { apply, source: { name: source.data.source.name, revision: source.data.source.revision, hash: source.hash, baseline: state.priorLabel } });
      if (!args.apply) return { report: report(false), result: null };
      if (!readyToApply(plan)) throw new Refused(`${report(false)}\n\nRefusing to apply.`);
      const result = await applyCharterPlan(tx as unknown as Tx, state, plan, { data: source.data, sourceHash: source.hash, createdBy: args.by });
      return { report: report(true), result };
    },
    { isolationLevel: "Serializable", timeout: 60_000 },
  );
  console.log(outcome.report);
  if (outcome.result) console.log(JSON.stringify(outcome.result, null, 2));
}

main()
  .catch((error) => {
    if (error instanceof Refused) console.error(error.message);
    else console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
