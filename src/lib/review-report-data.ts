import { cache } from "react";
import { PUBLICATION_APPROVED } from "@/lib/kpi";
import { prisma } from "@/lib/prisma";
import { BRIEF_SOURCE_CATEGORY } from "@/lib/review-brief-plan";
import { CHART_POINTS_PREFIX, chartPointsFor } from "@/lib/review-chart-points";
import { applyTypedCells, parseTableCells, tableCellsKey } from "@/lib/review-table-cells";
import {
  applyReviewedComparisons,
  buildBrandChurn,
  buildExecCards,
  buildPillarScorecard,
  buildReportRows,
  buildTrendChart,
  groupReportRows,
  orderByCatalogue,
  REVIEWED_METRIC_PREFIX,
  PILLAR_EXPECTATIONS,
  scopesIn,
  scopeLabel,
  unlistedReportRows,
  fillComparisonValues,
  OPERATING_LINES,
  profitAndLossRows,
  TREND_CHART_SPECS,
  type BrandChurn,
  type ExecCard,
  type PillarScorecard,
  type ReportMetric,
  type ReportObservation,
  type ReportTableRow,
  type TrendChart,
} from "@/lib/review-report";

// Server-side loading for the reviewed monthly report. The shaping rules live in
// review-report.ts so they can be tested without a database; this file only reads.

const OBSERVATION_SELECT = {
  kpiId: true,
  value: true,
  reportingPeriod: true,
  observedAt: true,
  refreshedAt: true,
  quality: true,
  publicationState: true,
  revision: true,
  reportingScope: true,
  comparisonBasis: true,
  timeBasis: true,
  entityScope: true,
  entityId: true,
  authorityRank: true,
} as const;

const CURRENT_WHERE = {
  publicationState: PUBLICATION_APPROVED,
  quality: { notIn: ["INVALID", "UNAVAILABLE"] },
};

/**
 * Only rows a reviewed document published belong in these sections: the reviewed
 * report's ingestion, or a review brief an admin previewed and applied. The same
 * guard PR #23 used, so a hand-entered or differently-sourced value on a reviewed
 * definition cannot enter the Base Business or reported tables.
 */
const REVIEWED_SOURCE = { in: ["USER_REVIEWED_REPORT", BRIEF_SOURCE_CATEGORY] };

/** Chart history is read for this many months, including the review month. */
const HISTORY_MONTHS = 24;

export function monthsBefore(period: string, months: number): string {
  const [year, month] = period.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 - months, 1));
  return date.toISOString().slice(0, 7);
}

/** The months a review's charts can be typed in for: the review month and those before it, newest first. */
export function chartMonths(period: string): string[] {
  return Array.from({ length: HISTORY_MONTHS }, (_, i) => monthsBefore(period, i));
}

export type ReportSection = {
  id: string;
  scopeLabel: string;
  /** Ordered P&L/table rows; empty for a population that only has grouped metrics. */
  rows: ReportTableRow[];
  groups: { id: string; label: string; rows: ReportTableRow[] }[];
  /** Base Business keeps the report's P&L line order; other populations use families. */
  kind: "base-business" | "operating";
  /** Rows Edit Mode can fill that the table doesn't list yet. */
  unlisted?: ReportTableRow[];
};

export type ReviewedReport = {
  period: string;
  execCards: ExecCard[];
  sections: ReportSection[];
  /** Detailed scorecards keyed by StrategicArea.code. */
  scorecards: Record<string, PillarScorecard>;
  charts: TrendChart[];
  brandChurn: BrandChurn;
  counts: {
    /** Reviewed definitions that have a value in this month. */
    metricsWithValues: number;
    /** Reviewed definitions that are not linked to any pillar or enabler. */
    unlinkedMetrics: number;
    /** Distinct populations present in the month's reviewed rows. */
    populations: number;
  };
};

/**
 * Everything the reviewed report adds to the Strategy Review: headline cards,
 * the population-specific tables, pillar scorecards, historical series and the
 * brand churn table. Two bounded queries: the month's definitions with their
 * observations, and the chart families' history.
 */
