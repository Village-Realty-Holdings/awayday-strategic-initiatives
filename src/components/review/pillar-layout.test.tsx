import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildPillarScorecard, type PillarScorecard, type ReportMetric, type ReportObservation } from "@/lib/review-report";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewArea } from "@/lib/review-model";
import type { ReviewedReport } from "@/lib/review-report-data";
import type { KpiObservationRecord } from "@/lib/kpi";
import { PillarMetricTable } from "./pillar-metric-table";
import { ReviewView } from "./review-view";

// The report layout's metric table and the switch between it and the default
// scorecard layout. Synthetic figures only.

const PERIOD = "2026-10";

function metric(overrides: Partial<ReportMetric> & Pick<ReportMetric, "id" | "name">): ReportMetric {
  return { metricKey: `user_review:${overrides.id}`, unit: "count", displayFormat: "number", target: null, strategicAreaId: "area-g", areaCode: null, ...overrides };
}

function observation(overrides: Partial<KpiObservationRecord> & Pick<KpiObservationRecord, "value"> & { kpiId: string }): ReportObservation {
  return {
    reportingPeriod: PERIOD,
    observedAt: new Date("2026-11-05T12:00:00Z"),
    quality: "VALID",
    publicationState: "APPROVED",
    revision: 1,
    reportingScope: "BASE_BUSINESS",
    entityScope: "BASE_BUSINESS",
    comparisonBasis: "ACTUAL",
    timeBasis: "MONTHLY",
    entityId: null,
    ...overrides,
  } as ReportObservation;
}

const areaRef = { id: "area-g", code: "GROW", name: "Grow New Units" };

function scorecard(): PillarScorecard {
  return buildPillarScorecard(
    areaRef,
    [metric({ id: "adds", name: "BD unit adds (BD Master)", target: "2026 goal 111 · FY27 22% (30% stretch)" })],
    [
      observation({ kpiId: "adds", value: "33", timeBasis: "MONTHLY" }),
      observation({ kpiId: "adds", value: "29", timeBasis: "MONTHLY", comparisonBasis: "BUDGET" }),
      observation({ kpiId: "adds", value: "334", timeBasis: "YTD" }),
    ],
    PERIOD,
  );
}

describe("PillarMetricTable", () => {
  it("shows only the columns that have a value, headed with the month", () => {
    const html = renderToStaticMarkup(<PillarMetricTable scorecard={scorecard()} monthName="October" />);
    const headers = [...html.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]);
    expect(headers).toEqual(["Metric", "October", "October budget", "YTD", "2026 goal", "FY27", "Status"]);
    expect(html).toContain(">33<");
    expect(html).toContain(">29<");
    expect(html).toContain(">334<");
    expect(html).toContain("22% (30% stretch)");
    expect(html).not.toContain("PY</th>");
    expect(html).not.toContain("TTM");
  });

  it("names the expected lines that are not set up instead of printing rows of dashes", () => {
    const card = scorecard();
    const html = renderToStaticMarkup(<PillarMetricTable scorecard={card} monthName="October" />);
    const missing = card.rows.filter((row) => row.expectedOnly).map((row) => row.label);
    expect(missing.length).toBeGreaterThan(0);
    expect(html).toContain("Expected but not set up yet:");
    for (const label of missing) expect(html).not.toContain(`<th scope="row" class="whitespace-normal px-2 py-1.5 text-left font-medium text-ink">${label}`);
  });

  it("renders nothing without a scorecard", () => {
    expect(renderToStaticMarkup(<PillarMetricTable scorecard={undefined} monthName="October" />)).toBe("");
  });

  it("escapes metric names and target text", () => {
    const card = buildPillarScorecard(areaRef, [metric({ id: "x", name: "<img src=x>", target: "2026 goal <b>1</b>" })], [observation({ kpiId: "x", value: "1" })], PERIOD);
    const html = renderToStaticMarkup(<PillarMetricTable scorecard={card} monthName="October" />);
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<b>1</b>");
  });
});

describe("ReviewView pillar layout", () => {
  const area: ReviewArea = { id: "area-g", code: "GROW", name: "Grow New Units", kind: "VALUE_DRIVER", number: 2, goal: null, owner: null, ownerLine: null, measure: null, sis: [] };
  const plan: ReviewPlan = { id: null, code: null, title: null, sourceFileName: null, mission: null, goal: null, values: [], synthesised: false, areas: [area] };
  const period: ReviewPeriod = {
    id: PERIOD,
    label: "October 2026",
    monthName: "October",
    stored: true,
    status: "DRAFT",
    preparedBy: null,
    meetingDate: null,
    updatesDueDate: null,
    dataAsOf: null,
    observedAsOf: null,
    dataAsOfOverride: null,
    sources: [],
    reading: [],
  notes: [],
  reviewSources: [],
  citations: {},
    summary: [],
    financials: [],
    areaSoWhats: {},
  };
  const report = {
    period: PERIOD,
    execCards: [],
    sections: [],
    scorecards: { GROW: scorecard() },
    charts: [],
    brandChurn: { rows: [], totals: {}, totalsMixed: false, scopeLabels: [], ignoredTimeBasis: 0, columns: [] },
    counts: { metricsWithValues: 0, unlinkedMetrics: 0, populations: 0 },
  } as unknown as ReviewedReport;
  const render = (pillarLayout?: "scorecard" | "report") =>
    renderToStaticMarkup(<ReviewView plan={plan} period={period} periods={[PERIOD]} home={PERIOD} report={report} today="2026-11-30" pillarLayout={pillarLayout} />);

  it("keeps the collapsed scorecard by default", () => {
    const html = render();
    expect(html).toContain("Detailed scorecard");
    expect(html).not.toContain("data-pillar-metric-table");
  });

  it("shows the metric table instead when the report layout is chosen", () => {
    const html = render("report");
    expect(html).toContain("data-pillar-metric-table");
    expect(html).not.toContain("Detailed scorecard");
  });
});
