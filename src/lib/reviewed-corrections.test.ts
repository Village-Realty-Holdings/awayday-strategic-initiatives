import { describe, expect, it } from "vitest";
import { DECK_REVIEW_PILLAR_CORRECTIONS } from "./deck-review-pillars-2026-12";
import { GUEST_REVIEW_MEASURE_CORRECTIONS } from "./guest-review-measure-2026-12";
import { goalQuantityFor, metricKind, parseTargetMarkers, primaryGoalMarker, quantityOfKind, ratingKind } from "./review-format";
import { plainNumberRag, statusGap } from "./kpi-measure-mapping";
import { blockingDrift, describeChange, describeDrift, planCorrections, type Correction, type StoredState } from "./reviewed-corrections";

const guestTarget = "75% target; 80% stretch";
const guestName = "Guest satisfaction score";

/** The stored state the corrections were written against (local, 2026-12-01). */
function before(): StoredState {
  const areas = ["TECH", "TALENT", "FINANCE", "MARKETING", "GUEST", "M&A", "GROW", "RETENTION", "TREVPAR", "MARGIN"].map((code) => ({ id: `area-${code}`, code, goal: null, owner: null, kpiName: null, kpiTarget: null }));
  for (const c of DECK_REVIEW_PILLAR_CORRECTIONS) if (c.kind === "field" && c.entity === "StrategicArea") Object.assign(areas.find((a) => a.code === c.key)!, { [c.field]: c.from });
  Object.assign(areas.find((a) => a.code === "GUEST")!, { kpiName: guestName, kpiTarget: guestTarget });
  return {
    areas,
    definitions: [
      { id: "def-fy27-guest", metricKey: "FY27:GUEST", name: guestName, target: guestTarget, areaCode: "GUEST" },
      { id: "def-guest-score", metricKey: "user_review:guest_review_score", name: "Average Guest Review Score (DOMO)", target: null, areaCode: null },
      { id: "def-churn", metricKey: "user_review:annualized_unit_churn", name: "Owner unit churn", target: "2026 goal <12%", areaCode: "RETENTION" },
    ],
    mappings: [
      { id: "map-churn", metricKey: "user_review:annualized_unit_churn", areaCode: "RETENTION", active: true, calculation: "DIRECT", inputMetricKey: null, denominatorMetricKey: null, timeBasis: "YTD", displayFormat: "percent", higherIsBetter: false, targetBudget: null, targetStretch: null },
    ],
  };
}

/** The state after writing a plan's changes, as the runner would. */
function after(state: StoredState, corrections: readonly Correction[]): StoredState {
  const next: StoredState = structuredClone(state);
  for (const { correction: c, id } of planCorrections(state, corrections).changes) {
    if (c.kind === "mapping") next.mappings.push({ id: `map-${id}`, metricKey: c.key, areaCode: c.area, active: true, inputMetricKey: null, denominatorMetricKey: null, ...c.to });
    else if (c.entity === "StrategicArea") Object.assign(next.areas.find((a) => a.id === id)!, { [c.field]: c.to });
    else {
      const d = next.definitions.find((x) => x.id === id)!;
      if (c.field === "strategicArea") d.areaCode = c.to;
      else Object.assign(d, { [c.field]: c.to });
    }
  }
  for (const m of next.mappings) m.areaCode = next.definitions.find((d) => d.metricKey === m.metricKey)?.areaCode ?? m.areaCode;
  return next;
}

