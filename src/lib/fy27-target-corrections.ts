/**
 * FY27 targets as the board pre-read set them, applied to the records that
 * still carry the earlier figures. A one-off reviewed content correction, run
 * by prisma/configure-fy27-targets-2026-10.ts (dry run by default).
 *
 * Sources, which agree on every figure:
 *  * the October 2026 Results page (Strategy, data as of 16 Nov 2026), data
 *    notes: "FY27 budget and stretch follow the board pre-read as sent: M&A
 *    ~$33M acquired EBITDA with about a third from tuck-ins (stretch $47M);
 *    gross unit adds 22% (stretch 30%); owner unit churn 12% (stretch 11%);
 *    TRevPAR +1% (stretch +3%); shop NOI margin +25 bps ex-OTA (stretch +1 pt);
 *    lender EBITDA ~$175–180M budget, $200M+ stretch. These replace the earlier
 *    figures (tuck-ins at half, adds 23% / 28%, churn 13% / 10%)."
 *  * the post-board charter deck v3 (24 Nov 2026), pillar slides; its wording
 *    is used for the plan's FY27 target lines.
 *
 * Every change names the exact value it expects to find, so a newer edit is
 * reported as drift and never overwritten. Nothing is deleted, and no
 * observation, publication state or revision is touched.
 */

export type TargetEntity = "StrategicArea" | "KpiDefinition" | "KpiMeasureMapping" | "PlanVersion";

export type TargetCorrection = {
  entity: TargetEntity;
  /** The record's stable key: area code, metric key, the mapped definition's metric key, or plan code. */
  key: string;
  field: "kpiTarget" | "target" | "targetBudget" | "targetStretch" | "goal";
  from: string | number | null;
  to: string | number | null;
  reason: string;
};

const PRE_READ = "FY27 budget and stretch from the 12 Nov board pre-read, as the October 2026 Results page and the v3 charter deck state them";

/** The plan's FY27 target line per pillar, in the v3 deck's words. */
const AREA_LINES: { code: string; from: string; to: string }[] = [
  { code: "M&A", from: "$26M total; $11M via tuck-ins; $47M stretch", to: "$33M acquired EBITDA in FY27, 1/3 via tuck-ins; $47M stretch" },
  { code: "GROW", from: "23% budget; 28% stretch", to: "22% gross unit adds in FY27 (~5,000 units, ~420 a month); 30% stretch" },
  { code: "RETENTION", from: "11% budget; 9% stretch", to: "12% owner unit churn in FY27; 11% stretch" },
  { code: "TREVPAR", from: "1% budget; 5% stretch", to: "+1% TRevPAR growth a year; +3% stretch" },
  { code: "MARGIN", from: "+0.25% budget; +1% stretch", to: "+25 bps shop NOI margin vs PY, ex-OTA basis; +1 pt stretch" },
];

