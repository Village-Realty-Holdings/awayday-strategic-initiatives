import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import type { ImportSnapshot } from "./charter-import-plan";
import { charterHistory, readCounts, snapshotView } from "./plan-versions";

// Test fixtures only: neutral codes, not business data.
describe("plan versions", () => {
  it("lists charter imports only, marking the ones that kept a snapshot", () => {
    const at = new Date("2026-10-27T00:00:00Z");
    const runs = [
      { id: "a", sourceFileName: "brief.md", sourceRevision: null, createdAt: at, createdBy: null, summary: { kind: "review-brief" } },
      { id: "b", sourceFileName: "refresh.pdf", sourceRevision: "v1", createdAt: at, createdBy: "cli", summary: { counts: {} } },
      { id: "c", sourceFileName: "export.json", sourceRevision: "r2", createdAt: at, createdBy: null, summary: { snapshot: { version: 1, sis: {}, areas: {}, kpis: {} } } },
    ];
    expect(charterHistory(runs).map((r) => [r.id, r.hasSnapshot])).toEqual([
      ["b", false],
      ["c", true],
    ]);
  });

  it("reads numeric counts only", () => {
    expect(readCounts({ sis: 2, x: "3", y: Infinity })).toEqual({ sis: 2 });
    expect(readCounts([1])).toBeNull();
    expect(readCounts(null)).toBeNull();
  });

  it("groups a snapshot by pillar in order, SIs with no known pillar last", () => {
    const si = (name: string, area: string | null) => ({
      fields: { name, strategicArea: area, teamLead: "Lee", secondaryLead: null, valueWhenComplete: null, quantMetric: null, quantTarget: null, baseline: null, ebitdaValue: null, investmentCost: null, status: null },
      // Keys in another order, as stored JSON gives them back.
      tables: { risks: [{ owner: "O", risk: "R", mitigation: "M" }], dependencies: [{ byWhen: null, owner: "F", title: "Need", dueAt: "2027-03-31" }], milestones: [{ dueAt: null, title: "Ms", owner: null }] },
      retiredAt: name === "Two" ? "2026-11-24" : null,
      retiredReason: name === "Two" ? "Merged" : null,
    });
    const snapshot: ImportSnapshot = {
      version: 2,
      sis: { "SI-1": si("One", "BETA"), "SI-2": si("Two", "ALPHA"), "SI-3": si("Three", "GONE") },
      areas: { BETA: { name: "Beta", order: 2, goal: "G" }, ALPHA: { name: "Alpha", order: 1, goal: null } },
      kpis: { "FY99:ALPHA": { name: "Measure", target: "10" } },
    };
    const view = snapshotView(snapshot, "FY99", ["teamLead"], ["goal"]);
    expect(view.map((a) => [a.code, a.sis.map((s) => s.code)])).toEqual([
      ["ALPHA", ["SI-2"]],
      ["BETA", ["SI-1"]],
      ["", ["SI-3"]],
    ]);
    expect(view[0].kpi).toEqual({ name: "Measure", target: "10" });
    expect(view[0].sis[0]).toMatchObject({ retired: "2026-11-24 · Merged", fields: [{ field: "teamLead", value: "Lee" }] });
    expect(view[1].sis[0].tables).toEqual([
      { table: "risks", rows: ["R · Mitigation: M · Owner: O"] },
      { table: "dependencies", rows: ["Need · From: F · By: 2027-03-31"] },
      { table: "milestones", rows: ["Ms"] },
    ]);
  });
});
