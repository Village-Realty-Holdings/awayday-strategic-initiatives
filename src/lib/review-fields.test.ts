import { describe, expect, it } from "vitest";
import { buildFieldRows, fieldCounts, focusByScope, planForFields, priorityProposals, reopenedFields, sameValue, SI_APP, singleSourceProposals, sourceFocus, type AppFigure, type VersionPlan } from "./review-fields";
import type { BriefPlan, BriefState, PlannedFigure } from "./review-brief-plan";

const state = {
  period: "2026-10",
  published: false,
  details: { preparedBy: "Strategy", dataAsOf: null, meetingDate: null },
  areas: [{ id: "a1", code: "M&A", kind: "VALUE_DRIVER" }],
  soWhats: { SUMMARY: [{ headline: "Old", body: null, tone: null }] },
  citations: {},
  statuses: {},
  sources: [],
  metrics: [{ id: "k1", metricKey: "noi", name: "Shop NOI", unit: "USD", displayFormat: "currency_m" }],
  populations: [],
  observations: [],
  sourceFiles: [],
  appRefs: [],
} as unknown as BriefState;

const figure = (text: string, action: PlannedFigure["action"]): PlannedFigure =>
  ({ id: "noi|MONTHLY", metricKey: "noi", kpiId: "k1", label: "Shop NOI", section: "Summary", line: 9, population: "Base Business", column: "Oct", text, value: text, action, existing: { id: "o1", value: "3800000", source: "Finance pack", fromBrief: false } }) as PlannedFigure;
const plan = (headline: string, fig: PlannedFigure): BriefPlan =>
  ({
    ok: true,
    period: "2026-10",
    diagnostics: [],
    details: [],
    sections: [{ scope: "SUMMARY", heading: "Summary", line: 5, before: [{ headline: "Old", body: null, tone: null }], after: [{ headline, body: null, tone: null }], citationsBefore: ["S1"], citationsAfter: ["S9"], changed: headline !== "Old" }],
    statuses: [],
    sources: { changed: true, before: [], after: [] },
    figures: [fig],
    counts: { create: 0, revise: 0, unchanged: 0, conflict: 1 },
    empty: false,
    planHash: "h",
  }) as BriefPlan;
const version = (id: string, headline: string, fig: PlannedFigure, createdAt = new Date("2026-11-30"), priority = 1): VersionPlan => ({
  versionId: id,
  sourceId: `s-${id}`,
  title: `Source ${id}`,
  priority,
  version: 1,
  fileName: `${id}.html`,
  values: "---\nperiod: 2026-10\nprepared_by: Strategy\n---\n",
  createdAt,
  plan: plan(headline, fig),
});

