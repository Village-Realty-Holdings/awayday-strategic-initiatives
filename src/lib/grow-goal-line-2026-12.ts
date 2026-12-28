/**
 * Grow New Units' goal line without October's budget figures. A goal line is
 * stored once per measure, not per month, so "YTD budget 2,608 (+28%)" and
 * "full-year budget 3,152" showed on November's card as well. Decided by
 * Hannah Norowitz on 2026-12-28.
 *
 * Source: BD 2026 Master, "Reporting" tab, AA15 (the sum of the twelve monthly
 * 2026 budgets, AA3:AA14), read 2026-12-28: 3,148 units. The October review
 * read 3,152 from the same live file. The FY27 figures are unchanged. Each
 * month's budget stays in that month's figures.
 *
 * Only the goal line is written: no observation, mapping or approved status.
 * Run by prisma/configure-grow-goal-line-2026-12.ts (dry run by default).
 */

import type { Correction } from "./reviewed-corrections";

export const GROW_GOAL_LINE_CORRECTIONS: readonly Correction[] = [
  {
    kind: "field",
    entity: "KpiDefinition",
    key: "user_review:bd_unit_adds",
    field: "target",
    from: "YTD budget 2,608 (+28%) · full-year budget 3,152 already passed · FY27 22% gross adds (30% stretch)",
    to: "2026 goal +3,148 units · FY27 22% gross adds (30% stretch)",
    reason: "The line is shared by every month, so it states the year's goal and not one month's budget. 3,148 is the BD 2026 Master's full-year budget, read 2026-12-28; decided 2026-12-28.",
  },
];
