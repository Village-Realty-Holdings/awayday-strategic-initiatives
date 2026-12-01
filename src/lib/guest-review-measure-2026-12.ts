/**
 * Guest Experience is measured by the average guest review score, as the
 * October 2026 Results page measures it, in place of the "guest satisfaction
 * score 75% / 80%" the plan carried. Decided by Angel on 2026-12-01.
 *
 * Source: the October 2026 Results page (Strategy, data as of 16 Nov 2026),
 * Guest Experience section: "Measure · Guest review score — 4.64 average guest
 * review score, October (DOMO Reviews)"; average review score October 4.64,
 * YTD 4.65, 2026 goal 4.65, FY27 4.65, stretch 4.70; "Goal is a 4.65 average
 * with no brand under 4.5; FY27 stretch 4.70 with no brand under 4.55"; data
 * notes: "The pre-read sets no FY27 guest review goal, so that card keeps 4.65
 * and the 4.70 stretch."
 *
 * The October figures themselves (4.64 monthly, 4.65 YTD) are already stored
 * as approved observations of user_review:guest_review_score from that page,
 * with their provenance; nothing here writes a figure. This makes that
 * reviewed definition Guest's primary measure (linked to the area, with one
 * active mapping, as the five value drivers' October measures are) and
 * rewrites the plan's Guest measure lines. Run by
 * prisma/configure-guest-review-measure-2026-12.ts (dry run by default).
 */

import type { Correction } from "./reviewed-corrections";

const SOURCE = "October 2026 Results page, Guest Experience: average guest review score (DOMO), 2026 goal 4.65, FY27 4.65, stretch 4.70; decided 2026-12-01";
const OLD_NAME = "Guest satisfaction score";
const OLD_TARGET = "75% target; 80% stretch";
const NEW_NAME = "Guest review score (DOMO)";
const NEW_TARGET = "4.65 average guest review score in FY27, no brand under 4.5; 4.70 stretch, no brand under 4.55";

export const GUEST_REVIEW_MEASURE_CORRECTIONS: readonly Correction[] = [
  { kind: "field", entity: "StrategicArea", key: "GUEST", field: "kpiName", from: OLD_NAME, to: NEW_NAME, reason: `${SOURCE}. Replaces the satisfaction score, a different measure on a different scale.` },
  { kind: "field", entity: "StrategicArea", key: "GUEST", field: "kpiTarget", from: OLD_TARGET, to: NEW_TARGET, reason: `${SOURCE}; the floor and stretch floor as the page states them.` },
  // The FY27 planning definition repeats its area's measure line.
  { kind: "field", entity: "KpiDefinition", key: "FY27:GUEST", field: "name", from: OLD_NAME, to: NEW_NAME, reason: `${SOURCE}; the planning definition repeats its area's measure.` },
  { kind: "field", entity: "KpiDefinition", key: "FY27:GUEST", field: "target", from: OLD_TARGET, to: NEW_TARGET, reason: `${SOURCE}; the planning definition repeats its area's FY27 line.` },
  // The reviewed October measure becomes Guest's primary measure.
  { kind: "field", entity: "KpiDefinition", key: "user_review:guest_review_score", field: "strategicArea", from: null, to: "GUEST", reason: "The reviewed October measure belongs to Guest Experience, as each value driver's October measure belongs to its pillar." },
  {
    kind: "field",
    entity: "KpiDefinition",
    key: "user_review:guest_review_score",
    field: "target",
    from: null,
    to: "2026 goal 4.65 · FY27 4.65 · 4.70 stretch",
    reason: `${SOURCE}. Written like the value drivers' October measures; middle dots keep each figure its own marker.`,
  },
  {
    kind: "mapping",
    entity: "KpiMeasureMapping",
    key: "user_review:guest_review_score",
    area: "GUEST",
    // YTD, as the value drivers' October measures are rated; a higher score is better.
    to: { calculation: "DIRECT", timeBasis: "YTD", displayFormat: "number", higherIsBetter: true, targetBudget: 4.65, targetStretch: 4.7 },
    reason: `${SOURCE}. One active mapping makes it Guest's primary measure; FY27 budget 4.65, stretch 4.70.`,
  },
];
