import { runCorrections } from "./reviewed-corrections-runner";
import { GROW_GOAL_LINE_CORRECTIONS } from "../src/lib/grow-goal-line-2026-12";

// Prints — or, with --apply, writes — Grow New Units' goal line without
// October's budget figures. See src/lib/grow-goal-line-2026-12.ts for the
// wording, its source and why.
//
//   npx tsx prisma/configure-grow-goal-line-2026-12.ts                                    # dry run
//   npx tsx prisma/configure-grow-goal-line-2026-12.ts --apply --snapshot grow-goal.json
//   npx tsx prisma/configure-grow-goal-line-2026-12.ts --revert --snapshot grow-goal.json
//
// Safety: see prisma/reviewed-corrections-runner.ts.

runCorrections("grow-goal-line-2026-12", GROW_GOAL_LINE_CORRECTIONS, ".grow-goal-line-before.json");
