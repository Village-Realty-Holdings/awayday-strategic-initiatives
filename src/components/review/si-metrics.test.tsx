import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReviewSi, ReviewSiMetric } from "@/lib/review-model";
import { SiCard } from "./si-charter-dialog";
import { SiMetricTable } from "./si-metrics";

// The review card lists up to three metric rows, then points to the charter;
// with no rows it keeps the slide's "Going for" line.

const metric = (n: number, over: Partial<ReviewSiMetric> = {}): ReviewSiMetric => ({
  id: `m${n}`,
  name: `Metric ${n}`,
  progress: 0,
  baseline: null,
  latest: null,
  target: null,
  stretch: null,
  setsPct: false,
  ...over,
});

function si(over: Partial<ReviewSi> = {}): ReviewSi {
  return {
    id: "i1",
    code: "FY27-SI-001",
    shortCode: "SI-001",
    name: "Build the tuck-in M&A machine",
    areaCode: "M&A",
    areaName: "M&A",
    lead: "Curt Stark",
    sponsor: "Ryan Mckendry",
    ownerUserId: null,
    objective: null,
    kpi: "Analysis to close (days): 30 days",
    goingFor: "Analysis to close (days): 30 days",
    status: "ON_TRACK",
    metrics: [],
    latestProgress: null,
    whatNext: null,
    updatedThisPeriod: false,
    updatedBy: null,
    retiredOn: null,
    retiredReason: null,
    milestones: [],
    actions: [],
    asks: [],
    ...over,
  };
}

describe("SiCard metric lines", () => {
  it("keeps the Going for line when the SI has no metric rows", () => {
    const html = renderToStaticMarkup(<SiCard si={si()} />);
    expect(html).toContain("Going for:");
    expect(html).not.toContain("data-metric-lines");
  });

  it("shows each row's progress, now and target in place of Going for", () => {
    const html = renderToStaticMarkup(<SiCard si={si({ metrics: [metric(1, { name: "Analysis to close (days)", target: "30 days" })] })} />);
    expect(html).not.toContain("Going for:");
    expect(html).toContain("Analysis to close (days)");
    expect(html).toContain("0% · no update · target 30 days");
  });

  it("puts no target label on a metric, so the SI's own status is the only one", () => {
    const html = renderToStaticMarkup(
      <SiCard si={si({ status: "ON_TRACK", metrics: [metric(1, { latest: "3", target: "11", progress: 3 / 11 }), metric(2, { latest: "10", target: "11" }), metric(3, { latest: "11", target: "11", progress: 1 })] })} />,
    );
    expect(html).toContain("On-track");
    expect(html).toContain("27% · 3 · target 11");
    expect(html).not.toMatch(/(off|near|at) target/i);
  });

  it("lists three rows, then says how many more are in the charter", () => {
    const html = renderToStaticMarkup(<SiCard si={si({ metrics: [1, 2, 3, 4, 5, 6].map((n) => metric(n)) })} />);
    expect(html).toContain("Metric 3");
    expect(html).not.toContain("Metric 4");
    expect(html).toContain("+3 more in the charter");
  });

  it("shows no count when every row fits", () => {
    const html = renderToStaticMarkup(<SiCard si={si({ metrics: [metric(1), metric(2), metric(3)] })} />);
    expect(html).not.toContain("more in the charter");
  });
});

describe("SiMetricTable", () => {
  it("reads — for what is not set and marks the row that sets % complete", () => {
    const html = renderToStaticMarkup(
      <SiMetricTable metrics={[metric(1, { baseline: "16", latest: "20", target: "36", progress: 0.2, setsPct: true }), metric(2, { progress: null })]} />,
    );
    expect(html).toContain("Sets % complete");
    expect(html).toContain("20%");
    expect(html.match(/—/g)?.length).toBe(6);
  });
});
