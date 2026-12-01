/**
 * Reviewed one-off content corrections to the FY27 plan's areas, KPI
 * definitions and measure mappings: what each value must be now, what it must
 * be before, and why. Pure: the planner reads a snapshot of the stored values
 * and returns what would change and what it refuses to touch, so the same code
 * proves the end state, the drift guard and idempotency. Run by
 * prisma/reviewed-corrections-runner.ts (dry run by default).
 *
 * Every field change names the exact value it expects to find; anything else
 * is drift and is never overwritten. A mapping is only ever created where the
 * definition has none and its area has no other active mapping, so a pillar or
 * enabler keeps exactly one primary measure. Nothing is deleted on apply, and
 * no observation, publication state or revision is touched.
 */

export type AreaField = "goal" | "owner" | "kpiName" | "kpiTarget";
export type DefinitionField = "name" | "target" | "strategicArea";

export type FieldCorrection =
  | { kind: "field"; entity: "StrategicArea"; key: string; field: AreaField; from: string | null; to: string | null; reason: string }
  | {
      kind: "field";
      entity: "KpiDefinition";
      key: string;
      /** strategicArea is written as the area's code and stored as its id. */
      field: DefinitionField;
      from: string | null;
      to: string | null;
      reason: string;
    };

export type MappingConfig = {
  calculation: "DIRECT";
  timeBasis: "MONTHLY" | "YTD" | "LTM" | "POINT_IN_TIME";
  displayFormat: "percent" | "currency" | "number";
  higherIsBetter: boolean;
  targetBudget: number | null;
  targetStretch: number | null;
};

/** A new active mapping that makes the definition its area's primary measure. */
export type MappingCreation = { kind: "mapping"; entity: "KpiMeasureMapping"; key: string; area: string; to: MappingConfig; reason: string };

export type Correction = FieldCorrection | MappingCreation;

export type StoredArea = { id: string; code: string } & Record<AreaField, string | null>;
export type StoredDefinition = { id: string; metricKey: string; name: string; target: string | null; areaCode: string | null };
export type StoredMapping = MappingConfig & { id: string; metricKey: string; areaCode: string | null; active: boolean; inputMetricKey: string | null; denominatorMetricKey: string | null };
export type StoredState = { areas: StoredArea[]; definitions: StoredDefinition[]; mappings: StoredMapping[] };

export type DriftState = "missing" | "already-applied" | "unexpected" | "area-has-primary";
export type CorrectionPlan = {
  /** id: the record to write; for a mapping creation, the definition's id. */
  changes: { correction: Correction; id: string }[];
  drift: { correction: Correction; state: DriftState; found: string | null }[];
};

const MAPPING_FIELDS = ["calculation", "timeBasis", "displayFormat", "higherIsBetter", "targetBudget", "targetStretch"] as const;

export function sameMapping(stored: StoredMapping, to: MappingConfig): boolean {
  return (
    stored.active &&
    stored.inputMetricKey === null &&
    stored.denominatorMetricKey === null &&
    MAPPING_FIELDS.every((f) => (typeof to[f] === "number" ? Number(stored[f]) === to[f] : stored[f] === to[f]))
  );
}

export function describeMapping(m: Pick<MappingConfig, (typeof MAPPING_FIELDS)[number]> & { active?: boolean }): string {
  return MAPPING_FIELDS.map((f) => `${f}=${m[f] ?? "(empty)"}`).join(", ") + (m.active === undefined ? "" : `, active=${m.active}`);
}

/** The stored value of a field correction's target, or undefined when the record is missing. */
export function storedField(state: StoredState, c: FieldCorrection): { id: string; value: string | null } | undefined {
  if (c.entity === "StrategicArea") {
    const area = state.areas.find((a) => a.code === c.key);
    return area && { id: area.id, value: area[c.field] };
  }
  const definition = state.definitions.find((d) => d.metricKey === c.key);
  if (!definition) return undefined;
  return { id: definition.id, value: c.field === "strategicArea" ? definition.areaCode : definition[c.field] };
}

/** What the corrections would write, and what they refuse to touch. Pure. */
export function planCorrections(state: StoredState, corrections: readonly Correction[]): CorrectionPlan {
  const plan: CorrectionPlan = { changes: [], drift: [] };
  for (const correction of corrections) {
    if (correction.kind === "field") {
      const row = storedField(state, correction);
      if (!row) plan.drift.push({ correction, state: "missing", found: null });
      else if (row.value === correction.to) plan.drift.push({ correction, state: "already-applied", found: row.value });
      else if (row.value !== correction.from) plan.drift.push({ correction, state: "unexpected", found: row.value });
      else plan.changes.push({ correction, id: row.id });
      continue;
    }
    const definition = state.definitions.find((d) => d.metricKey === correction.key);
    if (!definition || !state.areas.some((a) => a.code === correction.area)) {
      plan.drift.push({ correction, state: "missing", found: null });
      continue;
    }
    const own = state.mappings.find((m) => m.metricKey === correction.key);
    // The area is judged as it will be once the field corrections run: another
    // definition's active mapping there would leave two primaries.
    const rival = state.mappings.find((m) => m.active && m.metricKey !== correction.key && m.areaCode === correction.area);
    if (own && sameMapping(own, correction.to)) plan.drift.push({ correction, state: "already-applied", found: describeMapping(own) });
    else if (own) plan.drift.push({ correction, state: "unexpected", found: describeMapping(own) });
    else if (rival) plan.drift.push({ correction, state: "area-has-primary", found: `${rival.metricKey} is already ${correction.area}'s active measure` });
    else plan.changes.push({ correction, id: definition.id });
  }
  return plan;
}

/** Drift that stops a run: anything except a correction already in place. */
export const blockingDrift = (plan: CorrectionPlan) => plan.drift.filter((d) => d.state !== "already-applied");

export function describeChange(change: CorrectionPlan["changes"][number]): string {
  const c = change.correction;
  const show = (v: string | null) => (v === null ? "(empty)" : v);
  if (c.kind === "mapping") return [`KpiMeasureMapping ${c.key} · create (definition ${change.id})`, `  from: (no mapping)`, `    to: ${describeMapping({ ...c.to, active: true })}`, `  why:  ${c.reason}`].join("\n");
  return [`${c.entity} ${c.key} · ${c.field} (${change.id})`, `  from: ${show(c.from)}`, `    to: ${show(c.to)}`, `  why:  ${c.reason}`].join("\n");
}

export function describeDrift(d: CorrectionPlan["drift"][number]): string {
  const c = d.correction;
  const label = { "already-applied": "already applied", missing: "RECORD MISSING", unexpected: "CHANGED SINCE THE CORRECTION WAS WRITTEN", "area-has-primary": "AREA ALREADY HAS AN ACTIVE MEASURE" }[d.state];
  const what = c.kind === "mapping" ? `KpiMeasureMapping ${c.key} · create` : `${c.entity} ${c.key} · ${c.field}`;
  return `${what}: ${label}${d.found === null ? "" : `\n  found: ${d.found}`}`;
}
