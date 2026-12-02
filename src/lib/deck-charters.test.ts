import { describe, expect, it } from "vitest";
import type { Slide, SlideShape } from "./pptx";
import { buildDecisionsFrom, buildDeckExport, deckLabels, earlierMappingsFrom, matchArea, onlyApproved, readDeck, readStatus, suggestMapping, type StoredPlan } from "./deck-charters";
import type { ImportPlan } from "./charter-import-plan";

// Synthetic slides in the post-board template's layout. No business figures.
const sh = (name: string, x: number, y: number, ...paragraphs: string[]): SlideShape => ({ name, x, y, paragraphs });
const charterSlide = (number: number, name: string, extra: SlideShape[] = []): Slide => ({
  number,
  tables: [],
  shapes: [
    sh("Text 4", 500, 100, `Pillar – ${name}`),
    sh("IdLabel0", 600, 900, `Initiative name / ID:  ${name} · HOT THREE`),
    sh("IdLabel2", 3000, 900, "ELT sponsor:  Pat Sponsor"),
    sh("IdLabel3", 6000, 900, "SI lead:  Lee Lead"),
    sh("IdLabel4", 9000, 900, "Status: On track / At risk / Off track"),
    sh("Sec1", 640, 1400, "1. Objective  (what this initiative is, and why it matters)"),
    sh("Obj", 685, 1900, "Do the thing.", "Because it matters."),
    sh("Sec2", 7277240, 1400, "2. Value"),
    sh("CellLabel37", 7231520, 1765300, "Metric:  Widgets per week"),
    sh("CellLabel39", 7231520, 2032000, "Baseline:"),
    sh("CellLabel41", 9513640, 2032000, "FY27 target + stretch:  10; 12 stretch"),
    sh("Sec3", 640080, 2908300, "3. Risks and mitigations"),
    sh("H1", 594360, 3308300, "RISK"),
    sh("H2", 2740080, 3308300, "MITIGATION"),
    sh("H3", 4985800, 3308300, "OWNER"),
    sh("C1", 502920, 3440584, "Risk one"),
    sh("C2", 2648640, 3440584, "Mitigate one"),
    sh("C3", 4894360, 3440584, "Owner One"),
    sh("Sec4", 6286500, 2908300, "4. Dependencies"),
    sh("D1", 6240780, 3308300, "WHAT WE NEED"),
    sh("D2", 8886500, 3308300, "FROM WHOM"),
    sh("D3", 10632220, 3308300, "BY WHEN"),
    sh("E1", 6149340, 3440584, "Need one"),
    sh("E2", 8795060, 3440584, "Team"),
    sh("E3", 10540780, 3440584, "Oct 31 2026"),
    sh("Sec5", 640080, 4458299, "5. Milestones to first value"),
    sh("M1", 594360, 4858299, "MILESTONE"),
    sh("M2", 7640080, 4858299, "OWNER"),
    sh("M3", 9585800, 4858299, "DUE DATE"),
    sh("N1", 502920, 4990584, "First value"),
    sh("N2", 7548640, 4990584, "Lee Lead"),
    sh("N3", 9494360, 4990584, "30 Oct 2026"),
    sh("ConfirmFlag", 502920, 6086032, "To confirm with owner: check the clock."),
    ...extra,
  ],
});
const divider = (number: number, title: string): Slide => ({ number, tables: [], shapes: [sh("Title 1", 0, 0, title)] });
const pillarSlide: Slide = {
  number: 2,
  tables: [],
  shapes: [
    sh("h", 603504, 1691640, "New Unit Adds   ELT Pat Sponsor  ·  SI lead Lee Lead, Sam Second"),
    sh("w", 603504, 2148840, "WHAT THIS PILLAR MUST DELIVER"),
    sh("v", 603504, 2350008, "22%"),
    sh("t", 603504, 2807208, "gross unit adds in FY27; 30% stretch", "•  a note"),
    sh("o", 2688336, 2350008, "THE OBJECTIVE  Build the best salesforce."),
  ],
};

