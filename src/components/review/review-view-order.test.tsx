import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewView } from "./review-view";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewArea } from "@/lib/review-model";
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

function render(month: ReviewPeriod = period, withPlan: ReviewPlan = plan) {
  return renderToStaticMarkup(
    <ReviewView plan={withPlan} period={month} periods={["2026-10"]} home="2026-10" report={report} today="2026-11-30" />,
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

  it("links every pillar, then every enabler, in page order", () => {
    const area = (code: string, name: string, kind: "VALUE_DRIVER" | "ENABLER", number: number | null): ReviewArea => ({
      id: null, code, name, kind, number, goal: null, owner: null, ownerLine: null, measure: null, sis: [],
    });
    const areas = [
      area("M&A", "M&A", "VALUE_DRIVER", 1),
      area("GROW", "Grow New Units", "VALUE_DRIVER", 2),
      area("RETENTION", "Owner Retention", "VALUE_DRIVER", 3),
      area("TREVPAR", "TRevPAR Expansion", "VALUE_DRIVER", 4),
      area("MARGIN", "Margin Expansion", "VALUE_DRIVER", 5),
      area("TECH", "Tech & AI", "ENABLER", null),
      area("TALENT", "Talent", "ENABLER", null),
      area("FINANCE", "Finance", "ENABLER", null),
      area("MARKETING", "Marketing", "ENABLER", null),
      area("GUEST", "Guest Experience", "ENABLER", null),
    ];
    const html = render(period, { ...plan, areas });
    const start = html.indexOf('aria-label="On this page"');
    const nav = html.slice(start, html.indexOf("</nav>", start));
    const links = [...nav.matchAll(/href="#([^"]+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2].replace("&amp;", "&")]);
    expect(links.map(([, label]) => label)).toEqual([
      "Summary", "Financials", "M&A", "New Units", "Retention", "TRevPAR", "Margin",
      "Tech & AI", "Talent", "Finance", "Marketing", "Guest", "Sources",
    ]);
    for (const [id] of links) expect(html, id).toContain(`id="${id}"`);
  });

  it("lays out Where the pillars stand as the reviewed report does", () => {
    const measured = (code: string, name: string, measure: Record<string, unknown> | null): ReviewArea =>
      ({ id: null, code, name, kind: "VALUE_DRIVER", number: 1, goal: null, owner: null, ownerLine: null, sis: [], measure: measure && { displayFormat: null, unit: null, secondary: [], statusGap: null, ...measure } }) as unknown as ReviewArea;
    const areas = [
      measured("TREVPAR", "TRevPAR Expansion", {
        name: "TRevPAR Growth vs PY (Reported)",
        value: "4.1",
        monthValue: "-0.9",
        basis: "YTD",
        basisLabel: "YTD",
        unit: "%",
        target: "2026 goal +3.3% reported · FY27 +1% · +3% stretch",
        rag: "AMBER",
        statusOverride: true,
        statusWording: "On track reported · October under budget and PY",
        secondary: [{ kpiId: "x", name: "TRevPAR Growth vs PY (Ex-OTA)", label: "ex-OTA", value: "0.6", basis: "YTD", basisLabel: "YTD", displayFormat: null, unit: "%" }],
      }),
      measured("TECH", "Tech & AI", { name: "Properties per FTE", value: null, monthValue: null, basis: null, basisLabel: "YTD", target: null, rag: "GREY", statusOverride: false, statusWording: null }),
    ];
    const html = render(period, { ...plan, areas });
    const table = html.slice(html.indexOf("Where the pillars stand"), html.indexOf('id="financials"'));
    const heads = [...table.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(heads.slice(0, 7)).toEqual(["Pillar", "Measure", "Oct", "YTD", "2026 goal", "FY27", "Status"]);
    for (const text of ["TRevPAR growth vs PY, reported", "+4.1%", "+3.3%", "+1% / +3%", "TRevPAR growth vs PY, ex-OTA", "+0.6%", "Under budget", "On track"]) {
      expect(table, text).toContain(text);
    }
    expect(table).not.toContain("TRevPAR Expansion");
    expect(table).not.toContain("Tech &amp; AI");
  });

  it("puts the month's details in the page header, above Where to go", () => {
    const html = render({ ...period, preparedBy: "Strategy", dataAsOf: "2026-10-31" }, { ...plan, title: "FY27 plan" });
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    for (const text of ["FY27 plan", "Prepared by Strategy", "Data as of 31 Oct 2026", "Highly confidential"]) {
      expect(header).toContain(`<span>${text}</span>`);
      expect(html.split(`<span>${text}</span>`)).toHaveLength(2);
    }
    expect(html.indexOf("</header>")).toBeLessThan(html.indexOf("Where to go"));
  });

  it("lists the finance files in Sources at the bottom, not in the header", () => {
    const html = render({ ...period, sources: ["Flash P&L.xlsx"] });
    const file = html.indexOf("Flash P&amp;L.xlsx");
    expect(file).toBeGreaterThan(html.indexOf('id="sources"'));
    expect(html.indexOf("Flash P&amp;L.xlsx", file + 1)).toBe(-1);
    expect(html).not.toContain("Finance figures:");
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