export const getReviewedReport = cache(async (period: string): Promise<ReviewedReport> => {
  const [defs, history, pillarStatuses, activeMappings, reviewedComparisons, chartPointRows, tableCellRow] = await Promise.all([
    prisma.kpiDefinition.findMany({
      where: { metricKey: { startsWith: REVIEWED_METRIC_PREFIX } },
      orderBy: { name: "asc" },
      select: {
        id: true,
        metricKey: true,
        name: true,
        unit: true,
        displayFormat: true,
        target: true,
        strategicAreaId: true,
        strategicArea: { select: { code: true, name: true } },
        // Declared direction, when this definition is itself a measure with an
        // approved mapping. Read-only, one row per definition.
        measureMapping: { select: { higherIsBetter: true } },
        observations: {
          where: { ...CURRENT_WHERE, reportingPeriod: period, sourceCategory: REVIEWED_SOURCE },
          select: OBSERVATION_SELECT,
        },
      },
    }),
    // Only the two chart families, for a fixed window: no unbounded read.
    prisma.kpiObservation.findMany({
      where: {
        ...CURRENT_WHERE,
        reportingPeriod: { gte: monthsBefore(period, HISTORY_MONTHS), lte: period },
        sourceCategory: REVIEWED_SOURCE,
        kpi: { metricKey: { startsWith: REVIEWED_METRIC_PREFIX } },
        OR: [
          { kpi: { name: { contains: "ebitda", mode: "insensitive" } } },
          { kpi: { name: { contains: "trevpar", mode: "insensitive" } } },
        ],
      },
      orderBy: { reportingPeriod: "asc" },
      take: 2000,
      select: OBSERVATION_SELECT,
    }),
    // The reviewer's approved status for each pillar, and the definition each
    // area's active primary mapping names. Both are read so a scorecard's primary
    // line cannot contradict the headline card or the gauge above it.
    prisma.reviewPillarStatus.findMany({ where: { periodId: period }, select: { strategicAreaId: true, status: true } }),
    // Every active measure mapping, with the definition it names and that
    // definition's month. The scorecard needs the pillar's own primary measure:
    // M&A's is a planning definition (FY27:M&A) that the reviewed-metric prefix
    // does not include, so without this its scorecard said "expected, no
    // definition linked" about a definition that exists and is linked.
    prisma.kpiMeasureMapping.findMany({
      where: { active: true },
      select: {
        measureKpi: {
          select: {
            id: true,
            metricKey: true,
            name: true,
            unit: true,
            displayFormat: true,
            target: true,
            strategicAreaId: true,
            strategicArea: { select: { code: true, name: true } },
            measureMapping: { select: { higherIsBetter: true } },
            observations: {
              where: { ...CURRENT_WHERE, reportingPeriod: period, sourceCategory: REVIEWED_SOURCE },
              select: OBSERVATION_SELECT,
            },
          },
        },
      },
    }),
    // The reviewed comparison lines for this month's headline cards. Bounded by
    // period, at most a handful of rows per card; plain text and a tone only.
    prisma.reviewExecComparison.findMany({
      where: { periodId: period },
      orderBy: [{ cardKey: "asc" }, { order: "asc" }],
      select: { cardKey: true, order: true, text: true, tone: true, sourceDocumentName: true },
    }),
    // Chart points typed in on this review or an earlier one; one row per review month.
    prisma.setting.findMany({ where: { key: { startsWith: CHART_POINTS_PREFIX } }, select: { key: true, value: true } }),
    // Cells of the Financials tables typed in on this month's review.
    prisma.setting.findUnique({ where: { key: tableCellsKey(period) }, select: { value: true } }),
  ]);

  const metrics: ReportMetric[] = defs.map((def) => ({
    id: def.id,
    metricKey: def.metricKey,
    name: def.name,
    unit: def.unit,
    displayFormat: def.displayFormat,
    target: def.target,
    strategicAreaId: def.strategicAreaId,
    areaCode: def.strategicArea?.code ?? null,
    // undefined when the definition has no mapping; null when a mapping exists
    // but states no direction. resolveDirection treats those differently.
    higherIsBetter: def.measureMapping?.higherIsBetter,
  }));

  const periodRows: ReportObservation[] = defs.flatMap((def) => def.observations.map((observation) => ({ ...observation, kpiId: def.id })));
  const historyRows: ReportObservation[] = history;

  // One section per population actually present. Base Business is a P&L; every
  // other reviewed population is a set of operating metric families. They are
  // never merged into a single table or metric identity.
  const tableCells = parseTableCells(tableCellRow?.value);
  const populations = scopesIn(periodRows)
    .map((scope) => {
      const base = scope.reportingScope === "BASE_BUSINESS";
      const id = base ? "base-business" : `reported-${scope.reportingScope.toLowerCase()}-${scope.entityScope.toLowerCase()}`;
      const own = periodRows.filter((row) => row.reportingScope === scope.reportingScope && (row.entityScope ?? "") === scope.entityScope && (row.entityId ?? null) === null);
      const loaded = buildReportRows(metrics, own);
      if (loaded.length === 0) return null;
      const typed = tableCells[id] ?? {};
      const extra = unlistedReportRows(metrics, own, loaded);
      const rows = [...loaded, ...extra.filter((row) => typed[row.metricKey])]
        .map((row) => fillComparisonValues(applyTypedCells(row, typed[row.metricKey])))
        .sort((a, b) => a.label.localeCompare(b.label));
      return { scope, base, id, rows, unlisted: extra.filter((row) => !typed[row.metricKey]) };
    })
    .filter((population) => population !== null);

  // The tables show the reviewed report's lines only, in its order and words.
  // The P&L takes its margin and support ratios from the reported population
  // when Base Business has none; those rows stay editable in their own table.
  const reported = populations.filter((p) => !p.base);
  const pnl = populations.find((p) => p.base);
  const pnlRows = pnl ? profitAndLossRows(pnl.rows, reported) : [];
  const shownInPnl = new Set(pnlRows.flatMap((row) => (row.borrowedFrom ? [`${row.borrowedFrom}\u0000${row.metricKey}`] : [])));
  const sections: ReportSection[] = populations.map((p): ReportSection => {
    if (p.base) return { id: p.id, scopeLabel: scopeLabel(p.scope), rows: pnlRows, groups: [], kind: "base-business" as const, unlisted: p.unlisted };
    const rows = orderByCatalogue(p.rows, OPERATING_LINES, { onlyListed: true });
    const lent = p.rows.filter((row) => shownInPnl.has(`${p.id}\u0000${row.metricKey}`));
    return { id: p.id, scopeLabel: scopeLabel(p.scope), rows, groups: groupReportRows(rows), kind: "operating" as const, unlisted: [...p.unlisted, ...lent] };
  });

  const areaSeeds = new Map<string, { id: string; code: string; name: string }>();
  for (const def of defs) {
    if (def.strategicAreaId && def.strategicArea) {
      areaSeeds.set(def.strategicArea.code, { id: def.strategicAreaId, code: def.strategicArea.code, name: def.strategicArea.name });
    }
  }

  // The scorecards also carry each pillar's own primary measure, even when it is
  // not one of the reviewed-prefix definitions (M&A's is FY27:M&A). Both lists
  // are deduplicated by definition id, so a primary that is already reviewed is
  // never counted twice, and the reviewed counts and charts keep their meaning.
  const scorecardMetrics: ReportMetric[] = [...metrics];
  const scorecardRows: ReportObservation[] = [...periodRows];
  const scorecardMetricIds = new Set(metrics.map((metric) => metric.id));
  for (const mapping of activeMappings) {
    const def = mapping.measureKpi;
    if (def.strategicAreaId && def.strategicArea) {
      areaSeeds.set(def.strategicArea.code, { id: def.strategicAreaId, code: def.strategicArea.code, name: def.strategicArea.name });
    }
    if (scorecardMetricIds.has(def.id)) continue;
    scorecardMetricIds.add(def.id);
    scorecardMetrics.push({
      id: def.id,
      metricKey: def.metricKey,
      name: def.name,
      unit: def.unit,
      displayFormat: def.displayFormat,
      target: def.target,
      strategicAreaId: def.strategicAreaId,
      areaCode: def.strategicArea?.code ?? null,
      higherIsBetter: def.measureMapping?.higherIsBetter,
    });
    for (const observation of def.observations) scorecardRows.push({ ...observation, kpiId: def.id });
  }

  const scorecards: Record<string, PillarScorecard> = {};
  const approvedByArea = new Map(pillarStatuses.map((row) => [row.strategicAreaId, row.status]));
  const primaryNameByArea = new Map<string, string>();
  for (const mapping of activeMappings) {
    const areaId = mapping.measureKpi.strategicAreaId;
    if (areaId && !primaryNameByArea.has(areaId)) primaryNameByArea.set(areaId, mapping.measureKpi.name);
  }
  for (const area of areaSeeds.values()) {
    scorecards[area.code] = buildPillarScorecard(area, scorecardMetrics, scorecardRows, period, {
      primaryName: primaryNameByArea.get(area.id) ?? null,
      approvedStatus: approvedByArea.get(area.id) ?? null,
    });
  }
  // Reviewed metrics that are not linked to a pillar yet still fill the scorecard
  // their documented identity belongs to, so the depth is there before curation.
  for (const code of Object.keys(PILLAR_EXPECTATIONS)) {
    if (scorecards[code]) continue;
    const scorecard = buildPillarScorecard({ id: null, code, name: code }, metrics, periodRows, period);
    if (scorecard.loaded > 0) scorecards[code] = scorecard;
  }

  // The comparison lines the reviewed report printed under each headline card.
  // Presentation data for this month only: a month with no rows keeps the
  // calculated comparison, and nothing here creates an observation.
  const execCards = applyReviewedComparisons(buildExecCards(metrics, periodRows, period), reviewedComparisons);
  // A chart may not reuse a headline's exact identity: the reviewed history and the
  // headline are different facts even when they share a definition.
  const headlineIdentities = new Set(
    execCards.filter((card) => card.metricId).map((card) => `${card.metricId}\u0000${card.timeBasis ?? ""}`),
  );

  const chartPoints = chartPointsFor(period, chartPointRows);
  const months = chartMonths(period);

  return {
    period,
    execCards,
    sections,
    scorecards,
    charts: TREND_CHART_SPECS.map((spec) =>
      buildTrendChart(spec, metrics, [...historyRows, ...periodRows], { headlineIdentities, manual: chartPoints[spec.id], months }),
    ),
    brandChurn: buildBrandChurn(metrics, periodRows, period),
    counts: {
      metricsWithValues: defs.filter((def) => def.observations.length > 0).length,
      unlinkedMetrics: metrics.filter((metric) => !metric.strategicAreaId).length,
      populations: scopesIn(periodRows).length,
    },
  };
});