const plan: StoredPlan = {
  planCode: "FY27",
  title: "Plan",
  areas: [
    { code: "GROW", kind: "VALUE_DRIVER", name: "Grow New Units", goal: "Old goal", kpiName: "Gross unit adds", kpiTarget: "23%", owner: "Pat Sponsor", order: 1 },
    { code: "TECH", kind: "ENABLER", name: "Tech & AI", goal: "Tech goal", kpiName: null, kpiTarget: null, owner: "T", order: 2 },
  ],
  sis: [
    { code: "FY27-SI-003", name: "Talent: Widget coaching and enablement", areaCode: "GROW", sourceKey: "grow:coaching", sourceManaged: true, retiredAt: null, teamLead: "Lee Lead" },
    { code: "FY27-SI-004", name: "Old thing nobody kept", areaCode: "GROW", sourceKey: "grow:old", sourceManaged: true, retiredAt: null, teamLead: "X" },
    { code: "FY27-SI-009", name: "Retired already", areaCode: "GROW", sourceKey: "grow:gone", sourceManaged: true, retiredAt: new Date("2026-11-01"), teamLead: "X" },
  ],
};

describe("reading the deck", () => {
  const deck = readDeck([pillarSlide, divider(3, "New Unit Adds"), charterSlide(4, "Widget coaching and enablement"), charterSlide(5, "Brand new idea")]);

  it("reads labelled fields, the objective and the positioned grids; an unmarked status stays unmarked", () => {
    const c = deck.charters[0];
    expect(c).toMatchObject({
      slide: 4,
      section: "New Unit Adds",
      name: "Widget coaching and enablement",
      hotThree: true,
      eltSponsor: "Pat Sponsor",
      siLead: "Lee Lead",
      status: null,
      objective: "Do the thing.\nBecause it matters.",
      metric: "Widgets per week",
      baseline: null,
      target: "10; 12 stretch",
      risks: [{ risk: "Risk one", mitigation: "Mitigate one", owner: "Owner One" }],
      dependencies: [{ need: "Need one", fromWhom: "Team", byWhen: "Oct 31 2026" }],
      milestones: [{ title: "First value", owner: "Lee Lead", due: "30 Oct 2026" }],
      notes: "check the clock.",
    });
    expect(readStatus("On Track")).toBe("On track");
    expect(readStatus("Not started")).toBe("Not started");
  });

  it("reads two milestone grids side by side as one list, left grid first, without merging columns", () => {
    const base = charterSlide(6, "Two halves");
    const keep = base.shapes.filter((x) => !["M2", "M3", "N1", "N2", "N3"].includes(x.name));
    const slide: Slide = {
      ...base,
      shapes: [
        ...keep,
        sh("M2", 3582670, 4858299, "OWNER"),
        sh("M3", 4988560, 4858299, "DUE DATE"),
        sh("L1", 502920, 5058299, "Left first"),
        sh("L2", 3582670, 5058299, "Lee Lead"),
        sh("L3", 4897120, 5058299, "15 Oct 2026"),
        sh("R0", 6238240, 4858299, "MILESTONE"),
        sh("R1", 9317990, 4858299, "OWNER"),
        sh("R2", 10632440, 4858299, "DUE DATE"),
        sh("R3", 6146800, 5058299, "Right first"),
        sh("R4", 9226550, 5058299, "Sam Second"),
        sh("R5", 10541000, 5058299, "31 Mar 2027"),
      ],
    };
    expect(readDeck([divider(3, "New Unit Adds"), slide]).charters[0].milestones).toEqual([
      { title: "Left first", owner: "Lee Lead", due: "15 Oct 2026" },
      { title: "Right first", owner: "Sam Second", due: "31 Mar 2027" },
    ]);
  });

  it("reads pillar summaries and places them on the stored area by name", () => {
    expect(deck.pillars).toEqual([{ slide: 2, name: "New Unit Adds", elt: "Pat Sponsor", leads: ["Lee Lead", "Sam Second"], deliverValue: "22%", deliverText: "gross unit adds in FY27; 30% stretch", objective: "Build the best salesforce." }]);
    expect(matchArea("New Unit Adds", plan.areas)?.code).toBe("GROW");
    expect(matchArea("Something else", plan.areas)).toBeNull();
  });

  it("drops markup from slide text instead of storing it", () => {
    const bad = readDeck([divider(1, "New Unit Adds"), charterSlide(2, "Fine", [sh("x", 700, 2000, "<script>alert(1)</script>")])]);
    expect(bad.charters[0].objective).toBeNull();
    expect(bad.problems[0].message).toMatch(/markup/);
  });

  it("suggests a stored SI by name within the pillar, and new otherwise", () => {
    expect(suggestMapping(deck, plan)).toEqual({ 4: "FY27-SI-003", 5: "new" });
  });

  it("keeps an admin's earlier mapping for the same charter on re-upload, over the name match", () => {
    const named = deck.charters.find((c) => c.slide === 5)!;
    const earlier = earlierMappingsFrom([{ content: { charters: [{ slide: 9, section: named.section, name: named.name }] }, mapping: { 9: "FY27-SI-004" } }]);
    expect(earlier).toEqual([{ section: named.section, name: named.name, code: "FY27-SI-004" }]);
    expect(suggestMapping(deck, plan, earlier)).toEqual({ 4: "FY27-SI-003", 5: "FY27-SI-004" });
    // The earlier choice also outranks a name match that would take the same SI.
    const top = deck.charters.find((c) => c.slide === 4)!;
    expect(suggestMapping(deck, plan, [{ section: named.section, name: named.name, code: "FY27-SI-003" }])).toEqual({ 4: "new", 5: "FY27-SI-003" });
    // A retired SI, one in another pillar, an unknown code, or "new" is not carried over.
    const retired = { ...plan, sis: plan.sis.map((s) => (s.code === "FY27-SI-004" ? { ...s, retiredAt: new Date("2026-11-01") } : s)) };
    expect(suggestMapping(deck, retired, earlier)).toEqual({ 4: "FY27-SI-003", 5: "new" });
    expect(suggestMapping(deck, plan, [{ section: "Somewhere else entirely", name: named.name, code: "FY27-SI-004" }])).toEqual({ 4: "FY27-SI-003", 5: "new" });
    expect(suggestMapping(deck, plan, [{ section: top.section, name: top.name, code: "FY27-SI-999" }])).toEqual({ 4: "FY27-SI-003", 5: "new" });
    expect(earlierMappingsFrom([{ content: { charters: [{ slide: 4, section: top.section, name: top.name }] }, mapping: { 4: "new" } }, { content: null, mapping: null }])).toEqual([]);
  });

  it("builds the export: pillar values on the area, new codes after the highest, missing SIs retired unless kept", () => {
    const source = { name: "261124 Deck v3.pptx", revision: "v3", deckDate: "2026-11-24", reviewedBy: "Ada" };
    const built = buildDeckExport(deck, plan, suggestMapping(deck, plan), { skipSlides: new Set(), keepCodes: new Set() }, source);
    expect(built.codes).toEqual({ 4: "FY27-SI-003", 5: "FY27-SI-010" });
    expect(built.data.areas.find((a) => a.code === "GROW")).toMatchObject({ goal: "Build the best salesforce.", kpiTarget: "22% gross unit adds in FY27; 30% stretch", owner: "Pat Sponsor / Lee Lead / Sam Second" });
    expect(built.data.initiatives.find((i) => i.code === "FY27-SI-010")).toMatchObject({ sourceKey: "grow:brand-new-idea", areaCode: "GROW", page: 5, status: null });
    expect(built.data.retired).toEqual([{ code: "FY27-SI-004", effectiveDate: "2026-11-24", reason: expect.stringContaining("261124 Deck v3.pptx") }]);
    expect(built.missing).toEqual([{ code: "FY27-SI-004", name: "Old thing nobody kept", areaCode: "GROW", kept: false }]);

    const decided = buildDecisionsFrom(new Map([["create:slide5", "REJECT"], ["retire:FY27-SI-004", "REJECT"]] as const));
    const second = buildDeckExport(deck, plan, suggestMapping(deck, plan), decided, source);
    expect(second.data.initiatives.map((i) => i.code)).toEqual(["FY27-SI-003"]);
    expect(second.skipped).toEqual([{ slide: 5, areaCode: "GROW" }]);
    expect(second.data.retired).toEqual([]);
    expect(second.missing[0].kept).toBe(true);
  });

  it("keeps every SI missing from the deck when told to (the plan draft), and never reuses a reserved code", () => {
    const source = { name: "261124 Deck v3.pptx", revision: "v3", deckDate: "2026-11-24", reviewedBy: "Ada" };
    const built = buildDeckExport(deck, { ...plan, reservedCodes: ["FY27-SI-012", "OTHER-SI-900"] }, suggestMapping(deck, plan), { skipSlides: new Set(), keepCodes: new Set(), keepMissing: true }, source);
    expect(built.data.retired).toEqual([]);
    expect(built.missing).toEqual([{ code: "FY27-SI-004", name: "Old thing nobody kept", areaCode: "GROW", kept: true }]);
    expect(built.codes[5]).toBe("FY27-SI-013");
  });

  it("reads revision and date from the file name", () => {
    expect(deckLabels("261124 Awayday SI master - post-board charters v3.pptx")).toEqual({ revision: "v3", deckDate: "2026-11-24" });
    expect(deckLabels("charters.pptx")).toEqual({ revision: "deck", deckDate: null });
  });
});

