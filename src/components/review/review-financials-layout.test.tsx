import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewView } from "./review-view";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewArea } from "@/lib/review-model";
import type { ReviewedReport } from "@/lib/review-report-data";
import { chartAreaCode, type TrendChart } from "@/lib/review-report";

// Fixtures carry structure only (codes, ids, a couple of points); no reviewed
// figure is reproduced here.
function area(code: string, name: string, number: number): ReviewArea {
  return { id: code, code, name, kind: "VALUE_DRIVER", number, goal: null, owner: null, ownerLine: null, measure: null, sis: [] };
}

function chart(id: string, title: string): TrendChart {
  return {
    id,
    title,
    description: `${title} description`,
    series: [{ key: "s", label: title, metricName: title, scopeLabel: "Test scope", kind: "currency", style: "solid", points: [{ period: "2026-09", value: 1, restated: false }, { period: "2026-10", value: 2, restated: false }] }],
    periods: ["2026-09", "2026-10"],
    basisLabels: ["Monthly"],
    notes: [],
  };
}

const plan: ReviewPlan = {
  id: null,
  code: null,
  title: null,
  sourceFileName: null,
  mission: null,
  goal: null,
  values: [],
  synthesised: false,
  areas: [area("RETENTION", "Owner Retention", 3), area("TREVPAR", "TRevPAR Expansion", 4)],
};

const period: ReviewPeriod = {
  id: "2026-11",
  label: "November 2026",
  monthName: "November",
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
  financials: [{ id: "f1", headline: "Bridge headline", body: "Bridge body", tone: null }] as unknown as ReviewPeriod["financials"],
  areaSoWhats: {},
};

const report = {
  period: "2026-11",
  execCards: [],
  sections: [],
  scorecards: {},
  charts: [chart("ltm-ebitda", "Lender chart title"), chart("awaydna-trevpar", "TRevPAR chart title")],
  brandChurn: {
    rows: [{ id: "b1", brand: "Brand row name", scopeLabel: "Test scope", bookableUnits: null, monthChurned: null, monthAnnualizedPct: null, ltmChurned: null, ltmPct: null }],
    totals: { brands: 1, bookableUnits: null, monthChurned: null, ltmChurned: null, monthAnnualizedPct: null, ltmPct: null },
    totalsMixed: false,
    scopeLabels: ["Test scope"],
    ignoredTimeBasis: 0,
    columns: [],
  },
  counts: { metricsWithValues: 0, unlinkedMetrics: 0, populations: 0 },
} as unknown as ReviewedReport;

function render(overrides: Partial<{ plan: ReviewPlan; report: ReviewedReport }> = {}) {
  return renderToStaticMarkup(
    <ReviewView plan={overrides.plan ?? plan} period={period} periods={["2026-11"]} home="2026-11" report={overrides.report ?? report} today="2026-11-30" />,
  );
}

function slice(html: string, from: string, to: string) {
  const start = html.indexOf(from);
  expect(start, from).toBeGreaterThanOrEqual(0);
  const end = html.indexOf(to, start);
  return html.slice(start, end < 0 ? undefined : end);
}

describe("chart placement", () => {
  it("keeps the lender EBITDA chart in the financials and sends TRevPAR to its pillar", () => {
    expect(chartAreaCode("ltm-ebitda", plan.areas)).toBeNull();
    expect(chartAreaCode("awaydna-trevpar", plan.areas)).toBe("TREVPAR");
  });

  it("falls back to the financials when the pillar is not in the plan or the chart is unknown", () => {
    expect(chartAreaCode("awaydna-trevpar", [area("RETENTION", "Owner Retention", 3)])).toBeNull();
    expect(chartAreaCode("some-new-chart", plan.areas)).toBeNull();
  });
});

describe("financials section", () => {
  it("has no separate trend section and no consolidated alphabetical table", () => {
    const html = render();
    expect(html).not.toContain('id="trends"');
    expect(html).not.toContain("Where the trend is going");
    expect(html).not.toContain("Approved, consolidated values loaded");
  });

  it("shows the lender chart beside the bridge so-whats, titled with the review month", () => {
    const financials = slice(render(), 'id="financials"', 'id="pillars"');
    expect(financials).toContain("Lender chart title");
    expect(financials).toContain("So what in the bridge (November vs budget)");
    expect(financials).not.toContain("October vs budget");
    expect(financials).not.toContain("TRevPAR chart title");
  });

  it("puts the TRevPAR chart in the TRevPAR pillar and brand churn in Owner Retention", () => {
    const html = render();
    const retention = slice(html, 'id="pillar-RETENTION"', 'id="pillar-TREVPAR"');
    const trevpar = slice(html, 'id="pillar-TREVPAR"', 'id="milestones"');
    expect(trevpar).toContain("TRevPAR chart title");
    expect(retention).toContain('id="churn"');
    expect(retention).not.toContain("TRevPAR chart title");
  });

  it("keeps a chart and brand churn visible when their pillar is missing", () => {
    const html = render({ plan: { ...plan, areas: [] } });
    const financials = slice(html, 'id="financials"', 'id="pillars"');
    expect(financials).toContain("TRevPAR chart title");
    expect(html).toContain('id="churn"');
  });
});
