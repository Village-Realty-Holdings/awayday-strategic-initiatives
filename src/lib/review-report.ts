// Presentation shaping for the reviewed monthly report (no database access, so
// client components may import it). Every figure comes from KpiObservation; this
// module only decides which observation belongs in which slot, how it is
// labelled and how it is formatted. Nothing here contains a business value.
//
// Reporting populations are never mixed. A row is selected by its full identity
// (reportingScope + entityScope + timeBasis + comparisonBasis), and each table
// section names the population it belongs to.

import { formatDelta, formatMetricValue, formatValueForKind, metricKind, pairedBasisName, parseNumber, parseTargetMarkers, goalQuantityFor, primaryGoalMarker, goalYearFor, type GoalYear, quantityCompatibility, quantityOfKind, sameQuantity, type MetricKind } from "@/lib/review-format";
import { parseApprovedPillarStatus, periodMonthName } from "@/lib/review-model";
import { KPI_STATUS_META, type KpiStatus } from "@/lib/kpi-status";

// Formatters live in review-format.ts so client components can use them without
// importing the Prisma-backed KPI module. Re-exported here for existing callers.
export { formatDelta, formatMetricValue, formatValueForKind, metricKind, parseNumber, parseTargetNumber, type MetricKind } from "@/lib/review-format";
import {
  comparePeriods,
  isCurrentObservation,
  observationIdentity,
  type KpiObservationRecord,
} from "@/lib/kpi";

export type ReportMetric = {
  id: string;
  metricKey: string;
  name: string;
  unit: string | null;
  displayFormat: string | null;
  target: string | null;
  strategicAreaId: string | null;
  /** StrategicArea.code of the linked area, when the definition is tied to one. */
  areaCode?: string | null;
  /**
   * Direction declared by an approved measure mapping, when this definition has
   * one. Explicit metadata: it is preferred over reading the name.
   */
  higherIsBetter?: boolean | null;
};

export type ReportObservation = KpiObservationRecord & { kpiId: string };

/** Prefix the reviewed-report ingestion uses for its definitions. */
export const REVIEWED_METRIC_PREFIX = "user_review:";

// ---------------------------------------------------------------------------
// Reporting populations
// ---------------------------------------------------------------------------

export type ReportScope = { reportingScope: string; entityScope: string };

