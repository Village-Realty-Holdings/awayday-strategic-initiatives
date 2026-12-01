import { describe, expect, it } from "vitest";
import { FY27_TARGET_CORRECTIONS, describeTargetCorrection, planTargetCorrections, type CurrentValue } from "./fy27-target-corrections";

const stored: CurrentValue[] = FY27_TARGET_CORRECTIONS.map((c, i) => ({ entity: c.entity, key: c.key, field: c.field, id: `id-${i}`, value: c.from }));

describe("FY27 target corrections", () => {
  it("plans every correction against the stored values", () => {
    const plan = planTargetCorrections(stored);
    expect(plan.drift).toEqual([]);
    expect(plan.changes).toHaveLength(FY27_TARGET_CORRECTIONS.length);
    const area = (code: string) => plan.changes.find((x) => x.correction.entity === "StrategicArea" && x.correction.key === code)?.correction.to;
    expect(area("M&A")).toBe("$33M acquired EBITDA in FY27, 1/3 via tuck-ins; $47M stretch");
    expect(area("GROW")).toMatch(/^22% gross unit adds in FY27/);
  });

  it("states GROW targets as counts, and M&A's budget as $33M", () => {
    const mapping = (key: string, field: string) => FY27_TARGET_CORRECTIONS.find((c) => c.entity === "KpiMeasureMapping" && c.key === key && c.field === field)?.to;
    expect(mapping("FY27:GROW", "targetBudget")).toBe(5000);
    expect(mapping("FY27:GROW", "targetStretch")).toBe(6800);
    expect(mapping("FY27:M&A", "targetBudget")).toBe(33000000);
  });

  it("refuses to overwrite a newer edit, is idempotent, and reports missing records", () => {
    const edited = stored.map((row, i) => (i === 0 ? { ...row, value: "Edited by an admin" } : row));
    const plan = planTargetCorrections(edited);
    expect(plan.drift).toEqual([{ correction: FY27_TARGET_CORRECTIONS[0], state: "unexpected", found: "Edited by an admin" }]);

    const applied = FY27_TARGET_CORRECTIONS.map((c, i) => ({ entity: c.entity, key: c.key, field: c.field, id: `id-${i}`, value: c.to }));
    expect(planTargetCorrections(applied).changes).toEqual([]);
    expect(new Set(planTargetCorrections(applied).drift.map((d) => d.state))).toEqual(new Set(["already-applied"]));
    expect(planTargetCorrections([]).drift.every((d) => d.state === "missing")).toBe(true);
  });

  it("compares numbers by value, so a stored float matches its integer target", () => {
    const rows = stored.map((row) => (typeof row.value === "number" ? { ...row, value: Number(row.value.toFixed(2)) } : row));
    expect(planTargetCorrections(rows).drift).toEqual([]);
  });

  it("describes each change for a dry run", () => {
    const text = describeTargetCorrection(planTargetCorrections(stored).changes[0]);
    expect(text).toContain("from: $26M total");
    expect(text).toContain("why:");
  });
});
