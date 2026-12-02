import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/ai", () => ({ aiConfigured: () => true }));

import type { ImportSnapshot } from "./charter-import-plan";
import { stagedKey, stagedLabel, stagedTarget, stageRefusal } from "./assistant-draft";
import { mayStage, mayUseAssistant, type DraftAccess } from "./plan-draft-access";
import type { Target } from "./plan-draft";

// Neutral fixtures, not business data.
const si = (name: string, retiredAt: string | null = null) => ({ fields: { name, strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: null, quantMetric: null, quantTarget: "10", baseline: "5", ebitdaValue: null, investmentCost: null, status: null }, tables: { risks: [], dependencies: [], milestones: [] }, sourceKey: null, retiredAt, retiredReason: null });
const state = { version: 2, sis: { "SI-1": si("One"), "SI-2": si("Two"), "SI-3": si("Gone", "2026-01-01") }, areas: { ALPHA: { kind: "VALUE_DRIVER", name: "Alpha", goal: "Goal", kpiName: null, kpiTarget: null, owner: "Own", order: 1 } }, kpis: { "FY27:ALPHA": { name: "Measure", target: "9" } } } as unknown as ImportSnapshot;
const access = (over: Partial<DraftAccess>): DraftAccess => ({ userId: "u", admin: false, editor: false, app: true, leads: new Set(), ...over });
const WHO: Record<string, DraftAccess> = {
  admin: access({ admin: true, editor: true }),
  editor: access({ editor: true }),
  lead: access({ leads: new Set(["SI-1"]) }),
  user: access({}),
  noApp: access({ app: false, editor: true, leads: new Set(["SI-1"]) }),
};
const charter: Target = { entity: "INITIATIVE", key: "SI-1", field: "baseline" };
const other: Target = { entity: "INITIATIVE", key: "SI-2", field: "baseline" };
const pillar: Target = { entity: "AREA", key: "ALPHA", field: "goal" };
const measure: Target = { entity: "KPI", key: "FY27:ALPHA", field: "target" };
const move: Target = { entity: "INITIATIVE", key: "SI-1", field: "strategicArea" };

describe("stageRefusal: what the assistant may change for each person", () => {
  it("follows each person's own draft rights, target by target", () => {
    const may: Record<string, boolean[]> = { admin: [true, true, true, true, true], editor: [true, true, true, false, false], lead: [true, false, false, false, false], user: [false, false, false, false, false], noApp: [false, false, false, false, false] };
    for (const [who, expected] of Object.entries(may)) {
      const got = [charter, other, pillar, measure, move].map((t) => stageRefusal(WHO[who], state)({ ...t, after: t === move ? "ALPHA" : "New" }) === null);
      expect([who, got]).toEqual([who, expected]);
    }
  });

  it("is for admins to use for now", () => {
    expect(Object.entries(WHO).filter(([, a]) => mayUseAssistant(a)).map(([who]) => who)).toEqual(["admin"]);
  });

  it("never adds, retires or brings back an SI, for anyone", () => {
    for (const a of Object.values(WHO)) {
      for (const field of ["create", "retire", "unretire"]) {
        const t: Target = { entity: "INITIATIVE", key: field === "unretire" ? "SI-3" : "SI-1", field };
        expect(mayStage(a, t)).toBe(false);
        expect(stageRefusal(a, state)({ ...t, after: { retiredAt: "2026-11-24", retiredReason: "Done." } })).toContain("can't add, retire or bring back");
      }
    }
  });

  it("refuses characters the card would not show as they are stored", () => {
    const no = (t: Target, after: unknown) => stageRefusal(WHO.admin, state)({ ...t, after });
    for (const c of [0x202a, 0x202e, 0x2066, 0x2069, 0x200b, 0x200d, 0x200f, 0xfeff, 0xad, 0x2060, 0x2028, 0x85, 0x3164, 0xe0041]) {
      const code = `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
      expect([code, no(charter, `a${String.fromCodePoint(c)}b`)]).toEqual([code, expect.stringContaining(`invisible or text-direction character (${code})`)]);
      expect([code, no({ ...charter, field: "risks" }, [{ risk: "R", mitigation: null, owner: `O${String.fromCodePoint(c)}` }])]).toEqual([code, expect.stringContaining(code)]);
    }
    for (const fine of ["Ünïcode — “quoted” €5", "line\nbreak\ttab", "⚠\uFE0F 😀", "中文"]) expect([fine, no(charter, fine)]).toEqual([fine, null]);
  });

  it("copies the state once, and never changes it", () => {
    const had = JSON.stringify(state);
    const refusal = stageRefusal(WHO.admin, state);
    expect([refusal({ ...charter, after: "6" }), refusal({ ...move, after: "BETA" }), refusal({ ...other, after: "7" })]).toEqual([null, expect.stringContaining("BETA"), null]);
    expect(JSON.stringify(state)).toBe(had);
  });

  it("refuses values the draft refuses, unknown targets, status, and a retired SI", () => {
    const no = (t: Target, after: unknown) => stageRefusal(WHO.admin, state)({ ...t, after });
    for (const bad of ["<b>x</b>", "<script>alert(1)</script>", "javascript:alert(1)", "a\u0000b"]) expect(no(charter, bad)).toContain("plain text");
    expect(no(charter, "x".repeat(501))).toContain("longer than");
    expect(no({ ...charter, field: "name" }, null)).toContain("can't be empty");
    expect(no({ ...charter, field: "status" }, "ON_TRACK")).toContain("monthly update");
    expect(no({ ...charter, field: "ownerUserId" }, "u2")).toContain("can't change");
    expect(no({ ...charter, key: "SI-9" }, "x")).toContain("no initiative SI-9");
    expect(no({ ...charter, key: "__proto__" }, "x")).toBeTruthy();
    expect(no({ ...charter, key: "SI-3" }, "x")).toContain("retired in the draft");
    expect(no(move, "BETA")).toContain("no pillar or enabler BETA");
    expect(no({ ...charter, field: "risks" }, [{ risk: "R", mitigation: null, owner: null, html: "x" }])).toContain("unknown column");
  });
});

describe("a staged row's label", () => {
  it("cuts long names, never the field", () => {
    const long = { ...state, areas: { ALPHA: { ...state.areas.ALPHA, name: "P".repeat(200) } }, sis: { "SI-1": si("N".repeat(200)) } } as unknown as ImportSnapshot;
    const label = stagedLabel({ base: long, changes: [], state: long })({ ...charter, field: "quantTarget" });
    expect(label).toMatch(/^P+… › SI-1, N+… › FY27 target \+ stretch$/);
    expect(label.length).toBeLessThanOrEqual(300);
  });
});

describe("a staged row's target", () => {
  it("is bound to its plan", () => {
    for (const t of [charter, pillar, measure]) {
      const targetKey = stagedKey("FY27", t);
      expect(stagedTarget("FY27", { ...t, targetKey })).toEqual(t);
      expect(stagedTarget("FY28", { ...t, targetKey })).toBeNull();
    }
    expect(stagedTarget("FY27", { entity: "USER", targetKey: "FY27:u1", field: "role" })).toBeNull();
  });
});