export const BASE_BUSINESS_SCOPE: ReportScope = { reportingScope: "BASE_BUSINESS", entityScope: "BASE_BUSINESS" };
/** Finance-reported operating metrics. */
export const REPORTED_SCOPE: ReportScope = { reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED" };

const SCOPE_LABELS: Record<string, string> = {
  "BASE_BUSINESS|BASE_BUSINESS": "Base Business",
  "USER_REVIEWED_REPORTED|REPORTED": "Finance reported",
  "USER_REVIEWED_EX_OTA|EX_OTA": "Ex-OTA",
  AWAYDAY_CONSOLIDATED: "Awayday consolidated",
  BASE_BUSINESS: "Base Business",
  USER_REVIEWED_REPORTED: "Finance reported",
  EX_OTA: "Ex-OTA",
  AWAYDNA_PMS: "AwayDNA PMS",
};

export function scopeKey(scope: ReportScope): string {
  return `${scope.reportingScope}|${scope.entityScope}`;
}

/** A human label for a population; unknown scopes stay visible rather than merging. */
export function scopeLabel(scope: ReportScope): string {
  return SCOPE_LABELS[scopeKey(scope)] ?? SCOPE_LABELS[scope.reportingScope] ?? scope.reportingScope.replace(/_/g, " ").toLowerCase();
}

/** Every distinct population present in a set of rows, in a stable order. */
export function scopesIn(rows: readonly ReportObservation[]): ReportScope[] {
  const seen = new Map<string, ReportScope>();
  for (const row of rows) {
    const scope = { reportingScope: row.reportingScope ?? "", entityScope: row.entityScope ?? "" };
    if (!scope.reportingScope) continue;
    seen.set(scopeKey(scope), scope);
  }
  return [...seen.values()].sort((a, b) => scopeKey(a).localeCompare(scopeKey(b)));
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * Whether `candidate` should replace `current` for the same identity. Mirrors the
 * KPI resolver's preference: authority first, then observation time, refresh
 * time and revision.
 *
 * Ranks are compared directly, never subtracted. A missing `authorityRank` is
 * the *weakest* rank (Infinity), so a populated rank always beats an unranked
 * row; only when both are unranked does recency decide. Subtracting two
 * Infinity values yields NaN and subtracting one yields ±Infinity, either of
 * which a finite-check would skip — that is exactly how a newer, less
 * authoritative row used to win an identity.
 */
export function isStrongerRow(candidate: ReportObservation, current: ReportObservation): boolean {
  const candidateRank = candidate.authorityRank ?? Number.POSITIVE_INFINITY;
  const currentRank = current.authorityRank ?? Number.POSITIVE_INFINITY;
  if (candidateRank !== currentRank) return candidateRank < currentRank;
  const observed = candidate.observedAt.getTime() - current.observedAt.getTime();
  if (observed !== 0) return observed > 0;
  const refreshed = (candidate.refreshedAt?.getTime() ?? 0) - (current.refreshedAt?.getTime() ?? 0);
  if (refreshed !== 0) return refreshed > 0;
  return (candidate.revision ?? 0) > (current.revision ?? 0);
}

/**
 * Today's approved row per identity for one month. Superseded, invalid and
 * unavailable rows are dropped; when two approved rows claim an identity the
 * stronger one wins, exactly as the KPI resolver decides elsewhere.
 */
export function currentPeriodRows(observations: readonly ReportObservation[], period: string): ReportObservation[] {
  const winners = new Map<string, ReportObservation>();
  for (const row of observations) {
    if (row.reportingPeriod !== period) continue;
    if (!isCurrentObservation(row)) continue;
    // The identity index covers period, basis, time, scope and entity but not the
    // metric: two different metrics legitimately share those, so key on both.
    const key = `${row.kpiId}\u0000${observationIdentity(row)}`;
    const existing = winners.get(key);
    if (!existing || isStrongerRow(row, existing)) winners.set(key, row);
  }
  return [...winners.values()];
}

/** The rows of one population, for metrics that describe the population itself (no entity split). */
export function rowsForScope(observations: readonly ReportObservation[], period: string, scope: ReportScope): ReportObservation[] {
  return currentPeriodRows(observations, period).filter(
    (row) => row.reportingScope === scope.reportingScope && (row.entityScope ?? "") === scope.entityScope && (row.entityId ?? null) === null,
  );
}

// ---------------------------------------------------------------------------
// Comparison table (month and YTD, actual and deltas)
// ---------------------------------------------------------------------------

export type ComparisonCell = {
  /** The formatted value, or null when nothing is loaded. */
  display: string | null;
  /** The numeric value, when it parsed. */
  value: number | null;
  /** The comparison value the delta was measured against, for a tooltip. */
  against?: number | null;
  /** Set when a person typed this cell on the review; `loaded` is what it stands in for. */
  typed?: { by: string; tone: "POSITIVE" | "WARNING" | "NEGATIVE" | null; loaded: string | null };
};

const EMPTY_CELL: ComparisonCell = { display: null, value: null };

export type ReportTableRow = {
  id: string;
  metricKey: string;
  label: string;
  kind: MetricKind;
  emphasis?: boolean;
  indent?: boolean;
  monthActual: ComparisonCell;
  monthVsBudget: ComparisonCell;
  monthVsPriorYear: ComparisonCell;
  ytdActual: ComparisonCell;
  ytdVsBudget: ComparisonCell;
  ytdVsPriorYear: ComparisonCell;
  /**
   * The comparison values themselves (not differences), for the KPI table's
   * Budget and PY columns. Read from the loaded BUDGET and PRIOR_YEAR rows.
   */
  monthBudget: ComparisonCell;
  monthPriorYear: ComparisonCell;
  ytdBudget: ComparisonCell;
  ytdPriorYear: ComparisonCell;
  /**
   * Set when the row is shown in another population's table (the P&L's margin
   * lines come from the reported population). Its typed cells stay keyed to the
   * section named here, which is the only table that edits them.
   */
  borrowedFrom?: string;
  target: string | null;
  /** Declared direction of this row's metric, when a mapping states one. */
  higherIsBetter?: boolean | null;
  /**
   * The metric identity a delta's direction is read from — the definition's name
   * plus its metric key. A table label is shortened for display ("Support % of
   * revenue"), so reading direction from the label lost the decisive word and
   * coloured a rise in a cost ratio green.
   */
  directionKey: string;
};

/** See `ReportTableRow.directionKey`: name and key words, never the display label. */
export function directionKeyFor(metric: Pick<ReportMetric, "name" | "metricKey">): string {
  const key = metric.metricKey.replace(/^[a-z_]+[:_]/i, "").replace(/[_:]+/g, " ");
  return `${metric.name} ${key}`.trim();
}

type Basis = "ACTUAL" | "BUDGET" | "PRIOR_YEAR";

function observationFor(rows: readonly ReportObservation[], kpiId: string, timeBasis: "MONTHLY" | "YTD", basis: Basis): ReportObservation | undefined {
  // Rows are already deduplicated per identity; a definition can still carry both
  // MONTHLY and YTD, which are different facts and must never stand in for each other.
  return rows.find((row) => row.kpiId === kpiId && (row.timeBasis ?? "YTD") === timeBasis && (row.comparisonBasis ?? "ACTUAL") === basis);
}

function cell(metric: ReportMetric, row: ReportObservation | undefined): ComparisonCell {
  if (!row) return EMPTY_CELL;
  const value = parseNumber(row.value);
  return { display: formatMetricValue(metric, value ?? row.value), value };
}

function deltaCell(kind: MetricKind, actual: ComparisonCell, against: ComparisonCell): ComparisonCell {
  if (actual.value == null || against.value == null) return EMPTY_CELL;
  const delta = actual.value - against.value;
  return { display: formatDelta(kind, delta), value: delta, against: against.value };
}

/** One table row per definition with any current value in this population. */
export function buildReportRows(metrics: readonly ReportMetric[], rows: readonly ReportObservation[]): ReportTableRow[] {
  const byKpi = new Map<string, ReportObservation[]>();
  for (const row of rows) byKpi.set(row.kpiId, [...(byKpi.get(row.kpiId) ?? []), row]);

  const built: ReportTableRow[] = [];
  for (const metric of metrics) {
    const own = byKpi.get(metric.id);
    if (!own || own.length === 0) continue;
    const kind = metricKind(metric);
    const monthActual = cell(metric, observationFor(own, metric.id, "MONTHLY", "ACTUAL"));
    const ytdActual = cell(metric, observationFor(own, metric.id, "YTD", "ACTUAL"));
    if (monthActual.value == null && ytdActual.value == null) {
      // Non-numeric values (a note, "n/a") are still shown as written, so the
      // section is honest about what the source said.
      if (!monthActual.display && !ytdActual.display) continue;
    }
    const monthBudget = cell(metric, observationFor(own, metric.id, "MONTHLY", "BUDGET"));
    const monthPriorYear = cell(metric, observationFor(own, metric.id, "MONTHLY", "PRIOR_YEAR"));
    const ytdBudget = cell(metric, observationFor(own, metric.id, "YTD", "BUDGET"));
    const ytdPriorYear = cell(metric, observationFor(own, metric.id, "YTD", "PRIOR_YEAR"));
    built.push({
      id: metric.metricKey,
      metricKey: metric.metricKey,
      label: metric.name,
      kind,
      monthActual,
      monthVsBudget: deltaCell(kind, monthActual, monthBudget),
      monthVsPriorYear: deltaCell(kind, monthActual, monthPriorYear),
      ytdActual,
      ytdVsBudget: deltaCell(kind, ytdActual, ytdBudget),
      ytdVsPriorYear: deltaCell(kind, ytdActual, ytdPriorYear),
      monthBudget,
      monthPriorYear,
      ytdBudget,
      ytdPriorYear,
      target: metric.target,
      higherIsBetter: metric.higherIsBetter,
      directionKey: directionKeyFor(metric),
    });
  }
  return built.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Definitions this population has a value for that the table doesn't list,
 * because it is on neither a monthly nor a YTD basis (a trailing figure). They
 * become a row only when someone types one of its cells.
 */
export function unlistedReportRows(metrics: readonly ReportMetric[], rows: readonly ReportObservation[], listed: readonly ReportTableRow[]): ReportTableRow[] {
  const keys = new Set(listed.map((row) => row.metricKey));
  const ids = new Set(rows.map((row) => row.kpiId));
  return metrics
    .filter((metric) => ids.has(metric.id) && !keys.has(metric.metricKey))
    .map((metric) => ({
      id: metric.metricKey,
      metricKey: metric.metricKey,
      label: metric.name,
      kind: metricKind(metric),
      monthActual: EMPTY_CELL,
      monthVsBudget: EMPTY_CELL,
      monthVsPriorYear: EMPTY_CELL,
      ytdActual: EMPTY_CELL,
      ytdVsBudget: EMPTY_CELL,
      ytdVsPriorYear: EMPTY_CELL,
      monthBudget: EMPTY_CELL,
      monthPriorYear: EMPTY_CELL,
      ytdBudget: EMPTY_CELL,
      ytdPriorYear: EMPTY_CELL,
      target: metric.target,
      higherIsBetter: metric.higherIsBetter,
      directionKey: directionKeyFor(metric),
    }));
}

// ---------------------------------------------------------------------------
// Line catalogues — presentation order and canonical labels, never values
// ---------------------------------------------------------------------------

/**
 * How a line states its figures, when the reviewed report words them
 * differently from the shared formatter: "millions" is a $M table ("25.2",
 * "(17.0)"), "dollars-1dp" keeps one decimal ("$94.0"), "dollars-0dp" none
 * ("$7,306"). Presentation only; the values are the loaded ones.
 */
export type LineFormat = "millions" | "dollars-1dp" | "dollars-0dp";

export type LineSpec = {
  id: string;
  label: string;
  aliases: string[];
  emphasis?: boolean;
  format?: LineFormat;
  /** The P&L may show this line from the reported population when Base Business has none. */
  borrow?: boolean;
};

function normalizeLabel(text: string): string {
  return text
    .toLowerCase()
    .replace(/[()]/g, " ")
    .replace(/[^a-z0-9%+/]+/g, " ")
    .trim();
}

function lineScore(rowLabel: string, spec: LineSpec): number {
  const label = normalizeLabel(rowLabel);
  let best = 0;
  for (const alias of spec.aliases) {
    const a = normalizeLabel(alias);
    if (!a) continue;
    if (label === a) best = Math.max(best, 3);
    else if (label.startsWith(a)) best = Math.max(best, 2);
    else if (label.includes(a)) best = Math.max(best, 1);
  }
  return best;
}

/**
 * Orders rows as the reviewed report reads, and gives each its canonical label.
 * Rows the catalogue doesn't know keep their own name and follow alphabetically,
 * so a new metric is never hidden.
 */
export function orderByCatalogue(
  rows: readonly ReportTableRow[],
  catalogue: readonly LineSpec[],
  /** Drop the rows the catalogue doesn't list, for a table that shows only the reviewed lines. */
  options: { onlyListed?: boolean } = {},
): ReportTableRow[] {
  // Best match wins globally, not in row order: an exact "Revenue" must claim the
  // Revenue line even when "Base Business Revenue" sorts first and matches weakly.
  const pairs: { row: ReportTableRow; spec: LineSpec; score: number }[] = [];
  for (const row of rows) {
    for (const spec of catalogue) {
      const score = lineScore(row.label, spec);
      if (score > 0) pairs.push({ row, spec, score });
    }
  }
  pairs.sort(
    (a, b) => b.score - a.score || catalogue.indexOf(a.spec) - catalogue.indexOf(b.spec) || a.row.label.localeCompare(b.row.label),
  );

  const assigned = new Map<string, { row: ReportTableRow; rank: number; spec: LineSpec }>();
  const usedRows = new Set<string>();
  for (const pair of pairs) {
    if (assigned.has(pair.spec.id) || usedRows.has(pair.row.id)) continue;
    assigned.set(pair.spec.id, { row: pair.row, rank: pair.score, spec: pair.spec });
    usedRows.add(pair.row.id);
  }
  const unmatched: ReportTableRow[] = rows.filter((row) => !usedRows.has(row.id));
  const ordered = catalogue
    .filter((spec) => assigned.has(spec.id))
    .map((spec) => {
      const { row } = assigned.get(spec.id)!;
      return formatLine({ ...row, label: spec.label, emphasis: spec.emphasis ?? row.emphasis }, spec.format);
    });
  if (options.onlyListed) return ordered;
  return [...ordered, ...unmatched.sort((a, b) => a.label.localeCompare(b.label))];
}

const VALUE_CELLS = ["monthActual", "ytdActual", "monthBudget", "monthPriorYear", "ytdBudget", "ytdPriorYear"] as const;

function lineValueText(format: LineFormat, n: number): string {
  switch (format) {
    case "millions": {
      const body = (Math.abs(n) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      return n < 0 && body !== "0.0" ? `(${body})` : body;
    }
    case "dollars-1dp":
      return `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
    case "dollars-0dp":
      return `${n < 0 ? "−" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
  }
}

/** A row's loaded values in its line's own format. Typed cells stay as they were typed. */
export function formatLine(row: ReportTableRow, format: LineFormat | undefined): ReportTableRow {
  if (!format) return row;
  const out = { ...row };
  for (const key of VALUE_CELLS) {
    const c = row[key];
    if (c.typed || c.value == null) continue;
    out[key] = { ...c, display: lineValueText(format, c.value) };
  }
  return out;
}

/** A typed cell's text as a number: "13.0%" → 13, "−0.7 pt" → −0.7. */
function cellNumber(c: ComparisonCell): number | null {
  if (c.value != null) return c.value;
  if (!c.display) return null;
  return parseNumber(c.display.replace(/\s*pts?$/i, ""));
}

const COMPARISONS = [
  { value: "monthBudget", delta: "monthVsBudget", actual: "monthActual" },
  { value: "monthPriorYear", delta: "monthVsPriorYear", actual: "monthActual" },
  { value: "ytdBudget", delta: "ytdVsBudget", actual: "ytdActual" },
  { value: "ytdPriorYear", delta: "ytdVsPriorYear", actual: "ytdActual" },
] as const;

/**
 * Budget and PY values for a row whose comparison was typed as a difference
 * only: the value is the actual less the difference ("13.0%" and "−0.7 pt" give
 * 13.7%). Only a difference in the actual's own quantity is used — points for a
 * percentage, an amount for an amount — never a relative "+5.7%". The cell keeps
 * the typist's name, so the hover text still says where it came from.
 */
export function fillComparisonValues(row: ReportTableRow): ReportTableRow {
  const out = { ...row };
  for (const { value, delta, actual } of COMPARISONS) {
    if (row[value].display) continue;
    const d = row[delta];
    const a = row[actual];
    if (!d.typed && !a.typed) continue;
    const text = d.display ?? "";
    const sameQuantity = row.kind === "percent" ? /pts?$/i.test(text.trim()) : !/%$/.test(text.trim());
    const actualN = cellNumber(a);
    const deltaN = cellNumber(d);
    if (!sameQuantity || actualN == null || deltaN == null) continue;
    const n = Number((actualN - deltaN).toFixed(6));
    const by = d.typed?.by ?? a.typed?.by ?? "";
    out[value] = { display: formatValueForKind(row.kind, n), value: n, typed: { by: `${by}; worked out from the typed actual and difference`, tone: null, loaded: null } };
  }
  return out;
}

/** The Base Business P&L lines, in the order Finance reports them. */
export const BASE_BUSINESS_LINES: LineSpec[] = [
  { id: "revenue", label: "Revenue", aliases: ["revenue", "total revenue", "base business revenue"], format: "millions" },
  { id: "cost-of-sales", label: "Cost of sales", aliases: ["cost of sales", "cost of revenue", "cost of goods sold", "cogs"], format: "millions" },
  { id: "shop-opex", label: "Shop opex", aliases: ["shop opex", "shop operating expenses", "shop operating expense"], format: "millions" },
  { id: "shop-noi", label: "Shop NOI", aliases: ["shop noi", "shop net operating income"], emphasis: true, format: "millions" },
  { id: "supportco", label: "SupportCo", aliases: ["supportco", "support co", "support company", "support costs", "support cost"], emphasis: false, format: "millions" },
  { id: "business-development", label: "Business development", aliases: ["business development", "bd expense", "business development expense"], format: "millions" },
  { id: "interest-income", label: "Interest income", aliases: ["interest income"], format: "millions" },
  { id: "adjusted-ebitda", label: "Adj. EBITDA", aliases: ["adjusted ebitda", "adj ebitda"], emphasis: true, format: "millions" },
  { id: "shop-noi-margin", label: "Shop NOI margin (reported basis)", aliases: ["shop noi margin reported basis", "shop noi margin reported", "shop noi margin"], borrow: true },
  { id: "shop-noi-margin-ex-ota", label: "Shop NOI margin (ex-OTA basis)", aliases: ["shop noi margin ex ota basis", "shop noi margin ex ota", "shop noi margin excluding ota"], borrow: true },
  {
    id: "support-cost-pct",
    label: "Support % of revenue",
    aliases: ["support cost as % of revenue", "support cost percentage", "support cost as percentage of revenue", "support costs as % of revenue", "support cost / revenue"],
    borrow: true,
  },
];

/**
 * The reviewed report's KPI table, in its order and words. Only these lines are
 * shown; each still sits under its family header (OPERATING_GROUPS), which the
 * labels below are worded to match.
 */
export const OPERATING_LINES: LineSpec[] = [
  { id: "trevpar-reported", label: "TRevPAR (reported, incl. OTA pass-through)", aliases: ["trevpar reported"], format: "dollars-1dp" },
  { id: "trevpar-ex-ota", label: "TRevPAR ex-OTA (pass-through removed)", aliases: ["trevpar ex ota"], format: "dollars-1dp" },
  { id: "adr", label: "ADR", aliases: ["adr", "adr user reviewed report"], format: "dollars-1dp" },
  { id: "occupancy", label: "Occupancy", aliases: ["paid occupancy"] },
  { id: "gbv", label: "GBV ($M)", aliases: ["gross booking value"], format: "millions" },
  { id: "take-rate", label: "Take rate", aliases: ["take rate"] },
  { id: "average-units", label: "Average units", aliases: ["average units finance", "average units"] },
  { id: "unit-adds", label: "Unit adds (Finance basis, incl. tuck-ins)", aliases: ["unit adds finance including tuck ins"] },
  { id: "organic-unit-adds", label: "Organic unit adds (Finance basis)", aliases: ["organic unit adds finance"] },
  { id: "annualized-churn", label: "Annualized churn", aliases: ["annualized unit churn finance", "annualized unit churn"] },
  { id: "ttm-churn", label: "TTM churn", aliases: ["ttm unit churn ares pack", "ttm unit churn"] },
  { id: "cash-cac", label: "Cash CAC (excl. SMQ, tuck-ins)", aliases: ["cash cac excluding smq and tuck ins"], format: "dollars-0dp" },
];

/**
 * The P&L lines, in order: Base Business's own rows, then any `borrow` line it
 * lacks taken from the reported population (the margin and support ratios are
 * loaded there). A borrowed row says where it came from in `borrowedFrom`.
 */
export function profitAndLossRows(base: readonly ReportTableRow[], reported: readonly { id: string; rows: readonly ReportTableRow[] }[]): ReportTableRow[] {
  const own = orderByCatalogue(base, BASE_BUSINESS_LINES, { onlyListed: true });
  const have = new Set(own.map((row) => row.label));
  const missing = BASE_BUSINESS_LINES.filter((spec) => spec.borrow && !have.has(spec.label));
  const borrowed: ReportTableRow[] = [];
  for (const section of reported) {
    const wanted = missing.filter((spec) => !borrowed.some((row) => row.label === spec.label));
    if (wanted.length === 0) break;
    for (const row of orderByCatalogue(section.rows, wanted, { onlyListed: true })) borrowed.push({ ...row, borrowedFrom: section.id });
  }
  const at = (row: ReportTableRow) => BASE_BUSINESS_LINES.findIndex((spec) => spec.label === row.label);
  return [...own, ...borrowed].sort((a, b) => at(a) - at(b));
}

// ---------------------------------------------------------------------------
// Operating KPI families
// ---------------------------------------------------------------------------

export type MetricGroup = { id: string; label: string; match: RegExp };

/** The reviewed report's operating sections. First match wins; "other" catches the rest. */
export const OPERATING_GROUPS: MetricGroup[] = [
  { id: "trevpar", label: "TRevPAR", match: /trevpar/i },
  { id: "rate", label: "Rate, occupancy and fees", match: /\badr\b|occupancy|other fees|per night/i },
  { id: "booking", label: "Booking value and take rate", match: /gross booking value|\bgbv\b|take rate/i },
  { id: "units", label: "Unit adds and inventory", match: /unit adds?|bookable units|ending units|average units|units acquired/i },
  { id: "churn", label: "Owner retention, churn and CAC", match: /churn|\bcac\b|cost to acquire/i },
  { id: "margin", label: "Margins", match: /margin/i },
  { id: "ma", label: "M&A pipeline", match: /multiple|\bloi\b|tuck-in|deals? closed|acquired ebitda|offers?/i },
  { id: "guest", label: "Guest experience", match: /review|guest satisf/i },
  { id: "other", label: "Other reviewed metrics", match: /.*/ },
];

export function groupReportRows(rows: readonly ReportTableRow[], groups: readonly MetricGroup[] = OPERATING_GROUPS): { id: string; label: string; rows: ReportTableRow[] }[] {
  const buckets = new Map<string, ReportTableRow[]>();
  for (const row of rows) {
    const group = groups.find((g) => g.match.test(row.label)) ?? groups[groups.length - 1];
    buckets.set(group.id, [...(buckets.get(group.id) ?? []), row]);
  }
  return groups
    .filter((g) => buckets.has(g.id))
    .map((g) => ({ id: g.id, label: g.label, rows: buckets.get(g.id)! }));
}

// ---------------------------------------------------------------------------
// Executive summary cards
// ---------------------------------------------------------------------------

export type ExecCardSpec = {
  id: string;
  /** "{month}" stands for the review month's short name ("Oct"). */
  title: string;
  /** Printed when nothing matches, so the gap names the exact identity needed. */
  expected: string;
  timeBasis: "MONTHLY" | "YTD" | "LTM";
  /** The population the card is about, or null when the report labels it without one. */
  scope: ReportScope | null;
  match: (metric: ReportMetric) => boolean;
};

function haystack(metric: ReportMetric): string {
  return `${metric.metricKey} ${metric.name}`.toLowerCase().replace(/user_review[:_]/g, " ").replace(/[_]+/g, " ");
}

function hasAdjustedEbitda(metric: ReportMetric): boolean {
  return /adjusted ebitda/.test(haystack(metric)) && !/lender|pro ?forma|margin/.test(haystack(metric));
}

export const EXEC_CARD_SPECS: ExecCardSpec[] = [
  {
    id: "month-adjusted-ebitda",
    title: "{month} Adj. EBITDA (base business)",
    expected: "Monthly actual · Adjusted EBITDA · Base Business",
    timeBasis: "MONTHLY",
    scope: BASE_BUSINESS_SCOPE,
    match: hasAdjustedEbitda,
  },
  {
    id: "ytd-adjusted-ebitda",
    title: "YTD Adj. EBITDA",
    expected: "YTD actual · Adjusted EBITDA · Base Business",
    timeBasis: "YTD",
    scope: BASE_BUSINESS_SCOPE,
    match: hasAdjustedEbitda,
  },
  {
    id: "ltm-lender-ebitda",
    title: "LTM PF Lender EBITDA",
    expected: "LTM actual · Pro Forma Lender EBITDA",
    timeBasis: "LTM",
    scope: null,
    match: (metric) => /lender|pro ?forma/.test(haystack(metric)) && /ebitda/.test(haystack(metric)),
  },
  {
    id: "month-shop-noi",
    title: "{month} Shop NOI",
    expected: "Monthly actual · Shop NOI · Base Business",
    timeBasis: "MONTHLY",
    scope: BASE_BUSINESS_SCOPE,
    match: (metric) => /shop noi/.test(haystack(metric)) && !/margin|%|percent/.test(haystack(metric)),
  },
];

/**
 * One line of a reviewed executive-summary comparison, as the report printed it
 * ("$1.8M under the $0.6M budget", "+3.6% vs budget") with the colour the
 * reviewer gave that line. Presentation data: it stands in for no observation.
 */
export type ReviewedComparisonLine = {
  text: string;
  /** Stored tone; null reads neutrally, never inferred from the wording. */
  tone: "POSITIVE" | "WARNING" | "NEGATIVE" | "NEUTRAL" | null;
};

/** The reviewed comparison printed under one card, with its provenance. */
export type ReviewedComparison = {
  lines: ReviewedComparisonLine[];
  sourceDocumentName: string | null;
};

export type ExecCard = {
  id: string;
  title: string;
  scopeLabel: string;
  expected: string;
  /** The definition and basis the card read, so a chart can refuse to reuse it. */
  metricId: string | null;
  timeBasis: string | null;
  metricName: string | null;
  /** Declared direction of the card's metric, when a mapping states one. */
  higherIsBetter?: boolean | null;
  value: string | null;
  delta: ComparisonCell;
  deltaLabel: string;
  basisLabel: string;
  /**
   * Whether a budget or prior-year figure was actually found for this card's
   * identity. When none was, `missingIdentities` names exactly what is absent, so
   * a missing comparison is never reported as if the value itself were missing.
   */
  comparisonState: "loaded" | "no-budget-or-prior-year";
  missingIdentities: string[];
  /**
   * The comparison the reviewed report actually printed for this card and
   * month, when one has been recorded. It is shown in preference to a
   * calculated comparison, and it is never derived from an observation: the
   * report may compare with a budget this application does not hold.
   */
  reviewed: ReviewedComparison | null;
};

export function execCardBasisText(card: Pick<ExecCard, "basisLabel" | "metricName">, monthName: string): string {
  const metric = card.metricName ? ` · ${card.metricName}` : "";
  const period = card.basisLabel === "Month" ? "" : card.basisLabel === "LTM" ? `, as at ${monthName}` : ` · ${monthName}`;
  return `${card.basisLabel}${metric}${period}`;
}

/** A stored reviewed comparison line, as the loader reads it. */
export type ReviewedComparisonRow = {
  cardKey: string;
  order: number;
  text: string;
  tone: string | null;
  sourceDocumentName: string | null;
};

const COMPARISON_TONES = new Set(["POSITIVE", "WARNING", "NEGATIVE", "NEUTRAL"]);

function reviewedTone(value: string | null): ReviewedComparisonLine["tone"] {
  return value && COMPARISON_TONES.has(value) ? (value as ReviewedComparisonLine["tone"]) : null;
}

/**
 * Attach the reviewed comparison lines to the cards they belong to. Lines are
 * kept in the reviewer's order, one card at a time; a line for a card that does
 * not exist this month is ignored rather than invented onto another card.
 */
export function applyReviewedComparisons(
  cards: readonly ExecCard[],
  rows: readonly ReviewedComparisonRow[],
): ExecCard[] {
  if (rows.length === 0) return cards.map((card) => ({ ...card, reviewed: card.reviewed ?? null }));
  const byCard = new Map<string, ReviewedComparisonRow[]>();
  for (const row of rows) byCard.set(row.cardKey, [...(byCard.get(row.cardKey) ?? []), row]);
  return cards.map((card) => {
    const found = byCard.get(card.id);
    if (!found || found.length === 0) return { ...card, reviewed: card.reviewed ?? null };
    const ordered = [...found].sort((a, b) => a.order - b.order);
    return {
      ...card,
      reviewed: {
        lines: ordered.filter((line) => line.text.trim().length > 0).map((line) => ({ text: line.text, tone: reviewedTone(line.tone) })),
        sourceDocumentName: ordered.find((line) => line.sourceDocumentName)?.sourceDocumentName ?? null,
      },
    };
  });
}

const BASIS_LABEL: Record<ExecCardSpec["timeBasis"], string> = { MONTHLY: "Month", YTD: "YTD", LTM: "LTM" };

/** How a missing comparison is described. Not "no comparison loaded": the
 * value is loaded, it is the budget/prior-year figure that is absent. */
export const NO_COMPARISON_LABEL = "No budget or prior-year figure for this population";

/** The scorecard's shorter wording for the same condition (the column is narrow). */
export const NO_SCORECARD_COMPARISON_LABEL = "No budget or prior-year figure";


/**
 * How a row's time basis is shown. A row with no declared basis reads as YTD,
 * the application's default basis (see `DEFAULT_TIME_BASIS` in kpi.ts) and the
 * same assumption the reviewed P&L table makes, so one observation cannot be
 * YTD in one table and missing in the next.
 */
export function timeBasisLabel(value: string | null | undefined): string {
  const basis = value ?? "YTD";
  return BASIS_LABEL[basis as ExecCardSpec["timeBasis"]] ?? (basis === "POINT_IN_TIME" ? "Point in time" : basis === "TTM" ? "TTM" : basis);
}

function pickMetric(
  metrics: readonly ReportMetric[],
  rows: readonly ReportObservation[],
  spec: ExecCardSpec,
): { metric: ReportMetric; row: ReportObservation } | null {
  const candidates = metrics
    .filter(spec.match)
    .filter((metric) => rows.some((row) => row.kpiId === metric.id && (row.timeBasis ?? "YTD") === spec.timeBasis && (row.comparisonBasis ?? "ACTUAL") === "ACTUAL"))
    .sort((a, b) => a.name.length - b.name.length || a.metricKey.localeCompare(b.metricKey));
  if (candidates.length === 0) return null;

  const scoped = (metric: ReportMetric, scope: ReportScope | null) =>
    rows.find(
      (row) =>
        row.kpiId === metric.id &&
        (row.timeBasis ?? "YTD") === spec.timeBasis &&
        (row.comparisonBasis ?? "ACTUAL") === "ACTUAL" &&
        (scope === null || (row.reportingScope === scope.reportingScope && (row.entityScope ?? "") === scope.entityScope)) &&
        (row.entityId ?? null) === null,
    );

  for (const metric of candidates) {
    const row = scoped(metric, spec.scope);
    if (row) return { metric, row };
  }
  return null;
}

/**
 * The four headline cards. A card with no matching observation renders its
 * expected identity instead of a number; no figure is inferred or carried over
 * from another population.
 */
export function buildExecCards(metrics: readonly ReportMetric[], rows: readonly ReportObservation[], period: string): ExecCard[] {
  const periodRows = currentPeriodRows(rows, period).filter((row) => (row.entityId ?? null) === null);
  const month = periodMonthName(period).slice(0, 3);
  return EXEC_CARD_SPECS.map((spec) => {
    const title = spec.title.replace("{month}", month);
    const found = pickMetric(metrics, periodRows, spec);
    if (!found) {
      return {
        id: spec.id,
        title,
        scopeLabel: spec.scope ? scopeLabel(spec.scope) : "Not loaded",
        expected: spec.expected,
        metricId: null,
        timeBasis: null,
        metricName: null,
        value: null,
        delta: EMPTY_CELL,
        deltaLabel: NO_COMPARISON_LABEL,
        basisLabel: BASIS_LABEL[spec.timeBasis],
        comparisonState: "no-budget-or-prior-year" as const,
        missingIdentities: [],
        reviewed: null,
      };
    }
    const { metric, row } = found;
    const foundScope = { reportingScope: row.reportingScope ?? "", entityScope: row.entityScope ?? "" };
    const actual = cell(metric, row);
    const kind = metricKind(metric);

    // Budget first, as Finance reads it; prior year only when no budget figure exists.
    for (const basis of ["BUDGET", "PRIOR_YEAR"] as const) {
      const comparison = periodRows.find(
        (candidate) =>
          candidate.kpiId === metric.id &&
          (candidate.timeBasis ?? "YTD") === spec.timeBasis &&
          (candidate.comparisonBasis ?? "ACTUAL") === basis &&
          candidate.reportingScope === row.reportingScope &&
          (candidate.entityScope ?? "") === (row.entityScope ?? ""),
      );
      if (comparison) {
        return {
          id: spec.id,
          title,
          scopeLabel: scopeLabel(foundScope),
          expected: spec.expected,
          metricId: metric.id,
          timeBasis: spec.timeBasis,
          metricName: metric.name,
          higherIsBetter: metric.higherIsBetter,
          value: actual.display,
          delta: deltaCell(kind, actual, cell(metric, comparison)),
          deltaLabel: basis === "BUDGET" ? "vs budget" : "vs prior year",
          basisLabel: BASIS_LABEL[spec.timeBasis],
          comparisonState: "loaded" as const,
          missingIdentities: [],
          reviewed: null,
        };
      }
    }

    // The value is present; only its comparison is absent. Name the exact
    // identities required rather than implying the figure itself failed to load.
    return {
      id: spec.id,
      title,
      scopeLabel: scopeLabel(foundScope),
      expected: spec.expected,
      metricId: metric.id,
      timeBasis: spec.timeBasis,
      metricName: metric.name,
      higherIsBetter: metric.higherIsBetter,
      value: actual.display,
      delta: EMPTY_CELL,
      deltaLabel: NO_COMPARISON_LABEL,
      basisLabel: BASIS_LABEL[spec.timeBasis],
      comparisonState: "no-budget-or-prior-year" as const,
      reviewed: null,
      missingIdentities: (["BUDGET", "PRIOR_YEAR"] as const).map(
        (basis) => `${BASIS_LABEL[spec.timeBasis]} ${basis === "BUDGET" ? "budget" : "prior year"} · ${metric.name} · ${scopeLabel(foundScope)}`,
      ),
    };
  });
}

// ---------------------------------------------------------------------------
// Pillar scorecards
// ---------------------------------------------------------------------------

export type MetricExpectation = { label: string; match: RegExp };

/**
 * The reviewed report's scorecard lines per area code. These are metric
 * identities (labels and matching rules), not values: a line appears with its
 * observation when the definition exists, otherwise it is listed as expected
 * and not loaded.
 */
export const PILLAR_EXPECTATIONS: Record<string, MetricExpectation[]> = {
  "M&A": [
    { label: "Acquired EBITDA closed", match: /acquired ebitda/i },
    { label: "Tuck-in EBITDA", match: /tuck.?in ebitda/i },
    { label: "Deals closed", match: /deals? closed/i },
    { label: "Tuck-in deals", match: /tuck.?in deals?/i },
    { label: "Units acquired", match: /units acquired/i },
    { label: "Total multiple paid", match: /total multiple/i },
    { label: "Synergized multiple paid", match: /synergi[sz]ed multiple/i },
    { label: "Active LOI pipeline", match: /\bloi\b/i },
    { label: "Submitted offers", match: /submitted offers?/i },
    { label: "Median tuck-in cycle time", match: /tuck.?in.*cycle|cycle.*tuck.?in/i },
  ],
  GROW: [
    { label: "BD unit adds", match: /\bbd\b.*unit adds?|unit adds?.*\bbd\b/i },
    { label: "Finance unit adds", match: /finance.*unit adds?|unit adds?.*finance/i },
    { label: "Organic unit adds", match: /organic.*unit adds?|unit adds?.*organic/i },
    { label: "Net unit adds", match: /net.*unit adds?|unit adds?.*net/i },
    { label: "BD saves", match: /\bbd\b saves?|saves?.*\bbd\b/i },
    { label: "Ending units", match: /ending units/i },
    { label: "Cash CAC", match: /cash cac|\bcac\b/i },
  ],
  RETENTION: [
    { label: "Annualized unit churn", match: /annuali[sz]ed.*churn/i },
    { label: "TTM unit churn", match: /\bttm\b.*churn|\bltm\b.*churn/i },
    { label: "Units churned", match: /churned units|units churned/i },
    { label: "Shop-at-fault churn", match: /shop.?at.?fault/i },
    { label: "AwayDNA churn", match: /awaydna.*churn|churn.*awaydna/i },
    { label: "Bookable units", match: /bookable units/i },
  ],
  // Most specific first: a generic line must not consume the row that a
  // narrower line describes.
  TREVPAR: [
    { label: "TRevPAR ex-OTA", match: /trevpar.*ex.?ota|ex.?ota.*trevpar/i },
    { label: "TRevPAR AwayDNA PMS", match: /trevpar.*awaydna|awaydna.*trevpar/i },
    { label: "TRevPAR growth vs prior year", match: /trevpar growth/i },
    { label: "TRevPAR reported", match: /trevpar/i },
    { label: "ADR", match: /\badr\b/i },
    { label: "Paid occupancy", match: /occupancy/i },
    { label: "Other fees per night", match: /other fees/i },
  ],
  MARGIN: [
    { label: "Shop NOI margin (ex-OTA)", match: /shop noi margin.*ex.?ota/i },
    { label: "Shop NOI margin (reported)", match: /shop noi margin/i },
    { label: "Adjusted EBITDA margin", match: /adjusted ebitda margin/i },
    { label: "Support cost %", match: /support cost/i },
    { label: "Cost-of-sales labor %", match: /cost of sales.*labo|labo.*cost of sales/i },
    { label: "Cleaning margin", match: /cleaning margin/i },
    { label: "Maintenance margin", match: /maintenance margin/i },
    { label: "OTA margin", match: /\bota\b.*margin|margin.*\bota\b/i },
  ],
  GUEST: [
    { label: "Average review score", match: /review score/i },
    { label: "Reviews received", match: /reviews received/i },
    { label: "TTM review score", match: /\bttm\b.*review|\bltm\b.*review/i },
    { label: "Brands below review-score threshold", match: /below.*threshold|threshold.*below/i },
    { label: "Guest satisfaction score", match: /guest satisf/i },
  ],
  TALENT: [{ label: "Properties per FTE", match: /properties per fte/i }],
  TECH: [{ label: "Properties per FTE in use-case functions", match: /properties per fte|tool adoption/i }],
  MARKETING: [{ label: "Direct GBV growth (YoY)", match: /direct.*gbv.*growth|gbv.*growth/i }],
  FINANCE: [{ label: "Accounting close cycle time", match: /accounting close|close cycle/i }],
};

/**
 * Why a row does or does not carry a status. These are distinct conditions and
 * are named separately: an observation with no target is not missing data, and a
 * goal written in another quantity is not the same gap as no observation at all.
 */
export type ScorecardStatusReason =
  /** The reviewer's approved ReviewPillarStatus for this pillar and period. */
  | "approved"
  /** Derived from the definition's own 2026 goal, in the measure's own quantity. */
  | "calculated"
  /** A. No observation exists for this month and population. */
  | "no-observation"
  /** B. An observation exists but the definition has no target configured. */
  | "no-target"
  /** D/F. The goal is written in a different quantity, so no verdict is possible. */
  | "goal-not-comparable"
  /** F. Only a month's figure exists, so no period goal can be judged. */
  | "no-period-figure"
  /** E. The reviewed report expects this line, but no definition is linked to it. */
  | "no-definition";

export type ScorecardRow = {
  id: string;
  label: string;
  kind: MetricKind;
  /** True when this is a documented expectation with no definition or value yet. */
  expectedOnly: boolean;
  value: string | null;
  /** The time basis `value` was read on, so a fallback row is never mislabelled. */
  basisLabel: string;
  /** The population `value` came from; shown when one card holds more than one. */
  scopeLabel: string;
  delta: ComparisonCell;
  deltaLabel: string;
  target: string | null;
  status: "ahead" | "on_track" | "behind" | "no_data";
  statusReason: ScorecardStatusReason;
  /**
   * The reviewer's approved wording, when this row is the pillar's primary
   * measure and a status was approved. The scorecard renders it exactly, so a
   * combined reading ("Ahead · CAC off track") cannot collapse into its first
   * word and contradict the headline card.
   */
  approvedLabel?: string | null;
  metricName: string | null;
  /**
   * The row's figures by period, for the report layout's metric table. Every
   * cell comes from the same population as `value`, so a table row never mixes
   * the reported figure with the ex-OTA budget. Absent on expected-only rows.
   */
  columns?: ScorecardColumns;
};

/** One metric's month, year-to-date and trailing figures, with the goals its target text states. */
export type ScorecardColumns = {
  /** The month's figure: the MONTHLY row, or the POINT_IN_TIME row for a stock measure. */
  month: ComparisonCell;
  monthBudget: ComparisonCell;
  monthPriorYear: ComparisonCell;
  ytd: ComparisonCell;
  ytdBudget: ComparisonCell;
  ytdPriorYear: ComparisonCell;
  /** Trailing-twelve-month figure (LTM time basis). */
  ltm: ComparisonCell;
} & TargetColumns;

export type TargetColumns = {
  /** Target text segments labelled 2026, without the "2026 goal" lead the column header already says. */
  goal2026: string | null;
  /** Target text segments labelled FY27 (and the stretch that follows them), without the "FY27" lead. */
  fy27: string | null;
  /** Target text that names neither year, kept as written rather than assigned to one. */
  otherTarget: string | null;
};

/**
 * Splits a definition's free-text target into the report layout's goal columns.
 * Only what the text itself labels is assigned: a segment naming 2026 is the
 * 2026 goal, a segment naming FY27 (and an unlabelled segment straight after it,
 * such as "$47M stretch") is FY27, and anything else stays as written in
 * `otherTarget` instead of being guessed into a year.
 */
export function splitTargetColumns(target: string | null | undefined): TargetColumns {
  const goal: string[] = [];
  const fy27: string[] = [];
  const other: string[] = [];
  let afterFy27 = false;
  for (const raw of (target ?? "").split(/\s+·\s+|;\s+/)) {
    const segment = raw.trim();
    if (!segment) continue;
    if (/\bfy\s*-?27\b/i.test(segment)) {
      fy27.push(segment.replace(/^fy\s*-?27\b[\s:]*/i, ""));
      afterFy27 = true;
    } else if (/\b2026\b/.test(segment)) {
      goal.push(segment.replace(/^2026\s+goal\b[\s:]*/i, ""));
      afterFy27 = false;
    } else if (afterFy27) {
      fy27.push(segment);
    } else {
      other.push(segment);
    }
  }
  const join = (parts: string[]) => (parts.length > 0 ? parts.join(" · ") : null);
  return { goal2026: join(goal), fy27: join(fy27), otherTarget: join(other) };
}

/** One stated figure in target text: "$23M", "<12%", "+0.7 pt", "4.65". */
const TARGET_FIGURE = /[<>≤≥+−-]?\$?\d[\d,]*(?:\.\d+)?(?:%|[MKB]\b|\s?pts?\b)?/g;

function targetFigures(text: string): string[] {
  // Year names ("FY27", "2026") are labels, not figures.
  const cleaned = text.replace(/\bfy\s*-?\d+\b/gi, " ").replace(/\b20\d\d\b/g, " ");
  return cleaned.match(TARGET_FIGURE) ?? [];
}

/** The 2026 goal column of the pillars table: the goal's figure alone ("+0.7 pt ex-OTA" → "+0.7 pt"). */
export function goalCellText(goal2026: string | null | undefined): string | null {
  return goal2026 ? (targetFigures(goal2026)[0] ?? null) : null;
}

/**
 * The FY27 column of the pillars table: budget / stretch ("12% · 11% stretch" →
 * "12% / 11%"). A parenthetical that isn't the stretch ("(1/3 tuck-ins)") is a
 * note on the figure, not a second figure, and is left out.
 */
export function fy27CellText(fy27: string | null | undefined): string | null {
  if (!fy27) return null;
  const text = fy27.replace(/\(([^)]*)\)/g, (_, inner: string) => (/stretch/i.test(inner) ? ` ${inner} ` : " "));
  const figures = targetFigures(text).slice(0, 2);
  return figures.length > 0 ? figures.join(" / ") : null;
}

/**
 * The first status the vocabulary knows inside a piece of approved wording:
 * "October under budget and PY" → under_budget, "behind on reported basis" →
 * behind. Null when the wording names none.
 */
export function statusInWording(text: string | null | undefined): KpiStatus | null {
  const lower = (text ?? "").toLowerCase();
  let best: { status: KpiStatus; at: number } | null = null;
  for (const [status, meta] of Object.entries(KPI_STATUS_META) as [KpiStatus, (typeof KPI_STATUS_META)[KpiStatus]][]) {
    if (status === "no_data") continue;
    const match = new RegExp(`\\b${meta.label.toLowerCase()}\\b`).exec(lower);
    if (match && (!best || match.index < best.at)) best = { status, at: match.index };
  }
  return best?.status ?? null;
}

/**
 * An approved pillar wording split into the pillar's own status word and the
 * one its second line states: "On goal ex-OTA · behind reported" gives on_goal
 * for the primary measure and behind for the other basis.
 */
export function approvedStatusWords(wording: string | null | undefined): { primary: KpiStatus | null; secondary: KpiStatus | null } {
  const [first, ...rest] = (wording ?? "").split(/\s+·\s+/);
  return { primary: statusInWording(first), secondary: rest.length > 0 ? statusInWording(rest.join(" · ")) : null };
}

/** The pillars table's measure names, as the reviewed report words them. */
export const PILLAR_MEASURE_LINES: LineSpec[] = [
  { id: "acquired-ebitda", label: "Acquired EBITDA", aliases: ["acquired ebitda"] },
  { id: "bd-unit-adds", label: "BD unit adds (BD Master)", aliases: ["bd unit adds"] },
  { id: "annualized-churn", label: "Unit churn, annualized", aliases: ["annualized unit churn"] },
  { id: "trevpar-growth-reported", label: "TRevPAR growth vs PY, reported", aliases: ["trevpar growth vs py reported"] },
  { id: "trevpar-growth-ex-ota", label: "TRevPAR growth vs PY, ex-OTA", aliases: ["trevpar growth vs py ex ota"] },
  { id: "margin-ex-ota", label: "Shop NOI margin vs PY, ex-OTA", aliases: ["shop noi margin vs py ex ota"] },
  { id: "margin-reported", label: "Shop NOI margin vs PY, reported", aliases: ["shop noi margin vs py reported"] },
  { id: "review-score", label: "Review score (DOMO)", aliases: ["average guest review score"] },
];

/** A measure's name in the pillars table; a name the catalogue doesn't know is shown as it is. */
export function pillarMeasureLabel(name: string): string {
  let best: { label: string; score: number } | null = null;
  for (const spec of PILLAR_MEASURE_LINES) {
    const score = lineScore(name, spec);
    if (score > 0 && (!best || score > best.score)) best = { label: spec.label, score };
  }
  return best?.label ?? name;
}

/** A pillar's short name in the pillars table: "TRevPAR Expansion" → "TRevPAR". */
export function pillarShortName(name: string): string {
  return name.replace(/\s+expansion$/i, "");
}

type ColumnTimeBasis = "MONTHLY" | "POINT_IN_TIME" | "YTD" | "LTM";

/** The row for one time and comparison basis inside a population that is already fixed. */
function columnRow(rows: readonly ReportObservation[], timeBasis: ColumnTimeBasis, basis: Basis): ReportObservation | undefined {
  return rows.find((row) => (row.timeBasis ?? "YTD") === timeBasis && (row.comparisonBasis ?? "ACTUAL") === basis);
}

function scorecardColumns(metric: ReportMetric, rows: readonly ReportObservation[]): ScorecardColumns {
  const monthBasis: ColumnTimeBasis = columnRow(rows, "MONTHLY", "ACTUAL") ? "MONTHLY" : "POINT_IN_TIME";
  const at = (timeBasis: ColumnTimeBasis, basis: Basis) => cell(metric, columnRow(rows, timeBasis, basis));
  return {
    month: at(monthBasis, "ACTUAL"),
    monthBudget: at(monthBasis, "BUDGET"),
    monthPriorYear: at(monthBasis, "PRIOR_YEAR"),
    ytd: at("YTD", "ACTUAL"),
    ytdBudget: at("YTD", "BUDGET"),
    ytdPriorYear: at("YTD", "PRIOR_YEAR"),
    ltm: at("LTM", "ACTUAL"),
    ...splitTargetColumns(metric.target),
  };
}

export type PillarScorecard = {
  rows: ScorecardRow[];
  /** Expectations with no definition or observation, listed rather than hidden. */
  expectedMissing: number;
  /** Definitions linked to the area that have a value this month. */
  loaded: number;
  /** Linked definitions that exist but recorded no value this month. */
  missingValue: number;
  scopeLabels: string[];
  totalMetrics: number;
};

const STATUS_LABEL: Record<ScorecardRow["status"], string> = { ahead: "Ahead", on_track: "On track", behind: "Behind", no_data: "No status" };

export function scorecardStatusLabel(status: ScorecardRow["status"]): string {
  return STATUS_LABEL[status];
}

/**
 * The words shown for a row that carries no coloured status. Each condition says
 * what is actually absent, so "no observation" is never used to describe a
 * metric whose value is present.
 */
const STATUS_REASON_LABEL: Record<ScorecardStatusReason, string> = {
  approved: "Approved pillar status",
  calculated: "Against the year's goal",
  "no-observation": "No observation this month",
  "no-target": "No target configured",
  "goal-not-comparable": "Goal not comparable with this measure",
  "no-period-figure": "Month figure only — no period goal to judge",
  "no-definition": "No definition linked",
};

export function scorecardStatusReasonLabel(reason: ScorecardStatusReason): string {
  return STATUS_REASON_LABEL[reason];
}

/** The row status an approved ReviewPillarStatus resolves to. */
const APPROVED_ROW_STATUS: Record<string, ScorecardRow["status"]> = { AHEAD: "ahead", ON_TRACK: "on_track", BEHIND: "behind" };

export type TargetJudgement = { status: ScorecardRow["status"]; reason: ScorecardStatusReason };

/**
 * Judge a value against the reference the reviewed report judges it by: the
 * definition's own goal, in the measure's own quantity, on the basis the goal is
 * stated. The October report sets the 2026 goal beside the FY27 budget and
 * stretch and judges against the 2026 goal, so a figure the target text labels
 * FY27 is never used, and a goal written in another quantity (a growth
 * percentage beside a unit count) is not used either.
 *
 * A month's figure is never rated against a period goal. The defect this
 * replaces judged October's month (−0.9% TRevPAR) against the annual +3.3% goal
 * and printed "Behind" beside the approved "On track reported". The caller
 * passes the basis of the value it selected, and a MONTHLY value returns no
 * status.
 *
 * There is no fallback. An earlier version fell back to the first number in the
 * target text when no goal matched the measure's quantity, which rated 3,340
 * units against a 23% growth goal and called it "ahead". A row with no
 * comparable goal is `no_data`, never a confident verdict.
 *
 * Amber within 10% of the target on either side, matching the app's other
 * target comparisons.
 */
export function judgeAgainstTarget(
  value: string | null | undefined,
  target: string | null | undefined,
  kind?: MetricKind,
  basis?: string | null,
  year: GoalYear = "2026",
): TargetJudgement {
  const actual = parseNumber(value ?? null);
  if (actual === null) return { status: "no_data", reason: "no-observation" };
  if (!target || target.trim() === "") return { status: "no_data", reason: "no-target" };
  const markers = parseTargetMarkers(target);
  if (markers.length === 0) return { status: "no_data", reason: "no-target" };
  // A month is not a year: never rate a MONTHLY value against a period goal.
  if ((basis ?? "YTD").toUpperCase() === "MONTHLY") return { status: "no_data", reason: "no-period-figure" };
  const goal = primaryGoalMarker(markers, kind, year);
  if (goal === null) return { status: "no_data", reason: "goal-not-comparable" };
  // Explicit quantity compatibility: a percentage goal is never applied to a
  // count, a currency goal never to a percentage, and an unstated quantity is
  // never compared at all.
  const measuredIn = kind ? quantityOfKind(kind) : "unknown";
  if (quantityCompatibility(measuredIn, goalQuantityFor(goal.unit, measuredIn)) !== "compatible") {
    return { status: "no_data", reason: "goal-not-comparable" };
  }
  if (!sameQuantity(actual, goal.value)) return { status: "no_data", reason: "goal-not-comparable" };
  // Meeting the goal is the line that decides the colour. A figure that misses it
  // is behind however small the shortfall — the reviewed October report calls 12.4%
  // churn against a "<12%" goal Behind, and a tolerance band that turned a miss
  // into "on track" contradicted the approved pillar status. Meeting the goal but
  // landing within a tenth of it reads as on track; further beyond reads as ahead.
  const meetsGoal = goal.lowerIsBetter ? actual <= goal.value : actual >= goal.value;
  if (!meetsGoal) return { status: "behind", reason: "calculated" };
  if (Math.abs(actual - goal.value) <= Math.abs(goal.value) * 0.1) return { status: "on_track", reason: "calculated" };
  return { status: "ahead", reason: "calculated" };
}

/**
 * The verdict alone, for callers that do not need the reason. `judgeAgainstTarget`
 * is the same rule and also says why a row carries no status.
 */
export function statusAgainstTarget(
  value: string | null | undefined,
  target: string | null | undefined,
  kind?: MetricKind,
  basis?: string | null,
): ScorecardRow["status"] {
  return judgeAgainstTarget(value, target, kind, basis).status;
}

/**
 * The basis a period goal is judged on. The 2026 goals are period goals, so the
 * year-to-date observation is the one that answers them; a stock measure is
 * judged on its point-in-time figure. A definition that publishes only a month's
 * number still shows that number, but is never rated against a period goal.
 */
function periodGoalRow(rows: readonly ReportObservation[]): ReportObservation | null {
  for (const basis of ["YTD", "POINT_IN_TIME"] as const) {
    const row = rows.find((candidate) => (candidate.timeBasis ?? "YTD") === basis);
    if (row) return row;
  }
  return rows.find((candidate) => (candidate.timeBasis ?? "YTD") === "MONTHLY") ?? rows[0] ?? null;
}

export type PillarScorecardOptions = {
  /**
   * The area's primary measure, by definition name. An approved
   * ReviewPillarStatus for the pillar is applied to this line, so the headline,
   * the scorecard and the gauge cannot contradict one another.
   */
  primaryName?: string | null;
  /** The reviewer's approved status wording for the period, if entered. */
  approvedStatus?: string | null;
};

/**
 * The detailed scorecard for one area: every KPI definition linked to it, plus
 * the report's expected lines that have no definition yet. Values are read for
 * the review month on the basis their goal is stated; comparisons use the same
 * population as the value itself.
 */
export function buildPillarScorecard(
  area: { id: string | null; code: string; name: string },
  metrics: readonly ReportMetric[],
  observations: readonly ReportObservation[],
  period: string,
  options: PillarScorecardOptions = {},
): PillarScorecard {
  const periodRows = currentPeriodRows(observations, period).filter((row) => (row.entityId ?? null) === null);
  const expectations = PILLAR_EXPECTATIONS[area.code.toUpperCase()] ?? PILLAR_EXPECTATIONS[area.code] ?? [];

  // A metric belongs to this scorecard when the definition is linked to the area.
  // A reviewed-report metric that is linked to no area at all is attributed by the
  // expectation it matches, so the scorecard still appears before anyone curates
  // the links. A metric linked to another area is never re-attributed.
  const linked = metrics.filter((metric) => (area.id ? metric.strategicAreaId === area.id : false));
  const linkedIds = new Set(linked.map((metric) => metric.id));
  const byExpectation = metrics.filter(
    (metric) => !linkedIds.has(metric.id) && metric.strategicAreaId == null && expectations.some((expectation) => expectation.match.test(metric.name)),
  );
  const candidates = [...linked, ...byExpectation];
  const scopes = new Set<string>();

  const built = candidates
    .map((metric): ScorecardRow | null => {
      // Sorted by population, then basis, so a definition that publishes under two
      // scopes resolves the same way on every render instead of following row order.
      const own = periodRows
        .filter((row) => row.kpiId === metric.id)
        .sort(
          (a, b) =>
            scopeKey({ reportingScope: a.reportingScope ?? "", entityScope: a.entityScope ?? "" }).localeCompare(
              scopeKey({ reportingScope: b.reportingScope ?? "", entityScope: b.entityScope ?? "" }),
            ) || (a.timeBasis ?? "").localeCompare(b.timeBasis ?? ""),
        );
      const scope = { reportingScope: own[0]?.reportingScope ?? "", entityScope: own[0]?.entityScope ?? "" };
      for (const row of own) scopes.add(scopeLabel({ reportingScope: row.reportingScope ?? "", entityScope: row.entityScope ?? "" }));
      const kind = metricKind(metric);
      // A definition that publishes under two populations is read from the one its
      // own name states: "…Growth vs PY (Reported)" from the reported population,
      // "…(Ex-OTA)" from the ex-OTA one. Sorting alone picked whichever scope name
      // sorted first, which could rate the reported figure against the ex-OTA
      // budget — the exact blend the brief forbids.
      const statedBasis = pairedBasisName(metric.name)?.label ?? null;
      const normalised = (text: string) => text.toLowerCase().replace(/[^a-z]/g, "");
      const ownPopulation = statedBasis
        ? own.filter((row) => normalised(scopeLabel({ reportingScope: row.reportingScope ?? "", entityScope: row.entityScope ?? "" })).includes(normalised(statedBasis)))
        : own;
      const rowsInPopulation = ownPopulation.length > 0 ? ownPopulation : own;
      // The value shown is the one the definition's goal is stated on. Reading the
      // month first is what rated October's month against an annual goal.
      const actualRows = rowsInPopulation.filter((row) => (row.comparisonBasis ?? "ACTUAL") === "ACTUAL");
      const actualRow = periodGoalRow(actualRows);
      const actual = cell(metric, actualRow ?? undefined);
      const budget = actualRow
        ? own.find((row) => row.reportingScope === actualRow.reportingScope && (row.entityScope ?? "") === (actualRow.entityScope ?? "") && (row.timeBasis ?? "YTD") === (actualRow.timeBasis ?? "YTD") && row.comparisonBasis === "BUDGET")
        : undefined;
      const prior = actualRow
        ? own.find((row) => row.reportingScope === actualRow.reportingScope && (row.entityScope ?? "") === (actualRow.entityScope ?? "") && (row.timeBasis ?? "YTD") === (actualRow.timeBasis ?? "YTD") && row.comparisonBasis === "PRIOR_YEAR")
        : undefined;
      const delta = budget ? { cell: deltaCell(kind, actual, cell(metric, budget)), label: "vs budget" } : prior ? { cell: deltaCell(kind, actual, cell(metric, prior)), label: "vs prior year" } : null;
      const rowScope = actualRow
        ? scopeLabel({ reportingScope: actualRow.reportingScope ?? "", entityScope: actualRow.entityScope ?? "" })
        : scopeLabel(scope);
      const judgement: TargetJudgement = actualRow
        ? judgeAgainstTarget(actualRow.value, metric.target ?? null, kind, actualRow.timeBasis, goalYearFor(period))
        : { status: "no_data", reason: "no-observation" };
      // An approved ReviewPillarStatus outranks a derived one: the reviewer's
      // judgement is the pillar's status, and the scorecard line for the primary
      // measure must say the same thing as the headline and the gauge.
      // The table's cells all come from the value's population; with no value,
      // from the population the definition's name states (or its first one).
      const columnScope = actualRow ?? rowsInPopulation[0];
      const columnRows = columnScope
        ? own.filter((row) => row.reportingScope === columnScope.reportingScope && (row.entityScope ?? "") === (columnScope.entityScope ?? ""))
        : [];
      const isPrimary = options.primaryName != null && metric.name.trim().toLowerCase() === options.primaryName.trim().toLowerCase();
      const approved = isPrimary && options.approvedStatus ? parseApprovedPillarStatus(options.approvedStatus) : null;
      const approvedRowStatus = approved ? APPROVED_ROW_STATUS[approved.status] : undefined;
      return {
        id: metric.metricKey,
        label: metric.name,
        kind,
        expectedOnly: false,
        value: actual.display,
        basisLabel: actualRow ? timeBasisLabel(actualRow.timeBasis) : "",
        scopeLabel: rowScope,
        delta: delta?.cell ?? EMPTY_CELL,
        deltaLabel: delta?.label ?? (actualRow ? NO_SCORECARD_COMPARISON_LABEL : ""),
        target: metric.target,
        status: approvedRowStatus ?? judgement.status,
        statusReason: approvedRowStatus ? "approved" : judgement.reason,
        ...(approvedRowStatus && approved ? { approvedLabel: approved.wording } : {}),
        metricName: metric.name,
        columns: scorecardColumns(metric, columnRows),
      } satisfies ScorecardRow;
    });
  const rows: ScorecardRow[] = built.filter((row): row is ScorecardRow => row !== null);

  // Each expected line claims at most one loaded row, most specific first, so a
  // narrow line (TRevPAR ex-OTA) is not reported as missing because a broad one
  // (TRevPAR) matched the same metric.
  const covered = new Set<number>();
  const claimed = new Set<string>();
  for (const [index, expectation] of expectations.entries()) {
    const row = rows.find((candidate) => !claimed.has(candidate.id) && expectation.match.test(candidate.label));
    if (row) {
      claimed.add(row.id);
      covered.add(index);
    }
  }
  const missing: ScorecardRow[] = expectations
    .map((expectation, index) => ({ expectation, index }))
    .filter(({ index }) => !covered.has(index))
    .map(({ expectation }) => ({
      id: `expected:${area.code}:${expectation.label}`,
      label: expectation.label,
      kind: "number" as MetricKind,
      expectedOnly: true,
      value: null,
      basisLabel: "",
      scopeLabel: "",
      delta: EMPTY_CELL,
      deltaLabel: "No definition linked",
      target: null,
      status: "no_data" as const,
      statusReason: "no-definition" as const,
      metricName: null,
    }));

  // A row is "loaded" when it has a value. A definition that exists but recorded
  // nothing this month is listed separately rather than counted as missing data.
  const withValue = rows.filter((row) => row.value !== null).length;
  return {
    rows: [...rows, ...missing],
    expectedMissing: missing.length,
    loaded: withValue,
    scopeLabels: [...scopes].sort(),
    totalMetrics: candidates.length,
    missingValue: rows.length - withValue,
  };
}

// ---------------------------------------------------------------------------
// Historical series
// ---------------------------------------------------------------------------

export type TrendSeriesSpec = {
  key: string;
  label: string;
  match: (metric: ReportMetric) => boolean;
  /**
   * The time basis the reviewed report states for this series, or null when it
   * states none. A null basis is never guessed: the series resolves only from a
   * definition that is not the headline's, and the basis it declares is shown.
   */
  timeBasis: string | null;
  /**
   * Never read an identity a headline card uses. The reviewed chart's October
   * point is a different number from the October YTD headline, so reusing that
   * identity would plot the wrong fact. A different basis of the same definition
   * is still eligible: it is a published row in its own right.
   */
  excludeHeadline?: boolean;
  /** The reviewed chart draws this series dashed. */
  style?: "solid" | "dashed";
  /** Preferred population; null accepts whichever population publishes the series. */
  scope: ReportScope | null;
  /** What the review needs when this series cannot be drawn. */
  missing: string;
  /** How its values read when no definition is loaded to say so. */
  kind: MetricKind;
};

export type TrendChartSpec = {
  id: string;
  title: string;
  description: string;
  series: TrendSeriesSpec[];
};

/** `edited`: typed in on the review, so it stands in for (or adds to) the loaded figure. */
export type TrendPoint = { period: string; value: number; restated: boolean; edited?: { by: string } };
/** What Edit Mode needs to change a series by hand. */
export type TrendSeriesEdit = { key: string; label: string; loaded: Record<string, number>; manual: Record<string, number> };
export type TrendSeries = {
  key: string;
  label: string;
  metricName: string;
  scopeLabel: string;
  kind: MetricKind;
  /** The reviewed chart draws the Base Business line dashed. */
  style: "solid" | "dashed";
  points: TrendPoint[];
};
export type TrendChart = {
  id: string;
  title: string;
  description: string;
  series: TrendSeries[];
  periods: string[];
  /** The time basis each drawn series actually reads, for the caption. */
  basisLabels: string[];
  /** What is missing, in the review's own terms, for any series it could not draw. */
  notes: string[];
  /** The months and series that can be typed in on this review, newest month first. */
  edit?: { months: string[]; series: TrendSeriesEdit[] };
};

export const TREND_CHART_SPECS: TrendChartSpec[] = [
  {
    id: "ltm-ebitda",
    title: "LTM Pro Forma Lender EBITDA",
    description:
      "The lender view of trailing EBITDA (solid), against Base Business Adjusted EBITDA (dashed) for the same months. Each series is one time basis and one population: the two are never converted into one another. The reviewed report states LTM only for the lender line.",
    series: [
      // The reviewed chart heading states LTM for the lender line.
      {
        key: "lender",
        label: "LTM Pro Forma Lender EBITDA",
        match: (metric) => /lender|pro ?forma/.test(haystack(metric)) && /ebitda/.test(haystack(metric)),
        timeBasis: "LTM",
        scope: null,
        missing: "LTM actual · LTM Pro Forma Lender EBITDA, one observation per month.",
        kind: "currency",
      },
      // The reviewed chart draws this line dashed and calls it "Base business Adj.
      // EBITDA". It does not state an accounting basis, and its October point
      // ($77.3M) is not the October YTD headline ($79.9M), so the headline's
      // identity is excluded rather than assumed to be the same series.
      {
        key: "base-business",
        label: "Base Business Adjusted EBITDA",
        match: hasAdjustedEbitda,
        timeBasis: null,
        excludeHeadline: true,
        style: "dashed",
        scope: BASE_BUSINESS_SCOPE,
        missing:
          "Base Business Adjusted EBITDA on the rolling basis the review plots. The reviewed report does not state that series' accounting basis, and its October point differs from the October YTD headline, so the YTD identity is deliberately not used. Publish the chart series as its own definition with a declared time basis.",
        kind: "currency",
      },
    ],
  },
  {
    id: "awaydna-trevpar",
    title: "AwayDNA TRevPAR",
    description: "TRevPAR for the AwayDNA PMS population, month by month.",
    series: [
      {
        // "TRevPAR by month, Aug-25 to Oct-26 (AwayDNA, PMS basis)" — monthly.
        key: "awaydna",
        label: "AwayDNA PMS TRevPAR",
        match: (metric) => /trevpar/.test(haystack(metric)) && /awaydna/.test(haystack(metric)),
        timeBasis: "MONTHLY",
        scope: null,
        missing: "Monthly actual · AwayDNA PMS TRevPAR, one observation per month, August 2025 – October 2026.",
        kind: "currency",
      },
    ],
  },
];

/**
 * Where each chart sits on the review page, following the reviewed report: the
 * lender EBITDA history belongs to the financials, next to the bridge so-whats;
 * the AwayDNA TRevPAR history belongs to the TRevPAR pillar. A pattern is matched
 * against the pillar's code and name. A chart with no placement, or whose pillar
 * is not in the plan, stays in the financials so nothing silently disappears.
 */
export const TREND_CHART_PLACEMENT: Record<string, "financials" | RegExp> = {
  "ltm-ebitda": "financials",
  "awaydna-trevpar": /trevpar/i,
};

/** The reviewed report shows brand-level churn inside the Owner Retention pillar. */
export const BRAND_CHURN_AREA = /retention/i;

export function areaMatches(area: { code: string; name: string }, pattern: RegExp): boolean {
  return pattern.test(area.code) || pattern.test(area.name);
}

/** The value-driver code a chart belongs to, or null when it sits in the financials. */
export function chartAreaCode(chartId: string, areas: readonly { code: string; name: string }[]): string | null {
  const placement = TREND_CHART_PLACEMENT[chartId];
  if (!placement || placement === "financials") return null;
  return areas.find((area) => areaMatches(area, placement))?.code ?? null;
}

type TrendResolution = { series: TrendSeries; basisLabel: string } | { series: null; note: string };

/**
 * Resolves one series. A confirmed basis is used as stated. When the reviewed
 * report states no basis (the dashed Base Business line), the series is resolved
 * only from a definition that is not the headline card's: the review's October
 * point and its October YTD headline are different numbers, so reusing the
 * headline identity would plot the wrong fact. No basis is inferred, and an
 * ambiguous set of candidates yields no line plus a note rather than a guess.
 */
function seriesFor(
  spec: TrendSeriesSpec,
  metrics: readonly ReportMetric[],
  observations: readonly ReportObservation[],
  headlineIdentities: ReadonlySet<string> = new Set(),
): TrendResolution {
  const candidates = metrics.filter(spec.match);
  if (candidates.length === 0) return { series: null, note: spec.missing };

  type Candidate = { metric: ReportMetric; scope: ReportScope; basis: string; rows: ReportObservation[] };
  const groups = new Map<string, Candidate>();

  for (const metric of candidates) {
    const eligible = observations.filter(
      (row) =>
        isCurrentObservation(row) &&
        row.kpiId === metric.id &&
        (row.comparisonBasis ?? "ACTUAL") === "ACTUAL" &&
        (row.entityId ?? null) === null &&
        // A series reads one explicit basis only; a row that names none is not a series.
        (row.timeBasis ?? null) !== null &&
        (spec.timeBasis === null || row.timeBasis === spec.timeBasis) &&
        !(spec.excludeHeadline && headlineIdentities.has(`${row.kpiId}\u0000${row.timeBasis ?? ""}`)),
    );

    // One series is one population. Rows from different populations are grouped
    // first and never merged into one line.
    for (const row of eligible) {
      const scope = { reportingScope: row.reportingScope ?? "", entityScope: row.entityScope ?? "" };
      if (spec.scope !== null && (scope.reportingScope !== spec.scope.reportingScope || scope.entityScope !== spec.scope.entityScope)) continue;
      const key = `${scopeKey(scope)}\u0000${metric.id}\u0000${row.timeBasis}`;
      const entry = groups.get(key) ?? { metric, scope, basis: row.timeBasis ?? "", rows: [] };
      entry.rows.push(row);
      groups.set(key, entry);
    }
  }

  if (groups.size === 0) return { series: null, note: spec.missing };
  if (groups.size > 1) {
    // More than one published identity could be this line: report them instead of
    // choosing one that the review did not choose.
    const found = [...groups.values()]
      .map((group) => `${group.metric.name} (${group.basis}${group.rows.length ? `, ${group.rows.length} month${group.rows.length === 1 ? "" : "s"}` : ""})`)
      .sort()
      .join("; ");
    return { series: null, note: `${spec.missing} More than one published identity matches, so none is plotted: ${found}.` };
  }

  const best = [...groups.values()][0];
  const byPeriod = new Map<string, ReportObservation>();
  for (const row of best.rows) {
    const existing = byPeriod.get(row.reportingPeriod);
    if (!existing || isStrongerRow(row, existing)) byPeriod.set(row.reportingPeriod, row);
  }

  const points: TrendPoint[] = [...byPeriod.values()]
    .map((row) => ({ period: row.reportingPeriod, value: parseNumber(row.value), restated: (row.revision ?? 1) > 1 }))
    .filter((point): point is TrendPoint => point.value !== null)
    .sort((a, b) => comparePeriods(a.period, b.period));

  if (points.length === 0) return { series: null, note: spec.missing };

  return {
    series: {
      key: spec.key,
      label: spec.label,
      metricName: best.metric.name,
      scopeLabel: scopeLabel(best.scope),
      kind: metricKind(best.metric),
      style: spec.style ?? "solid",
      points,
    },
    basisLabel: best.basis,
  };
}

/** The next calendar month after a period. */
function nextPeriod(period: string): string {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
}

/**
 * A contiguous month axis from the first to the last observed month. Months with
 * no observation stay on the axis as gaps, so the chart never spaces July next to
 * September or draws a line through a month nobody published. The guard keeps a
 * malformed period from generating an unbounded axis.
 */
function contiguousPeriods(observed: readonly string[]): string[] {
  if (observed.length === 0) return [];
  const first = observed[0];
  const last = observed[observed.length - 1];
  const axis = [first];
  while (axis[axis.length - 1] !== last && axis.length < 600) axis.push(nextPeriod(axis[axis.length - 1]));
  return axis;
}

export function buildTrendChart(
  spec: TrendChartSpec,
  metrics: readonly ReportMetric[],
  observations: readonly ReportObservation[],
  options: {
    headlineIdentities?: ReadonlySet<string>;
    /** Points typed in on the review: series key → month → point. A null value is no point. */
    manual?: Record<string, Record<string, { value: number | null; by: string }>>;
    /** The months that can be typed in; points outside them are not drawn. */
    months?: readonly string[];
  } = {},
): TrendChart {
  const months = options.months ?? [];
  const typed = (key: string) =>
    Object.entries(options.manual?.[key] ?? {}).flatMap(([period, p]): TrendPoint[] =>
      p.value !== null && months.includes(period) ? [{ period, value: p.value, restated: false, edited: { by: p.by } }] : [],
    );
  const loaded = spec.series.map((s) => ({ spec: s, result: seriesFor(s, metrics, observations, options.headlineIdentities) }));
  const resolutions = loaded.map((r): { spec: TrendSeriesSpec; result: TrendResolution } => {
    const points = typed(r.spec.key);
    if (points.length === 0) return r;
    // Only typed points: the line is drawn without claiming a basis or a
    // population the spec doesn't state, and the note says where it comes from.
    const base: TrendSeries = r.result.series ?? {
      key: r.spec.key,
      label: r.spec.label,
      metricName: r.spec.label,
      scopeLabel: r.spec.scope ? scopeLabel(r.spec.scope) : "Entered by hand",
      kind: r.spec.kind,
      style: r.spec.style ?? "solid",
      points: [],
    };
    const replaced = new Set(points.map((p) => p.period));
    const series = { ...base, points: [...base.points.filter((p) => !replaced.has(p.period)), ...points].sort((a, b) => comparePeriods(a.period, b.period)) };
    return { spec: r.spec, result: { series, basisLabel: r.result.series ? r.result.basisLabel : (r.spec.timeBasis ?? "") } };
  });
  const series = resolutions.map((r) => r.result.series).filter((s): s is TrendSeries => s !== null);
  const basisLabels = resolutions
    .map((r) => r.result.series && "basisLabel" in r.result && r.result.basisLabel ? `${r.spec.label}: ${r.result.basisLabel}` : null)
    .filter((label): label is string => label !== null);
  const notes = loaded
    .map((r, i) => (r.result.series !== null ? null : resolutions[i].result.series === null ? r.result.note : `${r.spec.label}: entered by hand. No published series is loaded for it.`))
    .filter((note): note is string => note !== null);
  const periods = contiguousPeriods([...new Set(series.flatMap((s) => s.points.map((p) => p.period)))].sort(comparePeriods));
  const edit =
    months.length > 0
      ? {
          months: [...months],
          series: loaded.map((r) => ({
            key: r.spec.key,
            label: r.spec.label,
            loaded: Object.fromEntries((r.result.series?.points ?? []).map((p) => [p.period, p.value])),
            manual: Object.fromEntries(typed(r.spec.key).map((p) => [p.period, p.value])),
          })),
        }
      : undefined;
  return { id: spec.id, title: spec.title, description: spec.description, series, periods, basisLabels, notes, ...(edit ? { edit } : {}) };
}

// ---------------------------------------------------------------------------
// Brand-level churn
// ---------------------------------------------------------------------------

export type BrandChurnColumn = {
  key: "bookableUnits" | "monthChurned" | "monthAnnualizedPct" | "ltmChurned" | "ltmPct";
  label: string;
  match: RegExp;
  kind: MetricKind;
  count: boolean;
  /** Display order, left to right. */
  order: number;
  /**
   * The time bases this column may read. A row published on another basis is a
   * different fact, so it never fills this column and never overwrites a value
   * that did.
   */
  bases: readonly string[];
};

/** Trailing-period bases. LTM and TTM are the same window under two names. */
const TRAILING_BASES = ["LTM", "TTM"] as const;

/**
 * The reviewed churn table's columns. A brand is any observation carrying an
 * entityId; its rows are matched to a column by metric name, so the list of
 * brands never lives in source. Matching is most-specific-first (LTM lines
 * before the single-month lines) so "LTM churned units" is never read as the
 * month's churn.
 */
export const BRAND_CHURN_COLUMNS: BrandChurnColumn[] = [
  { key: "ltmPct", label: "LTM churn %", match: /\b(ltm|ttm)\b.*churn.*(%|percent|rate)|churn.*(%|percent|rate).*\b(ltm|ttm)\b/i, kind: "percent", count: false, order: 5, bases: TRAILING_BASES },
  { key: "ltmChurned", label: "LTM churned units", match: /\b(ltm|ttm)\b.*churn(ed)? units|churn(ed)? units.*\b(ltm|ttm)\b/i, kind: "count", count: true, order: 4, bases: TRAILING_BASES },
  { key: "monthAnnualizedPct", label: "Annualized churn (month)", match: /annuali[sz]ed.*churn/i, kind: "percent", count: false, order: 3, bases: ["MONTHLY"] },
  { key: "monthChurned", label: "Churned units (month)", match: /churn(ed)? units|units churned/i, kind: "count", count: true, order: 2, bases: ["MONTHLY"] },
  { key: "bookableUnits", label: "Bookable units", match: /bookable units/i, kind: "count", count: true, order: 1, bases: ["POINT_IN_TIME"] },
];

/** A column's basis in words, for the caption under the table. */
export function brandChurnBasisLabel(column: BrandChurnColumn): string {
  return column.bases.some((basis) => basis === "LTM" || basis === "TTM") ? "trailing 12 months" : column.bases[0] === "POINT_IN_TIME" ? "point in time" : "month";
}

export type BrandChurnRow = {
  /** Stable per-row key: the same brand name under two populations is two rows. */
  id: string;
  brand: string;
  scopeLabel: string;
  bookableUnits: number | null;
  monthChurned: number | null;
  monthAnnualizedPct: number | null;
  ltmChurned: number | null;
  ltmPct: number | null;
};

export type BrandChurnTotals = {
  brands: number;
  bookableUnits: number | null;
  monthChurned: number | null;
  ltmChurned: number | null;
  /**
   * The reviewed table's own totals row: monthly churn annualised (month × 12 ÷
   * bookable units) and trailing churn ÷ bookable units. Derived here from the
   * reported counts, labelled as weighted, never a stored observation.
   */
  monthAnnualizedPct: number | null;
  ltmPct: number | null;
};

export type BrandChurn = {
  rows: BrandChurnRow[];
  totals: BrandChurnTotals;
  /** True when brands are reported under more than one population, so no total is added up. */
  totalsMixed: boolean;
  scopeLabels: string[];
  /**
   * Churn observations whose time basis does not match their column (or is
   * missing). They are counted, not guessed into a column.
   */
  ignoredTimeBasis: number;
  columns: { key: BrandChurnColumn["key"]; label: string; kind: MetricKind; count: boolean; basisLabel: string }[];
};

export function buildBrandChurn(metrics: readonly ReportMetric[], observations: readonly ReportObservation[], period: string): BrandChurn {
  const available = BRAND_CHURN_COLUMNS.filter((column) => metrics.some((metric) => column.match.test(metric.name)));

  // One definition per column, chosen deterministically (shortest name, then
  // metric key). Two definitions that both read as "churned units" therefore
  // cannot write the same cell in whatever order the rows happen to arrive.
  const columnForMetric = new Map<string, BrandChurnColumn>();
  const claimed = new Set<BrandChurnColumn["key"]>();
  for (const metric of [...metrics].sort((a, b) => a.name.length - b.name.length || a.metricKey.localeCompare(b.metricKey))) {
    const column = available.find((candidate) => !claimed.has(candidate.key) && candidate.match.test(metric.name));
    if (!column) continue;
    claimed.add(column.key);
    columnForMetric.set(metric.id, column);
  }

  // One row per brand *per population*: a brand that appears under two scopes
  // stays two rows rather than having its columns blended, and a total is never
  // added across populations.
  const brands = new Map<string, { row: BrandChurnRow; scopes: Set<string> }>();
  let ignoredTimeBasis = 0;
  for (const observation of currentPeriodRows(observations, period)) {
    const brand = observation.entityId;
    if (!brand) continue;
    if ((observation.comparisonBasis ?? "ACTUAL") !== "ACTUAL") continue;
    const column = columnForMetric.get(observation.kpiId);
    if (!column) continue;
    // Each column reads one time basis. A MONTHLY row only fills the monthly
    // columns, an LTM/TTM row only the trailing ones, a point-in-time row only
    // bookable units; a value that names no basis is never assumed into one.
    const basis = observation.timeBasis ?? null;
    if (basis === null || !column.bases.includes(basis)) {
      ignoredTimeBasis += 1;
      continue;
    }
    const value = parseNumber(observation.value);
    if (value === null) continue;

    const scope = { reportingScope: observation.reportingScope ?? "", entityScope: observation.entityScope ?? "" };
    const label = scopeLabel(scope);
    const id = `${scopeKey(scope)}\u0000${brand}`;
    const entry = brands.get(id) ?? {
      row: { id, brand, scopeLabel: label, bookableUnits: null, monthChurned: null, monthAnnualizedPct: null, ltmChurned: null, ltmPct: null },
      scopes: new Set<string>(),
    };
    entry.scopes.add(label);
    entry.row[column.key] = value;
    brands.set(id, entry);
  }

  const rows = [...brands.values()].map((entry) => entry.row).sort((a, b) => a.brand.localeCompare(b.brand) || a.scopeLabel.localeCompare(b.scopeLabel));
  const scopeLabels = [...new Set(rows.map((row) => row.scopeLabel))].sort();
  const totalsMixed = scopeLabels.length > 1;
  const sum = (key: "bookableUnits" | "monthChurned" | "ltmChurned"): number | null => {
    if (totalsMixed) return null;
    const values = rows.map((row) => row[key]).filter((value): value is number => value !== null);
    return values.length === 0 ? null : values.reduce((total, value) => total + value, 0);
  };

  // Totals are sums of reported counts only, and only within one population. The
  // percentages below are derived from those counts and the bookable units, the
  // way the reviewed table's own totals row is derived; no published rate is
  // averaged or re-weighted.
  const bookable = sum("bookableUnits");
  const monthly = sum("monthChurned");
  const trailing = sum("ltmChurned");
  const totals: BrandChurnTotals = {
    brands: new Set(rows.map((row) => row.brand)).size,
    bookableUnits: bookable,
    monthChurned: monthly,
    ltmChurned: trailing,
    // The reviewed table totals percentages only after dividing by bookable units;
    // with no denominator, or across populations, no percentage is shown. The
    // result is in percent points, like every other percent-kind value.
    monthAnnualizedPct: bookable ? (monthly === null ? null : ((monthly * 12) / bookable) * 100) : null,
    ltmPct: bookable ? (trailing === null ? null : (trailing / bookable) * 100) : null,
  };

  return {
    rows,
    totals,
    totalsMixed,
    scopeLabels,
    ignoredTimeBasis,
    columns: [...available]
      .sort((a, b) => a.order - b.order)
      .map((column) => ({ key: column.key, label: column.label, kind: column.kind, count: column.count, basisLabel: brandChurnBasisLabel(column) })),
  };
}
