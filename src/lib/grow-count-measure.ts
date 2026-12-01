/**
 * FY27:GROW becomes a count of unit adds (decided 2026-12-01).
 *
 * The October 2026 primary KPI mapping audit (docs/october-2026-primary-kpi-
 * mapping-audit.md, C1) found the Grow measure declared as a percent ("Gross unit
 * adds", percent, 23 / 28) while every value stored for it is a count of BD
 * Master unit adds (YTD 3,340). Angel chose the count. This correction changes
 * only how FY27:GROW is measured: its unit and display format, on the definition
 * and on its mapping.
 *
 * Deliberately left alone:
 *  * the metric key, its name, its observations, their provenance, periods,
 *    scopes and revisions (nothing about a stored value changes);
 *  * the targets: the definition's text "23% budget; 28% stretch" and the
 *    mapping's 23 / 28 are growth percentages, not counts. Which count targets
 *    replace them is for Angel to settle with Alex (audit decisions D1 / D3);
 *  * which definition is Grow's primary (the mapping's `active` flag).
 */

export const GROW_METRIC_KEY = "FY27:GROW";

/** What the correction expects to find, and what it stores. */
export const GROW_COUNT_CHANGE = {
  definition: { from: { unit: "percent", displayFormat: "percent" }, to: { unit: "units", displayFormat: "number" } },
  mapping: { from: { displayFormat: "percent" }, to: { displayFormat: "number" } },
} as const;

export type GrowState = {
  id: string;
  metricKey: string;
  unit: string | null;
  displayFormat: string | null;
  mapping: { id: string; displayFormat: string } | null;
};

export type GrowWrite =
  | { kind: "definition"; id: string; before: { unit: string | null; displayFormat: string | null }; after: { unit: string; displayFormat: string } }
  | { kind: "mapping"; id: string; before: { displayFormat: string }; after: { displayFormat: string } };

export type GrowPlan = { state: "ready" | "already-applied" | "missing" | "drifted"; writes: GrowWrite[]; found?: string };

/** The writes that make FY27:GROW a count, or why none are made. Refuses on anything it did not expect. */
export function planGrowCount(row: GrowState | null): GrowPlan {
  if (!row || row.metricKey !== GROW_METRIC_KEY) return { state: "missing", writes: [] };
  const { definition, mapping } = GROW_COUNT_CHANGE;
  const writes: GrowWrite[] = [];
  const def = { unit: row.unit, displayFormat: row.displayFormat };
  const found = `unit=${row.unit ?? "∅"} displayFormat=${row.displayFormat ?? "∅"} mapping=${row.mapping?.displayFormat ?? "none"}`;

  if (def.unit === definition.from.unit && def.displayFormat === definition.from.displayFormat) {
    writes.push({ kind: "definition", id: row.id, before: def, after: { ...definition.to } });
  } else if (!(def.unit === definition.to.unit && def.displayFormat === definition.to.displayFormat)) {
    return { state: "drifted", writes: [], found };
  }
  if (row.mapping) {
    if (row.mapping.displayFormat === mapping.from.displayFormat) {
      writes.push({ kind: "mapping", id: row.mapping.id, before: { displayFormat: row.mapping.displayFormat }, after: { ...mapping.to } });
    } else if (row.mapping.displayFormat !== mapping.to.displayFormat) {
      return { state: "drifted", writes: [], found };
    }
  }
  return { state: writes.length ? "ready" : "already-applied", writes, found };
}

/**
 * Why a snapshot's writes cannot be reverted, or an empty list when every
 * written record still holds exactly what the correction wrote. A revert puts
 * the old values back only then: an edit made since is never overwritten.
 */
export function growRevertDrift(row: GrowState | null, writes: readonly GrowWrite[]): string[] {
  if (!row || row.metricKey !== GROW_METRIC_KEY) return [`${GROW_METRIC_KEY} is missing.`];
  const drift: string[] = [];
  for (const w of writes) {
    if (w.kind === "definition") {
      if (w.id !== row.id || row.unit !== w.after.unit || row.displayFormat !== w.after.displayFormat) {
        drift.push(`definition ${w.id} holds unit=${row.unit ?? "∅"} displayFormat=${row.displayFormat ?? "∅"}, not what the correction wrote.`);
      }
    } else if (!row.mapping || w.id !== row.mapping.id || row.mapping.displayFormat !== w.after.displayFormat) {
      drift.push(`mapping ${w.id} holds displayFormat=${row.mapping?.displayFormat ?? "none"}, not what the correction wrote.`);
    }
  }
  return drift;
}
