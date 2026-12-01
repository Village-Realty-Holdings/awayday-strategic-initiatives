import { runCorrections } from "./reviewed-corrections-runner";
import { GUEST_REVIEW_MEASURE_CORRECTIONS } from "../src/lib/guest-review-measure-2026-12";

// Prints — or, with --apply, writes — Guest Experience's measure as the
// average guest review score (October 2026 Results page), replacing the
// satisfaction score: the area's and FY27 planning definition's measure lines,
// and user_review:guest_review_score as Guest's primary measure. See
// src/lib/guest-review-measure-2026-12.ts for every value and why.
//
//   npx tsx prisma/configure-guest-review-measure-2026-12.ts                                       # dry run
//   npx tsx prisma/configure-guest-review-measure-2026-12.ts --apply --snapshot guest-review.json
//   npx tsx prisma/configure-guest-review-measure-2026-12.ts --revert --snapshot guest-review.json
//
// Safety: see prisma/reviewed-corrections-runner.ts.

runCorrections("guest-review-measure-2026-12", GUEST_REVIEW_MEASURE_CORRECTIONS, ".guest-review-measure-before.json");