describe("Guest review score as Guest Experience's measure", () => {
  it("plans every change against the stored values, and none after it ran", () => {
    const plan = planCorrections(before(), GUEST_REVIEW_MEASURE_CORRECTIONS);
    expect(plan.drift).toEqual([]);
    expect(plan.changes).toHaveLength(GUEST_REVIEW_MEASURE_CORRECTIONS.length);
    const again = planCorrections(after(before(), GUEST_REVIEW_MEASURE_CORRECTIONS), GUEST_REVIEW_MEASURE_CORRECTIONS);
    expect(again.changes).toEqual([]);
    expect(blockingDrift(again)).toEqual([]);
  });

  it("states the October page's figures: 2026 goal 4.65, FY27 4.65, stretch 4.70", () => {
    const mapping = GUEST_REVIEW_MEASURE_CORRECTIONS.find((c) => c.kind === "mapping");
    expect(mapping?.kind === "mapping" && mapping.to).toEqual({ calculation: "DIRECT", timeBasis: "YTD", displayFormat: "number", higherIsBetter: true, targetBudget: 4.65, targetStretch: 4.7 });
    const area = GUEST_REVIEW_MEASURE_CORRECTIONS.find((c) => c.kind === "field" && c.entity === "StrategicArea" && c.field === "kpiTarget");
    expect(area?.kind === "field" && area.to).toMatch(/^4\.65 average guest review score in FY27.*4\.70 stretch/);
  });

  it("writes a goal line the review reads as a 2026 goal of 4.65; a plain-number measure is shown, never rated", () => {
    const line = GUEST_REVIEW_MEASURE_CORRECTIONS.find((c) => c.kind === "field" && c.key === "user_review:guest_review_score" && c.field === "target");
    const target = line?.kind === "field" ? line.to : null;
    expect(primaryGoalMarker(parseTargetMarkers(target))).toMatchObject({ value: 4.65, reference: "2026" });
    // The review compares only figures of a known quantity, and a review score is
    // a bare number: the goal is displayed, the status stays neutral.
    const kind = metricKind({ name: "Average Guest Review Score (DOMO)", unit: "number", displayFormat: "number" });
    expect(kind).toBe("number");
    expect(primaryGoalMarker(parseTargetMarkers(target), kind)).toBeNull();
  });

  it("rates Guest against its 2026 goal once the mapping states its own FY27 budget and stretch", () => {
    const line = GUEST_REVIEW_MEASURE_CORRECTIONS.find((c) => c.kind === "field" && c.key === "user_review:guest_review_score" && c.field === "target");
    const target = line?.kind === "field" ? line.to : null;
    const mapping = GUEST_REVIEW_MEASURE_CORRECTIONS.find((c) => c.kind === "mapping");
    const to = mapping?.kind === "mapping" ? mapping.to : null;
    if (!to) throw new Error("no Guest mapping");
    const kind = ratingKind(metricKind({ name: "Average Guest Review Score (DOMO)", unit: "number", displayFormat: "number" }), to);
    const goal = primaryGoalMarker(parseTargetMarkers(target), kind);
    expect(goal).toMatchObject({ value: 4.65, reference: "2026" });
    const measuredIn = quantityOfKind(kind);
    const ref = { value: goal!.value, label: "2026 goal", quantity: goalQuantityFor(goal!.unit, measuredIn) };
    const rated = { ...to, timeBasis: "YTD" };
    // YTD 4.65 meets the 4.65 budget: on track. October's 4.64 is within one
    // budget-to-stretch gap below it: at risk, which the review shows as Behind.
    expect(statusGap(4.65, rated, "VALID", ref, measuredIn)).toBeNull();
    expect(plainNumberRag(4.65, rated, "VALID", ref, measuredIn)).toBe("AMBER");
    expect(plainNumberRag(4.64, rated, "VALID", ref, measuredIn)).toBe("RED");
  });

  it("refuses to create a second active measure on Guest, or to overwrite an edited line", () => {
    const rival = before();
    rival.mappings.push({ ...rival.mappings[0], id: "map-fy27-guest", metricKey: "FY27:GUEST", areaCode: "GUEST" });
    const plan = planCorrections(rival, GUEST_REVIEW_MEASURE_CORRECTIONS);
    expect(plan.drift.map((d) => d.state)).toEqual(["area-has-primary"]);
    expect(describeDrift(plan.drift[0])).toMatch(/AREA ALREADY HAS AN ACTIVE MEASURE/);

    const edited = before();
    edited.areas.find((a) => a.code === "GUEST")!.kpiTarget = "Edited by an admin";
    expect(blockingDrift(planCorrections(edited, GUEST_REVIEW_MEASURE_CORRECTIONS))).toEqual([
      expect.objectContaining({ state: "unexpected", found: "Edited by an admin" }),
    ]);
  });

  it("reports a different existing mapping as drift, and missing records as missing", () => {
    const own = before();
    own.mappings.push({ ...own.mappings[0], id: "map-x", metricKey: "user_review:guest_review_score", areaCode: null, timeBasis: "MONTHLY", higherIsBetter: true });
    expect(planCorrections(own, GUEST_REVIEW_MEASURE_CORRECTIONS).drift.map((d) => d.state)).toEqual(["unexpected"]);
    const empty = planCorrections({ areas: [], definitions: [], mappings: [] }, GUEST_REVIEW_MEASURE_CORRECTIONS);
    expect(empty.drift.every((d) => d.state === "missing")).toBe(true);
  });
});

describe("Pillar objectives and owners from the v3 deck", () => {
  it("changes nine objectives and five owner lists, each from its stored value", () => {
    const plan = planCorrections(before(), DECK_REVIEW_PILLAR_CORRECTIONS);
    expect(plan.drift).toEqual([]);
    const fields = plan.changes.map((c) => (c.correction.kind === "field" ? c.correction.field : ""));
    expect(fields.filter((f) => f === "goal")).toHaveLength(9);
    expect(fields.filter((f) => f === "owner")).toHaveLength(5);
    expect(planCorrections(after(before(), DECK_REVIEW_PILLAR_CORRECTIONS), DECK_REVIEW_PILLAR_CORRECTIONS).changes).toEqual([]);
  });

  it("replaces the TRevPAR objective with the deck's, and leaves Guest's owners alone", () => {
    const trevpar = DECK_REVIEW_PILLAR_CORRECTIONS.find((c) => c.key === "TREVPAR" && c.kind === "field" && c.field === "goal");
    expect(trevpar?.kind === "field" && trevpar.from).toMatch(/^Beat the market on TRevPAR: deliver 5% YoY growth/);
    expect(trevpar?.kind === "field" && trevpar.to).toBe("Right rates at the right time, in every booking window and stay policy, delivered by best-in-class RMs with enhanced AI tools.");
    expect(DECK_REVIEW_PILLAR_CORRECTIONS.some((c) => c.key === "GUEST")).toBe(false);
    expect(describeChange(planCorrections(before(), DECK_REVIEW_PILLAR_CORRECTIONS).changes[0])).toMatch(/slide 6/);
  });
});