describe("only approved values are written", () => {
  it("removes every unapproved field, table, restore and retirement from a plan", () => {
    const plan = {
      planCode: "FY27",
      areas: [{ code: "GROW", kind: "update", changes: [], held: [], write: { goal: "g", owner: "o" } }],
      kpis: [{ metricKey: "FY27:GROW", areaCode: "GROW", kind: "update", changes: [], held: [], write: { target: "t" } }],
      initiatives: [
        { code: "FY27-SI-003", name: "n", kind: "update", changes: [], held: [], tables: [], write: { fields: { name: "a", teamLead: "b" }, tables: ["risks", "milestones"], restore: true } },
        { code: "FY27-SI-010", name: "new", kind: "create", changes: [], held: [], tables: [], write: { fields: { name: "x" }, tables: ["risks"], restore: false } },
      ],
      retirements: [{ code: "FY27-SI-004", name: "o", kind: "retire", from: null, to: new Date(), reason: "r", write: true }],
      flags: [],
      undecided: [],
      errors: [],
      warnings: [],
      snapshot: { version: 1, sis: {}, areas: {}, kpis: {} },
    } as unknown as ImportPlan;
    const approved = new Map([
      ["FY27-SI-003:name", "APPROVE"],
      ["FY27-SI-003:teamLead", "REJECT"],
      ["FY27-SI-003:milestones", "APPROVE"],
      ["area:GROW:owner", "APPROVE"],
    ] as const);
    const out = onlyApproved(plan, approved);
    expect(out.initiatives[0].write).toEqual({ fields: { name: "a" }, tables: ["milestones"], restore: false });
    expect(out.initiatives[1]).toBe(plan.initiatives[1]);
    expect(out.areas[0].write).toEqual({ owner: "o" });
    expect(out.kpis[0].write).toEqual({});
    expect(out.retirements[0].write).toBe(false);
  });
});