export const FY27_TARGET_CORRECTIONS: readonly TargetCorrection[] = [
  ...AREA_LINES.map((line) => ({ entity: "StrategicArea" as const, key: line.code, field: "kpiTarget" as const, from: line.from, to: line.to, reason: PRE_READ })),
  // The FY27 planning definitions repeat their area's line (M&A's already reads as the review does).
  ...AREA_LINES.filter((line) => line.code !== "M&A").map((line) => ({
    entity: "KpiDefinition" as const,
    key: `FY27:${line.code}`,
    field: "target" as const,
    from: line.from,
    to: line.to,
    reason: `${PRE_READ}; the planning definition repeats its area's FY27 line.`,
  })),
  // The October primary measures show the 2026 goal; the review states FY27 beside it.
  {
    entity: "KpiDefinition",
    key: "user_review:annualized_unit_churn",
    field: "target",
    from: "2026 goal <12%",
    to: "2026 goal <12% · FY27 12% · 11% stretch",
    reason: "The October review states FY27 12% (11% stretch) beside the 2026 goal; middle dots keep each figure its own marker.",
  },
  {
    entity: "KpiDefinition",
    key: "user_review:trevpar_growth_reported",
    field: "target",
    from: "2026 goal +3.3% reported",
    to: "2026 goal +3.3% reported · FY27 +1% · +3% stretch",
    reason: "The October review states FY27 +1% (3% stretch) beside the 2026 goal.",
  },
  {
    entity: "KpiDefinition",
    key: "user_review:shop_noi_margin_delta_py_ex_ota",
    field: "target",
    from: "2026 goal +0.7 pt ex-OTA",
    to: "2026 goal +0.7 pt ex-OTA · FY27 +0.25 pt · +1 pt stretch",
    reason: "The October review states FY27 +0.25 pt (1 pt stretch), ex-OTA, beside the 2026 goal.",
  },
  // Mapping targets in base units ($33M is 33000000, 12% is 12).
  { entity: "KpiMeasureMapping", key: "FY27:M&A", field: "targetBudget", from: 26000000, to: 33000000, reason: "FY27 M&A budget is ~$33M acquired EBITDA (was the superseded $26M)." },
  { entity: "KpiMeasureMapping", key: "FY27:RETENTION", field: "targetBudget", from: 11, to: 12, reason: "FY27 owner unit churn budget 12%." },
  { entity: "KpiMeasureMapping", key: "FY27:RETENTION", field: "targetStretch", from: 9, to: 11, reason: "FY27 owner unit churn stretch 11%." },
  { entity: "KpiMeasureMapping", key: "FY27:TREVPAR", field: "targetStretch", from: 5, to: 3, reason: "FY27 TRevPAR stretch +3% (budget +1% unchanged)." },
  // GROW is a count (unit adds), so its targets are counts: the deck states
  // 22% as ~5,000 units; 30% on the same base is 5,000 × 30 / 22 ≈ 6,818,
  // rounded as the deck rounds to ~6,800.
  { entity: "KpiMeasureMapping", key: "FY27:GROW", field: "targetBudget", from: 23, to: 5000, reason: "GROW is counted in units: 22% gross adds is ~5,000 units (v3 deck)." },
  { entity: "KpiMeasureMapping", key: "FY27:GROW", field: "targetStretch", from: 28, to: 6800, reason: "30% stretch on the base where 22% is ~5,000 units: 5,000 × 30 / 22 ≈ 6,818, rounded to ~6,800." },
  {
    entity: "PlanVersion",
    key: "FY27",
    field: "goal",
    from: "$300M EBITDA by 3/31/29 · FY27 budget $180M, BHAG $200M",
    to: "$300M EBITDA BHAG by 3/31/29 · FY27 budget ~$175–180M, stretch $200M+",
    reason: "The $300M by 3/31/29 is the BHAG and $200M+ is the FY27 stretch, as the October Results page states; the stored line called $200M the BHAG.",
  },
];

export type CurrentValue = { entity: TargetEntity; key: string; field: TargetCorrection["field"]; id: string; value: string | number | null };

export type TargetPlan = {
  changes: { correction: TargetCorrection; id: string }[];
  drift: { correction: TargetCorrection; state: "missing" | "already-applied" | "unexpected"; found: string | number | null }[];
};

const same = (a: string | number | null, b: string | number | null) => (a === null || b === null ? a === b : typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) : a === b);

/** What the correction would write, and what it refuses to touch. Pure. */
export function planTargetCorrections(current: readonly CurrentValue[], corrections: readonly TargetCorrection[] = FY27_TARGET_CORRECTIONS): TargetPlan {
  const plan: TargetPlan = { changes: [], drift: [] };
  for (const correction of corrections) {
    const row = current.find((c) => c.entity === correction.entity && c.key === correction.key && c.field === correction.field);
    if (!row) plan.drift.push({ correction, state: "missing", found: null });
    else if (same(row.value, correction.to)) plan.drift.push({ correction, state: "already-applied", found: row.value });
    else if (!same(row.value, correction.from)) plan.drift.push({ correction, state: "unexpected", found: row.value });
    else plan.changes.push({ correction, id: row.id });
  }
  return plan;
}

export function describeTargetCorrection(change: TargetPlan["changes"][number]): string {
  const { correction: c } = change;
  const show = (v: string | number | null) => (v === null ? "(empty)" : String(v));
  return [`${c.entity} ${c.key} · ${c.field} (${change.id})`, `  from: ${show(c.from)}`, `    to: ${show(c.to)}`, `  why:  ${c.reason}`].join("\n");
}
