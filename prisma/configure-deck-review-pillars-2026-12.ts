import { runCorrections } from "./reviewed-corrections-runner";
import { DECK_REVIEW_PILLAR_CORRECTIONS } from "../src/lib/deck-review-pillars-2026-12";

// Prints — or, with --apply, writes — the pillar and enabler objectives and
// owners from the post-board charter deck v3 that wait in the draft deck
// review. See src/lib/deck-review-pillars-2026-12.ts for every value, the
// sources and what is left for an admin.
//
//   npx tsx prisma/configure-deck-review-pillars-2026-12.ts                                       # dry run
//   npx tsx prisma/configure-deck-review-pillars-2026-12.ts --apply --snapshot deck-pillars.json
//   npx tsx prisma/configure-deck-review-pillars-2026-12.ts --revert --snapshot deck-pillars.json
//
// Safety: see prisma/reviewed-corrections-runner.ts.

runCorrections("deck-review-pillars-2026-12", DECK_REVIEW_PILLAR_CORRECTIONS, ".deck-review-pillars-before.json");
