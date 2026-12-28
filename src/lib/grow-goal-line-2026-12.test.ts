import { describe, expect, it } from "vitest";
import { GROW_GOAL_LINE_CORRECTIONS } from "./grow-goal-line-2026-12";
import { mappingRag, statusGap } from "./kpi-measure-mapping";
import { OCTOBER_GOAL_LINES } from "./october-goal-lines";
import { blockingDrift, planCorrections, type StoredState } from "./reviewed-corrections";
import { goalQuantityFor, metricKind, parseTargetMarkers, primaryGoalMarker, quantityOfKind } from "./review-format";

const KEY = "user_review:bd_unit_adds";
const [line] = GROW_GOAL_LINE_CORRECTIONS;
const from = line.kind === "field" ? line.from : null;
const to = line.kind === "field" ? line.to : null;
const stored = (target: string | null): StoredState => ({ areas: [], mappings: [], definitions: [{ id: "def-bd", metricKey: KEY, name: "BD Unit Adds (BD Master)", target, areaCode: "GROW" }] });

describe("Grow New Units' goal line", () => {
  it("replaces exactly the October line, once, and never a newer edit", () => {
    expect(from).toBe(OCTOBER_GOAL_LINES.find((l) => l.metricKey === KEY)?.to);
    expect(planCorrections(stored(from), GROW_GOAL_LINE_CORRECTIONS).changes).toHaveLength(1);
    const again = planCorrections(stored(to), GROW_GOAL_LINE_CORRECTIONS);
    expect(again.changes).toEqual([]);
    expect(blockingDrift(again)).toEqual([]);
    expect(blockingDrift(planCorrections(stored("Edited by an admin"), GROW_GOAL_LINE_CORRECTIONS))).toHaveLength(1);
  });

  it("is read as a 2026 goal of 3,148 units, with the FY27 percentages beside it", () => {
    const markers = parseTargetMarkers(to);
    expect(primaryGoalMarker(markers, "count")).toMatchObject({ value: 3148, reference: "2026", unit: "count" });
    expect(markers.map((m) => [m.style, m.value, m.unit])).toEqual([["goal", 3148, "count"], ["budget", 22, "percent"], ["stretch", 30, "percent"]]);
  });

  it("rates November as ahead of the year's goal and October as on track; a 2027 month has no goal in units to rate against", () => {
    const kind = metricKind({ name: "BD Unit Adds (BD Master)", unit: "count", displayFormat: "number" });
    const measuredIn = quantityOfKind(kind);
    const goal = primaryGoalMarker(parseTargetMarkers(to), kind)!;
    const ref = { value: goal.value, label: "2026 goal", quantity: goalQuantityFor(goal.unit, measuredIn) };
    const mapping = { higherIsBetter: true, timeBasis: "YTD", displayFormat: "number", targetBudget: null };
    expect(statusGap(3642, mapping, "VALID", ref, measuredIn)).toBeNull();
    expect(mappingRag(3642, mapping, "VALID", ref, measuredIn)).toBe("GREEN");
    // October's 3,340 is 6% over: within the 10% band, so on track unless a status is approved.
    expect(mappingRag(3340, mapping, "VALID", ref, measuredIn)).toBe("AMBER");
    expect(primaryGoalMarker(parseTargetMarkers(to), kind, "FY27")).toBeNull();
  });
});
