import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewView } from "./review-view";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewedReport } from "@/lib/review-report-data";

// An empty month: the page still renders every section shell, so the order of
// the sections can be checked without any business data.
const plan: ReviewPlan = {
  id: null,
  code: null,
  title: null,
  sourceFileName: null,
  mission: "Mission text",
  goal: "Goal text",
  values: ["Value"],
  synthesised: false,
  areas: [],
};

const period: ReviewPeriod = {
  id: "2026-10",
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
  period: "2026-10",
  execCards: [],
  sections: [],
  scorecards: {},
  charts: [],
  brandChurn: { rows: [], totals: {}, totalsMixed: false, scopeLabels: [], ignoredTimeBasis: 0, columns: [] },
  counts: { metricsWithValues: 0, unlinkedMetrics: 0, populations: 0 },
} as unknown as ReviewedReport;

function render(month: ReviewPeriod = period) {
  return renderToStaticMarkup(
    <ReviewView plan={plan} period={month} periods={["2026-10"]} home="2026-10" report={report} today="2026-11-30" />,
  );
}

describe("review page section order", () => {
  it("puts the strategy house first, then the Summary, then the financials and pillars", () => {
    const html = render();
    const at = (marker: string) => {
      const index = html.indexOf(marker);
      expect(index, marker).toBeGreaterThanOrEqual(0);
      return index;
    };
    const house = at('id="house"');
    const summary = at('id="summary"');
    const financials = at('id="financials"');
    const pillars = at('id="pillars"');
    expect(house).toBeLessThan(summary);
    expect(summary).toBeLessThan(financials);
    expect(financials).toBeLessThan(pillars);
  });

  it("holds the headline so-whats and the pillar table inside the Summary", () => {
    const html = render();
    const summary = html.slice(html.indexOf('id="summary"'), html.indexOf('id="financials"'));
    expect(summary).toContain("Summary · October");
    expect(summary).toContain("Where the pillars stand · October");
    expect(summary).toContain("Strategy hasn&#x27;t written the so-whats for October 2026 yet.");
    expect(html).not.toContain('id="exec"');
    expect(html).not.toContain("Executive summary ·");
  });

  it("lists the sections in the same order in the jump navigation", () => {
    const html = render();
    const nav = html.slice(html.indexOf('aria-label="On this page"'));
    expect(nav.indexOf('href="#house"')).toBeLessThan(nav.indexOf('href="#summary"'));
    expect(nav.indexOf('href="#summary"')).toBeLessThan(nav.indexOf('href="#financials"'));
    expect(nav).not.toContain('href="#exec"');
  });
});

describe("reading notes", () => {
  const withNotes: ReviewPeriod = {
    ...period,
    reading: [
      { id: "r1", headline: "Storm", body: "hit the coast in October; Finance takes an addback.", tone: null },
      { id: "r2", headline: "Restated:", body: "September is restated in the October pack.", tone: "NEGATIVE" },
    ],
  };

  it("shows the month's notes above the strategy house, each a bold lead and its text", () => {
    const html = render(withNotes);
    const notes = html.indexOf("data-reading-notes");
    expect(notes).toBeGreaterThanOrEqual(0);
    expect(notes).toBeLessThan(html.indexOf('id="house"'));
    expect(html).toContain("Reading October");
    expect(html).toContain("<strong class=\"font-semibold\">Storm</strong> hit the coast in October; Finance takes an addback.");
    expect(html).toContain("<strong class=\"font-semibold\">Restated:</strong> September is restated in the October pack.");
  });

  it("never colours a note by its tone: notes qualify figures, they don't judge them", () => {
    const html = render(withNotes);
    const box = html.slice(html.indexOf("data-reading-notes"), html.indexOf('id="house"'));
    expect(box).not.toContain("data-so-what-tone");
  });

  it("shows nothing when the month has no notes", () => {
    const html = render();
    expect(html).not.toContain("data-reading-notes");
    expect(html).not.toContain("Reading October");
  });

  it("renders note text as text, never as markup", () => {
    const html = render({ ...period, reading: [{ id: "x", headline: "<b>x</b>", body: "<script>alert(1)</script>", tone: null }] });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
