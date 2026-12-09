import { describe, expect, it } from "vitest";
import { isValidElement } from "react";
import PptxGenJS from "pptxgenjs";
import JSZip from "jszip";
import { buildReviewDeck, deckKpi, deckSi } from "./review-deck";
import { clip, pageAreas, renderReviewDeck } from "./review-deck-pptx";
import { KpiStatusBadge } from "@/components/review/kpi-status-badge";
import { KPI_STATUS_META } from "@/lib/kpi-status";
import { MeasureStatus, pillarTableLines } from "@/components/review/review-view";
import type { ReviewPeriod, ReviewPlan } from "./review-data";
import type { ReviewArea, ReviewMeasure, ReviewSi } from "./review-model";
import type { ExecCard } from "./review-report";
import type { ReviewedReport } from "./review-report-data";

// The deck is the review page as slides: the same words, figures and statuses,
// worked out from the same plan, period and report. These fixtures follow the
// October 2026 review's shape; the figures are only test inputs.

function si(over: Partial<ReviewSi> = {}): ReviewSi {
  return {
    id: "i1",
    code: "FY27-SI-001",
    shortCode: "SI-001",
    name: "Build the tuck-in M&A machine",
    areaCode: "MA",
    areaName: "M&A",
    lead: "Lead Person",
    sponsor: "Sponsor Person",
    ownerUserId: null,
    objective: null,
    kpi: null,
    goingFor: "Tuck-ins closed: 10",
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

function measure(over: Partial<ReviewMeasure> = {}): ReviewMeasure {
  return { kpiId: "k1", name: "Acquired EBITDA closed", value: "34800000", target: "2026 goal $23M · FY27 ~$33M · $47M stretch", rag: "GREEN", source: "import", basis: "YTD", basisLabel: "YTD", displayFormat: "currency_millions", unit: null, ...over };
}

function area(over: Partial<ReviewArea> = {}): ReviewArea {
  return { id: "a1", code: "MA", name: "M&A", kind: "VALUE_DRIVER", number: 1, goal: "Deepen our moat as the acquirer of choice.", owner: null, ownerLine: "Owner One / Owner Two", measure: measure(), sis: [si()], ...over };
}

const plan: ReviewPlan = {
  id: "p1",
  code: "FY27",
  title: "Awayday Strategic Initiatives — FY27",
  sourceFileName: null,
  mission: "To perfect the vacation rental experience",
  goal: "$300M EBITDA BHAG",
  values: [],
  synthesised: false,
  areas: [
    area(),
    area({
      id: "a2",
      code: "RET",
      name: "Owner Retention",
      number: 3,
      measure: measure({ name: "Annualized Unit Churn (Finance)", value: "12.4", monthValue: "12.2", monthLabel: "October", target: "2026 goal <12% · FY27 12% · 11% stretch", rag: "RED", displayFormat: "percent", statusOverride: "BEHIND", statusWording: "Behind · October beat budget" }),
      sis: [],
    }),
    area({ id: "a3", code: "TALENT", name: "Talent", kind: "ENABLER", number: null, goal: null, ownerLine: null, measure: null, sis: [si({ name: "Talent upgrades", status: null, lead: null, sponsor: null })] }),
  ],
};

const period: ReviewPeriod = {
  id: "2026-10",
  label: "October 2026",
  monthName: "October",
  stored: true,
  status: "DRAFT",
  preparedBy: "Strategy",
  meetingDate: "2026-11-18",
  updatesDueDate: null,
  dataAsOf: "2026-10-31",
  observedAsOf: null,
  dataAsOfOverride: null,
  sources: [],
  reading: [{ id: "r1", headline: "Basis is the base business.", body: "It excludes the 2026 acquisitions.", tone: null }],
  notes: [],
  reviewSources: [],
  citations: {},
  summary: [{ id: "s1", headline: "M&A stays well ahead of goal.", body: "21 deals closed.", tone: "POSITIVE" }],
  financials: [],
  areaSoWhats: { MA: [{ id: "m1", headline: "One close in October.", body: null, tone: "NEUTRAL" }] },
};

const card = (over: Partial<ExecCard> = {}): ExecCard =>
  ({
    id: "c1",
    title: "YTD Adj. EBITDA",
    scopeLabel: "Base Business",
    expected: "YTD actual",
    metricId: null,
    timeBasis: "YTD",
    metricName: null,
    value: "$79.9M",
    delta: { display: null },
    deltaLabel: "vs budget",
    basisLabel: "YTD",
    comparisonState: "loaded",
    missingIdentities: [],
    reviewed: { lines: [{ text: "+3.6% vs budget", tone: "POSITIVE" }, { text: "+9.0% vs PY", tone: "POSITIVE" }], sourceDocumentName: null },
    ...over,
  }) as ExecCard;

const report = {
  period: "2026-10",
  execCards: [card()],
  sections: [],
  scorecards: {},
  charts: [],
  brandChurn: { rows: [], totals: {}, totalsMixed: false, scopeLabels: [], ignoredTimeBasis: 0, columns: [] },
  counts: { metricsWithValues: 0, unlinkedMetrics: 0, populations: 0 },
} as unknown as ReviewedReport;

function statusText(node: unknown): string {
  if (typeof node === "string") return node;
  const badge = isValidElement<Parameters<typeof MeasureStatus>[0]>(node) && node.type === MeasureStatus
    ? MeasureStatus(node.props)
    : node;
  if (!isValidElement<Parameters<typeof KpiStatusBadge>[0]>(badge) || badge.type !== KpiStatusBadge) {
    throw new Error("Expected a KPI status badge");
  }
  return badge.props.label ?? KPI_STATUS_META[badge.props.status].label;
}

const TODAY = "2026-12-09";

describe("buildReviewDeck", () => {
  const deck = buildReviewDeck(plan, period, report, TODAY);

  it("names the file and the house's roof from the month and plan, and marks an unpublished month a draft", () => {
    expect(deck.fileName).toBe("October 2026 Strategy Review.pptx");
    expect(deck.confidential).toBe("Draft · Highly Confidential");
    expect(deck.mission).toBe("Mission · To perfect the vacation rental experience");
    expect(deck.goal).toBe("$300M EBITDA BHAG");
    expect(buildReviewDeck(plan, { ...period, status: "PUBLISHED" }, report).confidential).toBe("Highly Confidential");
  });

  it("states the pillars table exactly as the page does", () => {
    const page = pillarTableLines(plan.areas, report.scorecards);
    expect(deck.standings.map((line) => [line.pillar, line.measure, line.month, line.ytd, line.goal, line.fy27, line.status.label])).toEqual(
      page.map((line) => [line.pillar, line.measure, line.month, line.ytd, line.goal, line.fy27, statusText(line.status)]),
    );
    expect(deck.standings.map((line) => line.status.tone)).toEqual(["up", "down"]);
    // Each area carries its own lines of that table, for the house and its band.
    expect(deck.areas.flatMap((a) => a.standings)).toEqual(deck.standings);
    expect(deck.areas.map((a) => a.standings.length)).toEqual([1, 1, 0]);
  });

  it("gives each area its status, measure lines and so-whats, pillars before enablers", () => {
    expect(deck.areas.map((a) => a.kicker)).toEqual(["Pillar 1 · M&A", "Pillar 3 · Owner Retention", "Enabler · Talent"]);
    expect(deck.areas.map((a) => [a.short, a.enabler])).toEqual([["M&A", false], ["Owner Retention", false], ["Talent", true]]);
    const [ma, retention, talent] = deck.areas;
    expect(ma.status).toEqual({ tone: "up", label: "Ahead" });
    expect(ma.measure).toMatchObject({ value: "$34.8M", lines: ["YTD"] });
    expect(ma.soWhats).toEqual([{ tone: "note", head: "One close in October.", body: null }]);
    expect(retention.status).toEqual({ tone: "down", label: "Behind · October beat budget" });
    expect(retention.measure.lines).toEqual(["YTD", "October 12.2%"]);
    expect(talent.status).toEqual({ tone: "none", label: "No data" });
    expect(talent.measure).toEqual({ label: "Not set", value: null, lines: ["No value loaded for this month."], target: "Not set" });
  });

  it("uses the reviewed comparison under a summary card, else the calculated one, else says there is none", () => {
    expect(deck.kpis).toEqual([{ label: "YTD Adj. EBITDA", scope: "Base Business", basis: "YTD · October", value: "$79.9M", note: "+3.6% vs budget · +9.0% vs PY" }]);
    expect(deckKpi(card({ reviewed: null, delta: { display: "+3.6%" } as ExecCard["delta"] }), "October").note).toBe("+3.6% vs budget");
    expect(deckKpi(card({ reviewed: null }), "October").note).toBe("No comparison recorded for this month.");
    expect(deckKpi(card({ value: null }), "October").value).toBe("—");
  });

  it("fills an SI slide the way its card reads, with the card's fallbacks", () => {
    expect(deckSi(si({ status: null, lead: null }))).toMatchObject({ status: { tone: "none", label: "No status" }, lead: "TBD", latest: "TBD", next: "TBD", pct: "—", goingFor: "Tuck-ins closed: 10" });
    const full = deckSi(
      si({
        status: "AT_RISK",
        updatedThisPeriod: true,
        retiredOn: "2026-10-20",
        metrics: [{ id: "m", name: "Tuck-ins closed", progress: 0.4, baseline: "0", latest: "4", target: "10", stretch: null, setsPct: true, rag: "AMBER" }],
        milestones: [
          { id: "1", siId: "i1", siCode: "", siName: "", areaCode: "MA", title: "Done already", owner: null, date: "2026-10-01", done: true },
          { id: "2", siId: "i1", siCode: "", siName: "", areaCode: "MA", title: "No date", owner: null, date: null, done: false },
          { id: "3", siId: "i1", siCode: "", siName: "", areaCode: "MA", title: "Playbook signed off", owner: null, date: "2026-12-05", done: false },
        ],
      }),
    );
    expect(full).toMatchObject({ status: { tone: "watch", label: "At-risk" }, pct: "40%", pctShare: 0.4, updated: true, goingFor: null, milestones: [["5 Dec", "Playbook signed off"]] });
    expect(full.kpi).toEqual({ name: "Tuck-ins closed", now: "4", target: "10", progress: 0.4 });
    expect(full.metrics).toEqual([["Tuck-ins closed", "0", "4", "10", "—", "40%"]]);
    expect(full.retired).toMatch(/^Retired /);
  });

  it("counts milestones and open dependencies, past due before the as-of day, and names the next one due", () => {
    const ms = (id: string, title: string, date: string | null, done = false) => ({ id, siId: "i1", siCode: "", siName: "", areaCode: "MA", title, owner: null, date, done });
    const act = (id: string, kind: string, title: string, date: string | null, done = false) => ({ id, siCode: "", kind, title, owner: "Finance", date, done });
    const row = deckSi(
      si({
        milestones: [ms("1", "Done already", "2026-10-01", true), ms("2", "Pilot live", "2026-11-30"), ms("3", "No date", null), ms("4", "Rollout", "2027-02-28"), ms("5", "Due today", TODAY)],
        actions: [act("a", "DEPENDENCY", "Budget approved", "2026-11-30"), act("b", "DEPENDENCY", "Data access", "2027-01-31"), act("c", "DEPENDENCY", "Closed one", "2026-10-01", true), act("d", "ACTION", "Not a dependency", "2026-10-01")],
      }),
      TODAY,
    );
    expect(row.milestoneCount).toEqual({ done: 1, total: 5, late: [{ title: "Pilot live", owner: null, day: "30 Nov" }], next: { title: "Due today", owner: null, day: "9 Dec" } });
    expect(row.dependencies).toEqual({ open: 2, late: [{ title: "Budget approved", owner: "Finance", day: "30 Nov" }], next: { title: "Data access", owner: "Finance", day: "31 Jan" } });
    expect(deckSi(si(), TODAY)).toMatchObject({ kpi: null, pctShare: null, milestoneCount: { done: 0, total: 0, late: [], next: null }, dependencies: { open: 0, late: [], next: null } });
  });
});

describe("renderReviewDeck", () => {
  // A 1×1 PNG stands in for the logo.
  const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

  async function slidesOf(deck: ReturnType<typeof buildReviewDeck>) {
    const buffer = (await renderReviewDeck(PptxGenJS, deck, logo).write({ outputType: "nodebuffer" })) as Buffer;
    const zip = await JSZip.loadAsync(buffer);
    const names = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
    const notes = Object.keys(zip.files).filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name));
    return {
      zip,
      slides: await Promise.all(names.map((name) => zip.file(name)!.async("string"))),
      notes: (await Promise.all(notes.map((name) => zip.file(name)!.async("string")))).join("\n"),
    };
  }

  it("writes the strategy house, then the areas two to a slide as scorecard rows, with no empty placeholder", async () => {
    const deck = buildReviewDeck(plan, period, report, TODAY);
    const { zip, slides, notes } = await slidesOf(deck);
    // The house, M&A with Owner Retention, then Talent.
    expect(slides).toHaveLength(3);
    const [house, first, second] = slides;
    for (const words of ["Strategy house", "MISSION · TO PERFECT THE VACATION RENTAL EXPERIENCE", "$300M EBITDA BHAG", "Base Business · YTD · October", "M&amp;A stays well ahead of goal.", "ENABLERS", "Behind · October beat budget"]) {
      expect(house).toContain(words);
    }
    expect(first).toContain("M&amp;A and Owner Retention");
    expect(first).toContain("Build the tuck-in M&amp;A machine");
    expect(first).toContain("No strategic initiatives in this area.");
    expect(first).toContain("No October update");
    expect(second).toContain("Talent upgrades");
    // The words the rows leave out are in the notes.
    expect(notes).toContain("21 deals closed.");
    expect(notes).toContain("It excludes the 2026 acquisitions.");
    expect(notes).toContain("One close in October.");
    const layouts = (await Promise.all(Object.keys(zip.files).filter((name) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(name)).map((name) => zip.file(name)!.async("string")))).join("\n");
    // The only placeholder on the content layout is the title, which every slide fills.
    expect(layouts.match(/<p:ph [^>]*type="body"/g) ?? []).toHaveLength(0);
    expect(slides.join("\n")).not.toMatch(/Click to add/);
  });

  it("pairs areas while their rows fit, and runs a long area over slides of its own", () => {
    const deck = buildReviewDeck(plan, period, report, TODAY);
    const [ma, retention, talent] = deck.areas;
    const many = { ...talent, sis: Array.from({ length: 11 }, (_, i) => ({ ...talent.sis[0], name: `SI ${i + 1}` })) };
    const pages = pageAreas([ma, retention, many, talent], 9);
    expect(pages.map((page) => page.map((p) => [p.area.short, p.sis.length, p.first, p.continued]))).toEqual([
      [["M&A", 1, 0, false], ["Owner Retention", 0, 0, false]],
      [["Talent", 9, 0, false]],
      [["Talent", 2, 9, true], ["Talent", 1, 0, false]],
    ]);
  });

  it("clips long text at a word", () => {
    expect(clip("short", 10)).toBe("short");
    expect(clip("Pre-LOI module live for deal analysis", 20)).toBe("Pre-LOI module live…");
  });
});
