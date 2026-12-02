import { describe, expect, it } from "vitest";
import { readSnapshot } from "./charter-import-plan";
import { BASELINE_SET, describeBaseline, planBaseline, readBaselineRecord, type BaselineState } from "./plan-baseline";
import { replay } from "./plan-draft";

// Test fixtures only: neutral codes, not business data.
const at = new Date("2026-12-02T09:30:00Z");
const fields = (name: string) => ({ name, strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: null, valueWhenComplete: null, quantMetric: null, quantTarget: null, baseline: null, ebitdaValue: null, investmentCost: null, status: "ON_TRACK" });
const tables = { risks: [{ risk: "R", mitigation: null, owner: null }], dependencies: [], milestones: [{ title: "M", owner: null, dueAt: "2027-01-31" }] };

function state(over: Partial<BaselineState> = {}): BaselineState {
  return {
    plan: { id: "p1", code: "FY99" },
    releases: [],
    draft: null,
    rows: {
      sis: [
        { code: "FY99-SI-002", sourceKey: "k2", retiredAt: new Date("2026-11-24T00:00:00Z"), retiredReason: "Merged into FY99-SI-001", fields: fields("Two"), tables },
        { code: "FY99-SI-001", sourceKey: "k1", retiredAt: null, retiredReason: null, fields: fields("One"), tables },
      ],
      areas: [{ code: "ALPHA", fields: { kind: "VALUE_DRIVER", name: "Alpha", goal: null, kpiName: "Measure", kpiTarget: "10", owner: null, order: 1 } }],
      kpis: [{ metricKey: "FY99:ALPHA", fields: { name: "Measure", target: "12" } }],
    },
    latestCharterRun: { id: "run1", sourceFileName: "refresh.pdf", sourceRevision: "v1", createdAt: new Date("2026-10-27T00:00:00Z") },
    correctionsSince: ["set-a", "set-b"],
    ...over,
  };
}

describe("planBaseline", () => {
  it("snapshots the live rows as version 1, sorted, with counts and a note naming the last import and corrections", () => {
    const plan = planBaseline(state(), at);
    expect(plan.kind).toBe("create");
    if (plan.kind !== "create") return;
    expect(readSnapshot(plan.snapshot)).not.toBeNull();
    expect(plan.snapshot.version).toBe(2);
    expect(Object.keys(plan.snapshot.sis)).toEqual(["FY99-SI-001", "FY99-SI-002"]);
    expect(plan.snapshot.sis["FY99-SI-002"]).toMatchObject({ retiredAt: "2026-11-24", retiredReason: "Merged into FY99-SI-001", sourceKey: "k2" });
    expect(plan.snapshot.kpis["FY99:ALPHA"]).toEqual({ name: "Measure", target: "12" });
    expect(plan.counts).toEqual({ sis: 2, active: 1, retired: 1, areas: 1, kpis: 1, risks: 2, dependencies: 0, milestones: 2 });
    expect(plan.note).toContain("refresh.pdf (revision v1), run run1, 2026-10-27");
    expect(plan.note).toContain("Reviewed corrections since: set-a, set-b.");
    expect(plan.hash).toMatch(/^[0-9a-f]{64}$/);
    // The same rows hash the same, whatever order they were read in and whenever.
    const again = planBaseline(state({ rows: { ...state().rows, sis: [...state().rows.sis].reverse() } }), new Date());
    expect(again.kind === "create" && again.hash).toBe(plan.hash);
    // An empty draft on it replays to the same state.
    expect(replay(plan.snapshot, []).state).toEqual(plan.snapshot);
    expect(describeBaseline(plan)).toContain(`--apply --expect ${plan.hash.slice(0, 12)}`);
  });

  it("does nothing when version 1 and its draft exist, and refuses anything half done", () => {
    expect(planBaseline(state({ releases: [{ id: "r1", number: 1, kind: "BASELINE" }], draft: { id: "d1", baseReleaseId: "r1" } }), at)).toEqual({ kind: "done", releaseId: "r1", draftId: "d1" });
    expect(planBaseline(state({ releases: [{ id: "r1", number: 1, kind: "BASELINE" }] }), at).kind).toBe("refuse");
    expect(planBaseline(state({ draft: { id: "d1", baseReleaseId: null } }), at).kind).toBe("refuse");
    expect(planBaseline(state({ plan: null }), at).kind).toBe("refuse");
    expect(planBaseline(state({ rows: { sis: [], areas: [], kpis: [] } }), at).kind).toBe("refuse");
    expect(describeBaseline({ kind: "refuse", reason: "x" })).toBe("Refusing: x");
  });

  it("says when there is no import or correction to name", () => {
    const plan = planBaseline(state({ latestCharterRun: null, correctionsSince: [] }), at);
    expect(plan.kind === "create" && plan.note).toContain("No charter import recorded. No reviewed corrections audited since.");
  });
});

describe("readBaselineRecord", () => {
  it("accepts only a complete record from this backfill", () => {
    const ok = { version: 1, set: BASELINE_SET, capturedAt: "x", planCode: "FY99", releaseId: "r", draftId: "d", snapshotHash: "h" };
    expect(readBaselineRecord(ok)).toEqual(ok);
    expect(readBaselineRecord({ ...ok, set: "other" })).toMatch(/not a version 1/);
    expect(readBaselineRecord({ ...ok, draftId: "" })).toMatch(/draftId is missing/);
    expect(readBaselineRecord(null)).toMatch(/not a version 1/);
  });
});
