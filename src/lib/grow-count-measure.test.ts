import { describe, expect, it } from "vitest";
import { GROW_METRIC_KEY, growRevertDrift, planGrowCount, type GrowState } from "./grow-count-measure";
import { metricKind } from "./review-format";

const percent: GrowState = { id: "k1", metricKey: GROW_METRIC_KEY, unit: "percent", displayFormat: "percent", mapping: { id: "m1", displayFormat: "percent" } };

describe("planGrowCount", () => {
  it("makes FY27:GROW a count on the definition and its mapping, and nothing else", () => {
    const plan = planGrowCount(percent);
    expect(plan.state).toBe("ready");
    expect(plan.writes).toEqual([
      { kind: "definition", id: "k1", before: { unit: "percent", displayFormat: "percent" }, after: { unit: "units", displayFormat: "number" } },
      { kind: "mapping", id: "m1", before: { displayFormat: "percent" }, after: { displayFormat: "number" } },
    ]);
    // Only unit and display format are written: no key, name, target, active flag or observation.
    for (const write of plan.writes) expect(Object.keys(write.after).sort()).toEqual(write.kind === "definition" ? ["displayFormat", "unit"] : ["displayFormat"]);
  });

  it("reads as a count afterwards, so a brief can state 3,340 for it", () => {
    expect(metricKind({ name: "Gross unit adds", unit: "percent", displayFormat: "percent" })).toBe("percent");
    expect(metricKind({ name: "Gross unit adds", unit: "units", displayFormat: "number" })).toBe("count");
  });

  it("is a no-op once applied, and works without a mapping", () => {
    expect(planGrowCount({ ...percent, unit: "units", displayFormat: "number", mapping: { id: "m1", displayFormat: "number" } })).toMatchObject({ state: "already-applied", writes: [] });
    expect(planGrowCount({ ...percent, mapping: null }).writes.map((w) => w.kind)).toEqual(["definition"]);
  });

  it("refuses when the definition is missing or holds something it did not expect", () => {
    expect(planGrowCount(null).state).toBe("missing");
    expect(planGrowCount({ ...percent, metricKey: "FY27:M&A" }).state).toBe("missing");
    expect(planGrowCount({ ...percent, unit: "currency" })).toMatchObject({ state: "drifted", writes: [] });
    expect(planGrowCount({ ...percent, mapping: { id: "m1", displayFormat: "currency" } })).toMatchObject({ state: "drifted", writes: [] });
  });
});

describe("growRevertDrift", () => {
  const writes = planGrowCount(percent).writes;
  const applied: GrowState = { ...percent, unit: "units", displayFormat: "number", mapping: { id: "m1", displayFormat: "number" } };

  it("allows a revert only while every record holds what the correction wrote", () => {
    expect(growRevertDrift(applied, writes)).toEqual([]);
  });

  it("refuses when a record was edited since, moved, or is gone", () => {
    expect(growRevertDrift({ ...applied, displayFormat: "percent" }, writes)).toHaveLength(1);
    expect(growRevertDrift({ ...applied, mapping: { id: "m1", displayFormat: "currency" } }, writes)).toHaveLength(1);
    expect(growRevertDrift({ ...applied, mapping: null }, writes)).toHaveLength(1);
    expect(growRevertDrift({ ...applied, id: "other" }, writes)).toHaveLength(1);
    expect(growRevertDrift(null, writes)).toEqual([`${GROW_METRIC_KEY} is missing.`]);
  });
});
