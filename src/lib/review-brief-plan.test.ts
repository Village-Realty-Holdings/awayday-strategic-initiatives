import { describe, expect, it } from "vitest";
import { matchesAtPrecision, planReviewBrief, type BriefState, type PlanObservation } from "./review-brief-plan";

// The brief planner against synthetic stored state. No reviewed figure is used.

const BRIEF = `---
period: 2026-10
prepared_by: Strategy
data_as_of: 2026-11-16
---

# Sources
- [S1] Finance pack
  link: https://example.com/pack
- [S2] Uploaded pre-read
  r2: review-sources/2026-10/pre-read.pdf

# Summary
sources: S1
- **Revenue beat budget.** Fees held it up. {tone: positive}

# Pillar MA
status: Ahead · count short
sources: S1, S2
figures: Finance reported
| Metric | Key | Oct | YTD |
|---|---|---|---|
| Acquired EBITDA | acquired_ebitda | $0.3M | $34.8M |
| Deals | deals_closed | 1 | 21 |
- **One close.** A tuck-in.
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
  sourceRef: "adi:doc",
  sourceCategory: "USER_REVIEWED_REPORT",
  sourceDocumentName: "Finance pack",
  revision: 1,
  ...overrides,
});

const state = (overrides: Partial<BriefState> = {}): BriefState => ({
  period: "2026-10",
  published: false,
  details: { preparedBy: "Strategy", dataAsOf: null, meetingDate: null },
  areas: [
    { id: "a-ma", code: "MA", kind: "VALUE_DRIVER" },
    { id: "a-guest", code: "GUEST", kind: "ENABLER" },
  ],
  soWhats: {},
  citations: {},
  statuses: {},
  sources: [],
  metrics: [
    { id: "k-ebitda", metricKey: "acquired_ebitda", name: "Acquired EBITDA closed", unit: "USD", displayFormat: "currency" },
    { id: "k-deals", metricKey: "deals_closed", name: "M&A deals closed", unit: "count", displayFormat: "number" },
  ],
  populations: [{ reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED", label: "Finance reported" }],
  observations: [],
  sourceFiles: ["review-sources/2026-10/pre-read.pdf"],
  appRefs: [],
  ...overrides,
});

const rules = (text: string, s: BriefState | null = state()) => planReviewBrief(text, s).diagnostics.filter((d) => d.severity === "error").map((d) => d.rule);

describe("planReviewBrief", () => {
  it("plans every change against an empty month", () => {
    const plan = planReviewBrief(BRIEF, state());
    expect(plan.ok).toBe(true);
    expect(plan.details).toEqual([{ field: "dataAsOf", before: null, after: "2026-11-16" }]);
    expect(plan.sections.map((s) => [s.scope, s.after.length, s.citationsAfter, s.changed])).toEqual([
      ["SUMMARY", 1, ["S1"], true],
      ["MA", 1, ["S1", "S2"], true],
    ]);
    expect(plan.statuses).toEqual([{ areaId: "a-ma", areaCode: "MA", before: null, after: "Ahead · count short" }]);
    expect(plan.sources.changed).toBe(true);
    expect(plan.counts).toEqual({ create: 4, revise: 0, unchanged: 0, conflict: 0 });
    expect(plan.figures[0]).toMatchObject({ metricKey: "acquired_ebitda", timeBasis: "MONTHLY", comparisonBasis: "ACTUAL", reportingScope: "USER_REVIEWED_REPORTED", value: "300000", action: "create" });
    expect(plan.empty).toBe(false);
  });

  it("leaves a figure alone when the stored one matches at the brief's precision", () => {
    const plan = planReviewBrief(BRIEF, state({ observations: [obs({ value: "34812345", timeBasis: "YTD" })] }));
    const ytd = plan.figures.find((f) => f.metricKey === "acquired_ebitda" && f.timeBasis === "YTD")!;
    expect(ytd.action).toBe("unchanged");
  });

  it("calls a different value from another document a conflict, and revises its own", () => {
    const conflict = planReviewBrief(BRIEF, state({ observations: [obs({ value: "500000" })] }));
    expect(conflict.figures.find((f) => f.action === "conflict")).toMatchObject({ id: "acquired_ebitda|MONTHLY|ACTUAL|USER_REVIEWED_REPORTED|REPORTED", existing: { value: "500000", source: "Finance pack", fromBrief: false } });
    expect(conflict.ok).toBe(true);
    const own = planReviewBrief(BRIEF, state({ observations: [obs({ value: "500000", sourceRef: "review-brief:2026-10" })] }));
    expect(own.figures.find((f) => f.timeBasis === "MONTHLY" && f.metricKey === "acquired_ebitda")!.action).toBe("revise");
  });

  it("ignores another population's and a superseded row", () => {
    const plan = planReviewBrief(BRIEF, state({ observations: [obs({ value: "9", reportingScope: "BASE_BUSINESS", entityScope: "BASE_BUSINESS" }), obs({ id: "o2", value: "9", publicationState: "SUPERSEDED" })] }));
    expect(plan.figures.find((f) => f.metricKey === "acquired_ebitda" && f.timeBasis === "MONTHLY")!.action).toBe("create");
  });

  it("is empty when everything already matches", () => {
    const first = planReviewBrief(BRIEF, state());
    const stored = state({
      details: { preparedBy: "Strategy", dataAsOf: "2026-11-16", meetingDate: null },
      soWhats: { SUMMARY: first.sections[0].after, MA: first.sections[1].after },
      citations: { SUMMARY: ["S1"], MA: ["S1", "S2"] },
      statuses: { "a-ma": "Ahead · count short" },
      sources: first.sources.after!,
      observations: [
        obs({ id: "1", value: "300000" }),
        obs({ id: "2", value: "34800000", timeBasis: "YTD" }),
        obs({ id: "3", kpiId: "k-deals", value: "1" }),
        obs({ id: "4", kpiId: "k-deals", value: "21", timeBasis: "YTD" }),
      ],
    });
    const plan = planReviewBrief(BRIEF, stored);
    expect(plan.empty).toBe(true);
    expect(plan.counts.unchanged).toBe(4);
  });

  it("keeps a file or link attached by an admin when the brief gives that source no location", () => {
    const NOTE_BRIEF = BRIEF.replace("- [S1] Finance pack\n  link: https://example.com/pack", "- [S1] Finance pack\n  note: location not given");
    const first = planReviewBrief(NOTE_BRIEF, state());
    const attached = first.sources.after!.map((s) => (s.key === "S1" ? { ...s, kind: "sharepoint", location: "https://contoso.sharepoint.com/pack.xlsx" } : s));
    const plan = planReviewBrief(NOTE_BRIEF, state({ sources: attached }));
    expect(plan.sources.after!.find((s) => s.key === "S1")).toMatchObject({ kind: "sharepoint", location: "https://contoso.sharepoint.com/pack.xlsx", title: "Finance pack" });
    expect(plan.sources.changed).toBe(false);
    // A brief that does give a location still wins.
    const relinked = planReviewBrief(BRIEF, state({ sources: attached }));
    expect(relinked.sources.after!.find((s) => s.key === "S1")).toMatchObject({ kind: "link", location: "https://example.com/pack" });
    expect(relinked.sources.changed).toBe(true);
  });

  it("refuses unknown areas, metrics, populations, units and missing files", () => {
    expect(rules(BRIEF.replace("# Pillar MA", "# Pillar NOPE"))).toContain("area-unknown");
    expect(rules(BRIEF.replace("# Pillar MA", "# Enabler MA"))).toContain("area-kind");
    expect(rules(BRIEF.replace("| deals_closed |", "| deals_open |"))).toContain("metric-unknown");
    expect(rules(BRIEF.replace("figures: Finance reported", "figures: Somewhere else"))).toContain("population-unknown");
    expect(rules(BRIEF.replace("| 1 | 21 |", "| $1 | 21 |"))).toContain("figure-unit");
    expect(rules(BRIEF.replace("| $0.3M |", "| 0.3 |"))).toContain("figure-unit");
    expect(rules(BRIEF, state({ sourceFiles: [] }))).toContain("source-file-missing");
    expect(rules(BRIEF.replace("link: https://example.com/pack", "app: import-run:nope"))).toContain("source-app-missing");
  });

  it("refuses a published month and a brief for another month", () => {
    expect(rules(BRIEF, state({ published: true }))).toContain("month-published");
    expect(rules(BRIEF, state({ period: "2026-09" }))).toContain("period-mismatch");
  });

  it("accepts a population written as its scope pair", () => {
    expect(planReviewBrief(BRIEF.replace("figures: Finance reported", "figures: USER_REVIEWED_REPORTED|REPORTED"), state()).ok).toBe(true);
  });

  it("changes its hash when the stored state or the brief changes", () => {
    const a = planReviewBrief(BRIEF, state()).planHash;
    expect(planReviewBrief(BRIEF, state()).planHash).toBe(a);
    expect(planReviewBrief(BRIEF, state({ observations: [obs({ value: "1" })] })).planHash).not.toBe(a);
    expect(planReviewBrief(`${BRIEF}\n`, state()).planHash).not.toBe(a);
  });
});

describe("matchesAtPrecision", () => {
  it("compares at the precision the brief writes", () => {
    const cell = (text: string, value: number, unit: "usd" | "percent" | "number" = "usd") => ({ text, parsed: { value, unit } });
    expect(matchesAtPrecision("34812345", cell("$34.8M", 34800000))).toBe(true);
    expect(matchesAtPrecision("34860000", cell("$34.8M", 34800000))).toBe(false);
    expect(matchesAtPrecision("12.43", cell("12.4%", 12.4, "percent"))).toBe(true);
    expect(matchesAtPrecision("3340", cell("3,340", 3340, "number"))).toBe(true);
    expect(matchesAtPrecision("n/a", cell("1", 1, "number"))).toBe(false);
    // Values stored as display text read the same as the brief's figure.
    expect(matchesAtPrecision("+0.8 pt", { text: "+0.8 pt", parsed: { value: 0.8, unit: "points" } })).toBe(true);
    expect(matchesAtPrecision("$34.8M", cell("$34.8M", 34800000))).toBe(true);
  });
});
