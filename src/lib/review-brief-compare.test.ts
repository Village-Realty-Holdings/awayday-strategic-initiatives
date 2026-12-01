import { describe, expect, it } from "vitest";
import { lintReviewBrief } from "./review-brief";
import { planReviewBrief, type BriefState, type PlanObservation } from "./review-brief-plan";
import { compareReviewBrief, figureGap, filterComparison } from "./review-brief-compare";

// The review-vs-brief comparison against synthetic stored state. No reviewed
// figure is used.

const BRIEF = `---
period: 2026-10
---

# Sources
- [S1] Finance pack https://example.com/pack
- [S2] Deal tracker

# Summary
sources: S1
- Revenue beat budget. Fees held it up.

# Pillar MA
status: Ahead
sources: S2
figures: Finance reported
| Metric | Key | Oct | YTD |
|---|---|---|---|
| Acquired EBITDA | acquired_ebitda | $0.4M | $34.8M |
| Deals | deals_closed | 1 | 21 |
- One close. A tuck-in.
`;

const obs = (overrides: Partial<PlanObservation>): PlanObservation => ({
  id: "o1",
  kpiId: "k-ebitda",
  value: "300000",
  timeBasis: "MONTHLY",
  comparisonBasis: "ACTUAL",
  reportingScope: "USER_REVIEWED_REPORTED",
  entityScope: "REPORTED",
  entityId: null,
  publicationState: "APPROVED",
  sourceRef: "import:oct",
  sourceCategory: "USER_REVIEWED_REPORT",
  sourceDocumentName: "October import",
  revision: 1,
  ...overrides,
});

const STATE: BriefState = {
  period: "2026-10",
  published: false,
  details: { preparedBy: null, dataAsOf: null, meetingDate: null },
  areas: [
    { id: "a-ma", code: "MA", kind: "VALUE_DRIVER" },
    { id: "a-guest", code: "GUEST", kind: "ENABLER" },
  ],
  soWhats: {
    SUMMARY: [{ headline: "Revenue beat budget.", body: "Fees held it up.", tone: null }],
    MA: [{ headline: "Ahead of goal.", body: null, tone: null }],
    GUEST: [{ headline: "Scores held.", body: null, tone: null }],
  },
  citations: {},
  statuses: { "a-ma": "Behind" },
  sources: [],
  metrics: [
    { id: "k-ebitda", metricKey: "acquired_ebitda", name: "Acquired EBITDA closed", unit: "USD", displayFormat: "currency" },
    { id: "k-deals", metricKey: "deals_closed", name: "M&A deals closed", unit: "count", displayFormat: "number" },
  ],
  populations: [{ reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED", label: "Finance reported" }],
  observations: [
    obs({}),
    obs({ id: "o2", value: "34800000", timeBasis: "YTD" }),
    obs({ id: "o3", kpiId: "k-deals", value: "1", sourceDocumentName: "M&A update" }),
  ],
  sourceFiles: [],
  appRefs: [],
};

const compare = (text = BRIEF, state = STATE) => compareReviewBrief(lintReviewBrief(text).brief, state, planReviewBrief(text, state));

describe("compareReviewBrief", () => {
  it("puts each section, status and figure next to the review and labels it", () => {
    const c = compare();
    const row = (id: string) => c.rows.find((r) => r.id === id)!;
    expect(row("text:SUMMARY")).toMatchObject({ status: "matches", sources: ["S1"] });
    expect(row("text:MA")).toMatchObject({ status: "differs", review: "Ahead of goal.", brief: "One close. A tuck-in." });
    // A section the brief leaves out still shows, as only in the review.
    expect(row("text:GUEST")).toMatchObject({ section: "Enabler GUEST", status: "missing-in-brief", brief: null });
    expect(row("status:MA")).toMatchObject({ review: "Behind", brief: "Ahead", status: "differs" });
    const figures = c.rows.filter((r) => r.kind === "figure");
    expect(figures.map((r) => [r.label, r.status, r.fixedSource, r.gap])).toEqual([
      ["Acquired EBITDA · Oct", "differs", "October import", "+$0.1M"],
      ["Acquired EBITDA · YTD", "matches", "October import", null],
      ["Deals · Oct", "matches", "M&A update", null],
      ["Deals · YTD", "missing-in-review", null, null],
    ]);
    expect(c.counts).toEqual({ matches: 3, differs: 3, "missing-in-review": 1, "missing-in-brief": 1 });
  });

  it("adds notes from fixed sources on each section, saying what differs and by how much", () => {
    const { notes } = compare();
    expect(notes).toEqual([
      { section: "Pillar MA", source: "October import", status: "differs", text: "From October import: 1 figure differs from the brief. Acquired EBITDA · Oct: 300000 stored, $0.4M in the brief (+$0.1M)." },
      { section: "Pillar MA", source: "October import", status: "matches", text: "From October import: 1 figure matches the brief." },
      { section: "Pillar MA", source: "M&A update", status: "matches", text: "From M&A update: 1 figure matches the brief." },
    ]);
  });

  it("filters rows and notes by section, source and status", () => {
    const c = compare();
    expect(c.sourceOptions.map((o) => o.value)).toEqual(["S1", "S2", "fixed:M&A update", "fixed:October import"]);
    expect(filterComparison(c, { status: "differs" }).rows.map((r) => r.id)).toEqual(["text:MA", "status:MA", expect.stringMatching(/^figure:acquired_ebitda/)]);
    expect(filterComparison(c, { section: "Summary" }).rows.map((r) => r.id)).toEqual(["text:SUMMARY"]);
    const fixed = filterComparison(c, { source: "fixed:M&A update" });
    expect(fixed.rows.map((r) => r.label)).toEqual(["Deals · Oct"]);
    expect(fixed.notes.map((n) => n.source)).toEqual(["M&A update"]);
    // A brief source matches the sections that cite it; notes belong to fixed sources.
    const s2 = filterComparison(c, { source: "S2" });
    expect(new Set(s2.rows.map((r) => r.section))).toEqual(new Set(["Pillar MA"]));
    expect(s2.notes).toEqual([]);
    expect(filterComparison(c, {}).rows).toHaveLength(c.rows.length);
  });

  it("writes the gap in the brief's unit and precision", () => {
    expect(figureGap("300000", "$0.4M")).toBe("+$0.1M");
    expect(figureGap("12.4", "12.2%")).toBe("−0.2 pt");
    expect(figureGap("+0.8 pt", "+0.5 pt")).toBe("−0.3 pt");
    expect(figureGap("3340", "3,300")).toBe("−40");
    expect(figureGap("n/a", "1")).toBeNull();
  });
});