describe("review fields from submitted sources", () => {
  it("lists each field with the stored value (formatted) and one candidate per source; nothing is decided by itself", () => {
    const rows = buildFieldRows(state, [version("a", "Old", figure("$3.8M", "unchanged"))], []);
    const noi = rows.find((r) => r.key === "figure:noi|MONTHLY")!;
    expect(noi).toMatchObject({ current: "$3.8M", currentSource: "Finance pack", state: "waiting" });
    expect(noi.candidates[0]).toMatchObject({ display: "$3.8M", sameAsCurrent: true });
    expect(rows.find((r) => r.key === "detail:preparedBy")).toMatchObject({ current: "Strategy", state: "waiting" });
    expect(fieldCounts(rows)).toMatchObject({ decided: 0, conflict: 0 });
  });

  it("marks a conflict when sources disagree, and reopens a decided field when a later source states another value", () => {
    const a = version("a", "Old", figure("$3.8M", "unchanged"));
    const b = version("b", "New", figure("$3.9M", "conflict"), new Date("2026-12-01"));
    expect(buildFieldRows(state, [a, b], []).find((r) => r.key === "figure:noi|MONTHLY")!.state).toBe("conflict");
    const decided = { field: "figure:noi|MONTHLY", versionId: "a", value: "$3.8M", decidedBy: "Ada", decidedAt: new Date("2026-11-30T12:00:00Z") };
    expect(buildFieldRows(state, [a], [decided]).find((r) => r.key === decided.field)!.state).toBe("decided");
    expect(buildFieldRows(state, [a, b], [decided]).find((r) => r.key === decided.field)!.state).toBe("conflict");
    expect(buildFieldRows(state, [a, b], [{ ...decided, decidedAt: new Date("2026-12-02") }]).find((r) => r.key === decided.field)!.state).toBe("decided");
  });

  it("restricts a plan to the chosen fields: other sections stay as stored, sources and citations are never rewritten", () => {
    const p = plan("New", figure("$3.9M", "conflict"));
    const onlyFigure = planForFields(p, new Set(["figure:noi|MONTHLY"]), "---\nperiod: 2026-10\n---\n", state);
    expect(onlyFigure.sections[0]).toMatchObject({ changed: false, after: [{ headline: "Old" }] });
    expect(onlyFigure.figures).toHaveLength(1);
    expect(onlyFigure.sources.changed).toBe(false);
    const onlySection = planForFields(p, new Set(["section:SUMMARY"]), "---\nperiod: 2026-10\n---\n", state);
    expect(onlySection.figures).toHaveLength(0);
    expect(onlySection.sections[0]).toMatchObject({ changed: true, after: [{ headline: "New" }], citationsAfter: ["S1"] });
  });

  it("focuses one source: fields the review uses it for, fields it could switch, and fields where it agrees; each with its section", () => {
    const a = version("a", "Old", figure("$3.8M", "unchanged"));
    const b = version("b", "New", figure("$3.9M", "conflict"), new Date("2026-12-01"));
    const decidedA = { field: "figure:noi|MONTHLY", versionId: "a", value: "$3.8M", decidedBy: "Ada", decidedAt: new Date("2026-12-02") };
    const rows = buildFieldRows(state, [a, b], [decidedA]);
    expect(rows.find((r) => r.key === "figure:noi|MONTHLY")!.scope).toBe("SUMMARY");
    expect(rows.find((r) => r.key === "detail:preparedBy")!.scope).toBe("DETAILS");

    const fa = sourceFocus(rows, "a");
    expect(fa.using.map((i) => i.field)).toEqual(["figure:noi|MONTHLY"]);
    expect(fa.same.map((i) => i.field)).toEqual(expect.arrayContaining(["detail:preparedBy", "section:SUMMARY"]));
    expect(fa.other).toEqual([]);

    const fb = sourceFocus(rows, "b");
    const noi = fb.other.find((i) => i.field === "figure:noi|MONTHLY")!;
    expect(noi).toMatchObject({ value: "$3.9M", current: "$3.8M", usedFrom: { versionId: "a", title: "Source a" }, scope: "SUMMARY" });
    // b's summary so-whats differ from the stored ones, so they can be switched too.
    expect(fb.other.map((i) => i.field)).toContain("section:SUMMARY");
    expect(focusByScope(fb).SUMMARY).toEqual({ using: 0, other: 2, same: 0, empty: 0 });
    // Where b agrees with the value chosen from a, it is "same", not "can switch".
    expect(fb.same.map((i) => i.field)).toContain("detail:preparedBy");
    const decidedPrep = { field: "detail:preparedBy", versionId: "a", value: "Strategy", decidedBy: "Ada", decidedAt: new Date("2026-12-02") };
    expect(sourceFocus(buildFieldRows(state, [a, b], [decidedA, decidedPrep]), "b").same.map((i) => i.field)).toContain("detail:preparedBy");
    // A version that states nothing for a field doesn't list it.
    expect(sourceFocus(rows, "zzz")).toEqual({ using: [], other: [], same: [], empty: [] });
  });

  it("puts fields the review has no value for in their own group", () => {
    const newFigure = { ...figure("$1.2M", "create"), existing: null } as PlannedFigure;
    const a = version("a", "Old", newFigure);
    const rows = buildFieldRows(state, [a], []);
    const fa = sourceFocus(rows, "a");
    expect(fa.empty.map((i) => i.field)).toEqual(["figure:noi|MONTHLY"]);
    expect(fa.other).toEqual([]);
    expect(focusByScope(fa).SUMMARY).toMatchObject({ empty: 1 });
    // Once chosen, it is "using", not "empty".
    const decided = { field: "figure:noi|MONTHLY", versionId: "a", value: "$1.2M", decidedBy: "Ada", decidedAt: new Date("2026-12-02") };
    expect(sourceFocus(buildFieldRows(state, [a], [decided]), "a").using.map((i) => i.field)).toContain("figure:noi|MONTHLY");
  });

  it("leaves fields only one source states waiting, and lists them for the single-source bulk accept", () => {
    const one = version("one", "Only view", figure("$3.9M", "conflict"));
    const rows = buildFieldRows(state, [one], []);
    const noi = rows.find((r) => r.key === "figure:noi|MONTHLY")!;
    // Nothing is decided by itself: the field waits for "Use this".
    expect(noi.decision).toBeNull();
    expect(noi.state).toBe("waiting");
    const single = singleSourceProposals(rows);
    expect(single).toContainEqual({ field: "figure:noi|MONTHLY", versionId: "one", empty: false });
    // A value the review already shows is not proposed; a second source makes it a priority question instead.
    expect(single.map((p) => p.field)).not.toContain("detail:preparedBy");
    const two = version("two", "Other view", figure("$3.7M", "conflict"), new Date("2026-11-20"), 2);
    expect(singleSourceProposals(buildFieldRows(state, [one, two], [])).map((p) => p.field)).not.toContain("figure:noi|MONTHLY");
    // Chosen fields are no longer offered.
    const decided = { field: "figure:noi|MONTHLY", versionId: "one", value: "$3.9M", decidedBy: "Ada", decidedAt: new Date("2026-12-02") };
    expect(singleSourceProposals(buildFieldRows(state, [one], [decided])).map((p) => p.field)).not.toContain("figure:noi|MONTHLY");
  });

  it("proposes each field from the highest-ranked source (ties: the newest); decided fields are left to the admin", () => {
    const fin = version("fin", "Finance view", figure("$3.9M", "conflict"), new Date("2026-11-01"), 1);
    const alex = version("alex", "Alex view", figure("$3.7M", "conflict"), new Date("2026-11-20"), 2);
    const rows = buildFieldRows(state, [alex, fin], []);
    const noi = rows.find((r) => r.key === "figure:noi|MONTHLY")!;
    expect(noi.pick?.versionId).toBe("fin");
    expect(noi.contested).toBe(true);
    const proposals = priorityProposals(rows);
    expect(proposals).toContainEqual({ field: "figure:noi|MONTHLY", versionId: "fin", contested: true, empty: false });
    // A source that already agrees with the review proposes nothing (preparedBy is "Strategy" in both).
    expect(proposals.map((p) => p.field)).not.toContain("detail:preparedBy");
    // SI App ranked first wins figures it states.
    const app: AppFigure = { factId: "noi|MONTHLY", observationId: "o1", kpiId: "k1", raw: "3800000", document: "Flash", at: new Date("2026-11-15"), approved: true };
    const withApp = buildFieldRows(state, [alex, fin], [], [app], 0).find((r) => r.key === "figure:noi|MONTHLY")!;
    expect(withApp.pick?.versionId).toBe(SI_APP);
    expect(priorityProposals([withApp])).toEqual([]);
    // Once decided, priority leaves it alone; a newer disagreeing source reopens it for the admin.
    const decided = { field: "figure:noi|MONTHLY", versionId: "fin", value: "$3.9M", decidedBy: "Ada", decidedAt: new Date("2026-11-10") };
    const after = buildFieldRows(state, [alex, fin], [decided]);
    expect(priorityProposals(after).map((p) => p.field)).not.toContain("figure:noi|MONTHLY");
    expect(reopenedFields(after).map((r) => r.key)).toEqual(["figure:noi|MONTHLY"]);
  });

  it("adds SI App (the automatic figure) as a candidate, compared at the precision the file states", () => {
    const appFig = (raw: string, at = new Date("2026-11-15"), approved = true): AppFigure => ({ factId: "noi|MONTHLY", observationId: "o1", kpiId: "k1", raw, document: "Flash P&L", at, approved });
    const a = version("a", "Old", figure("$3.8M", "unchanged"));
    // 3,812,000 reads as $3.8M at the file's precision: no conflict.
    let noi = buildFieldRows(state, [a], [], [appFig("3812000")]).find((r) => r.key === "figure:noi|MONTHLY")!;
    expect(noi.candidates[0]).toMatchObject({ versionId: SI_APP, title: "SI App", display: "$3.8M", where: "Flash P&L" });
    expect(noi.state).toBe("waiting");
    // 3,950,000 does not: SI App and the file disagree.
    noi = buildFieldRows(state, [a], [], [appFig("3950000")]).find((r) => r.key === "figure:noi|MONTHLY")!;
    expect(noi.state).toBe("conflict");
    // SI App is "using" before any choice when its figure is the approved one.
    expect(sourceFocus(buildFieldRows(state, [a], [], [appFig("3812000")]), SI_APP).using.map((i) => i.field)).toEqual(["figure:noi|MONTHLY"]);
    // A decision for SI App stores no version; a newer automatic load that differs reopens it.
    const decided = { field: "figure:noi|MONTHLY", versionId: null, value: "$3.8M", decidedBy: "Ada", decidedAt: new Date("2026-11-20") };
    expect(buildFieldRows(state, [a], [decided], [appFig("3812000")]).find((r) => r.key === decided.field)!.state).toBe("decided");
    expect(buildFieldRows(state, [a], [decided], [appFig("4100000", new Date("2026-11-25"))]).find((r) => r.key === decided.field)!.state).toBe("conflict");
  });

  it("compares values: as written, or figures at the coarser precision", () => {
    expect(sameValue({ display: "Ahead", raw: null }, { display: "Ahead", raw: null })).toBe(true);
    expect(sameValue({ display: "$3.8M", raw: "3800000" }, { display: "$3,812,000", raw: "3812000" })).toBe(true);
    expect(sameValue({ display: "$3.8M", raw: "3800000" }, { display: "$3.9M", raw: "3900000" })).toBe(false);
    expect(sameValue({ display: "Ahead", raw: null }, { display: "Behind", raw: null })).toBe(false);
  });
});
