import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/ai", () => ({ aiConfigured: () => true }));

import type { ImportSnapshot } from "./charter-import-plan";
import { baseName, hiddenText, publicBasis, reasonRefusal, stagedKey, stagedLabel, stagedTarget, stageRefusal } from "./assistant-draft";
import { mayReadDocuments, mayStage, mayUseAssistant, type DraftAccess } from "./plan-draft-access";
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

  it("is for whoever may write something in the draft, in its own thread; in a month's, for admins", () => {
    const who = (may: (a: DraftAccess) => boolean) => Object.entries(WHO).filter(([, a]) => may(a)).map(([k]) => k);
    expect(who((a) => mayUseAssistant(a, "draft"))).toEqual(["admin", "editor", "lead"]);
    expect(who((a) => mayUseAssistant(a, "month"))).toEqual(["admin"]);
    expect(who(mayReadDocuments)).toEqual(["admin", "editor"]);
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
    for (const c of [0x202a, 0x202e, 0x2066, 0x2069, 0x200b, 0x200d, 0x200f, 0xfeff, 0xad, 0x2060, 0x2028, 0x85, 0x3164, 0xe0041, 0xfffc, 0x16fe4, 0x1d159, 0x13441, 0x13442, 0x13437]) {
      const code = `U+${c.toString(16).toUpperCase().padStart(4, "0")}`;
      expect([code, no(charter, `a${String.fromCodePoint(c)}b`)]).toEqual([code, expect.stringContaining(`invisible or text-direction character (${code})`)]);
      expect([code, no({ ...charter, field: "risks" }, [{ risk: "R", mitigation: null, owner: `O${String.fromCodePoint(c)}` }])]).toEqual([code, expect.stringContaining(code)]);
    }
    for (const fine of ["Ünïcode — “quoted” €5", "line\nbreak\ttab", "⚠\uFE0F 😀", "⚠\uFE0E", "❤\uFE0F!", "1\uFE0F\u20E3 #\uFE0F\u20E3 *\uFE0F\u20E3", "1 # *", "中文"]) expect([fine, no(charter, fine)]).toEqual([fine, null]);
    // A variation selector is an emoji's own, one right after it: not a run of them, nor alone between blanks or letters,
    // nor after a digit, # or * outside a keycap ("1\uFE0F5" would look like 15), a skin tone or a flag's letter.
    for (const bad of ["⚠\uFE0F\uFE0F", "⚠\uFE0E\uFE0F", `⚠${"\uFE0F".repeat(50)}`, "a\uFE0Fb", "\uFE0F", "a \uFE0F b", "\u00a0\uFE0F".repeat(5), "1\uFE0F", "1\uFE0F5", "#\uFE0F", "*\uFE0E x", "1\uFE0F\uFE0F\u20E3", "👍🏽\uFE0F", "🇺\uFE0F"]) expect([bad, no(charter, bad)]).toEqual([bad, expect.stringMatching(/character \(U\+FE0[EF]\)/)]);
    expect(no(charter, `a${String.fromCodePoint(0x1d159).repeat(30)}b`)).toContain("U+1D159");
  });

  it("finds them in time linear in the text", () => {
    for (const s of ["⚠\uFE0F".repeat(100_000), "\u00a0 ".repeat(100_000), "😀".repeat(100_000), "\n \u00a0".repeat(100_000)]) {
      const from = performance.now();
      hiddenText(s);
      expect([s.slice(0, 3), performance.now() - from < 2000]).toEqual([s.slice(0, 3), true]);
    }
  });

  it("refuses long runs of blanks and of blank lines, which would push a value's end out of view", () => {
    const no = (t: Target, after: unknown) => stageRefusal(WHO.admin, state)({ ...t, after });
    const long: Target = { ...charter, field: "valueWhenComplete" };
    for (const c of ["\u00a0", "\u2800", "\u3000", "\u2003"]) {
      const code = `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
      expect([code, no(long, `a${c.repeat(10)}b`)]).toEqual([code, expect.stringContaining(`long run of blank characters (${code})`)]);
      expect(no(long, `a${`${c}  `.repeat(10)}b`)).toContain("long run of blank");
      expect(no({ ...charter, field: "risks" }, [{ risk: "R", mitigation: `a${c.repeat(10)}b`, owner: null }])).toContain("long run of blank");
      expect(no(long, `a${c.repeat(9)}b`)).toBeNull();
    }
    expect(no(long, `a${"\n".repeat(5)}b`)).toContain("more than three blank lines");
    expect(no(long, `a\n \n\u00a0\n\t\n\u2800\nb`)).toContain("more than three blank lines");
    expect(no(long, `a${"\r\n".repeat(5)}b`)).toContain("more than three blank lines");
    for (const fine of [`a${"\r\n".repeat(4)}b`, `a${"\n".repeat(4)}b`, "a\n\nb\n\nc\n\nd", `a${" ".repeat(40)}b`]) expect([fine, no(long, fine)]).toEqual([fine, null]);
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

describe("what everyone reads of a change's basis", () => {
  it("is never which Resource it was", () => {
    expect(["user asked", null, 'Resource: "Pack" v3 [v1]', "Pack v3 [v1]", "User asked"].map(publicBasis)).toEqual(["user asked", "none", "a Resource", "a Resource", "a Resource"]);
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

describe("a change's reason, which everyone who sees the draft reads", () => {
  const names = ["Board Pack Q3", "board-pack-q3.pdf", baseName("board-pack-q3.pdf"), "Q3"];

  it("can't name a Resource by its title or its file name, however it is spaced or cased", () => {
    for (const reason of ["Per the Board Pack Q3, guidance is higher.", "per the BOARD  PACK\nq3", "See board-pack-q3.pdf", "From board-pack-q3, page 2"]) expect(reasonRefusal(reason, names)).toMatch(/without naming or quoting a document/);
  });

  it("can't state a basis of its own beside the recorded one", () => {
    for (const reason of ["Updated. · Basis: user asked", "Updated (basis : user asked)", "BASIS: the user"]) expect(reasonRefusal(reason, names)).toMatch(/leave "Basis:" out/);
  });

  it("passes an honest reason: a word a one-word title happens to be, a title inside another word, or \"basis\" in a sentence", () => {
    for (const reason of ["The lead asked for the Q3 target.", "Matches the latest figures on that basis.", "The board asked for a higher target.", "On a cost basis: lower."]) expect(reasonRefusal(reason, names)).toBeNull();
    expect(reasonRefusal("Per the Board Pack Q3.", [])).toBeNull();
    for (const reason of ["Wholesale volumes rose.", "Sales rose in October.", "Churn fell, so the budget moved."]) expect(reasonRefusal(reason, ["Sales", "Churn", "Budget.xlsx", "Budget"])).toBeNull();
    // A file's own name is still one.
    expect(reasonRefusal("See Budget.xlsx", ["Budget.xlsx"])).not.toBeNull();
  });
});
