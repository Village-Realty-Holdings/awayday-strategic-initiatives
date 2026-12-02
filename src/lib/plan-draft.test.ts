import { describe, expect, it } from "vitest";
import { CHARTER_RULES } from "./charter-export";
import { readSnapshot, type ImportSnapshot } from "./charter-import-plan";
import {
  AREA_FIELD_RULES,
  CHANGE_SOURCES,
  KPI_FIELD_RULES,
  ROW_RULES,
  SI_FIELD_RULES,
  applyChange,
  checkStale,
  diffSnapshots,
  planRedo,
  planStepBack,
  planUndo,
  replay,
  restoreChanges,
  retiredByUndo,
  sameValue,
  slotOf,
  snapshotFromRows,
  snapshotHash,
  stableJson,
  validateChange,
  valueAt,
  type ChangeInput,
  type DraftChange,
  type NewSi,
} from "./plan-draft";

// Test fixtures only: neutral codes and names, not business data.
const tables = { risks: [], dependencies: [], milestones: [{ title: "First value", owner: "Lee Lead", dueAt: "2027-03-31" }] };
const fields = (name: string, area: string) => ({
  name,
  strategicArea: area,
  teamLead: "Lee Lead",
  secondaryLead: "Sam Sponsor",
  valueWhenComplete: "An objective.",
  quantMetric: "A metric",
  quantTarget: "10",
  baseline: "5",
  ebitdaValue: null,
  investmentCost: null,
  status: "ON_TRACK",
});

function base(): ImportSnapshot {
  return {
    version: 2,
    sis: {
      "TEST-SI-001": { fields: fields("Alpha one", "ALPHA"), tables: structuredClone(tables), sourceKey: "alpha:one", retiredAt: null, retiredReason: null },
      "TEST-SI-002": { fields: fields("Alpha two", "ALPHA"), tables: structuredClone(tables), sourceKey: "alpha:two", retiredAt: null, retiredReason: null },
      "TEST-SI-003": { fields: fields("Beta one", "BETA"), tables: structuredClone(tables), sourceKey: "beta:one", retiredAt: "2026-10-01", retiredReason: "Done" },
    },
    areas: {
      ALPHA: { kind: "VALUE_DRIVER", name: "Alpha", goal: "Grow alpha.", kpiName: "Alpha units", kpiTarget: "100", owner: "Ola Owner", order: 1 },
      BETA: { kind: "ENABLER", name: "Beta", goal: "Enable beta.", kpiName: null, kpiTarget: null, owner: "Bo Owner", order: 2 },
    },
    kpis: { "TEST:ALPHA": { name: "Alpha units", target: "100" } },
  };
}

let next = 0;
function change(c: Partial<DraftChange> & ChangeInput): DraftChange {
  next += 1;
  return { id: `c${next}`, seq: next, batchId: null, source: "MANUAL", undone: false, releaseId: null, ...c };
}
const si = (key: string, field: string, before: unknown, after: unknown, extra: Partial<DraftChange> = {}) => change({ entity: "INITIATIVE", key, field, before, after, ...extra });

describe("change sources", () => {
  it("reserves ASSISTANT next to deck, manual and restore", () => {
    expect(CHANGE_SOURCES).toEqual(["DECK", "MANUAL", "RESTORE", "ASSISTANT"]);
  });
});

describe("validateChange against the charter export's rules", () => {
  const long = (n: number) => "x".repeat(n);

  it("refuses clearing an SI lead or ELT sponsor, which the export requires", () => {
    for (const field of ["teamLead", "secondaryLead"]) {
      for (const after of [null, "", "   "]) expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after })).toMatch(/can't be empty/);
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after: long(200) })).toBeNull();
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after: long(201) })).toMatch(/longer than 200/);
    }
    const add: NewSi = { sourceKey: null, fields: { name: "New", strategicArea: "ALPHA", teamLead: "Lee Lead" }, tables: { risks: [], dependencies: [], milestones: [] } };
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-009", field: "create", after: add })).toMatch(/secondaryLead can't be empty/);
  });

  it("refuses a metric, target or baseline over the export's 500 characters", () => {
    for (const field of ["quantMetric", "quantTarget", "baseline"]) {
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after: long(500) })).toBeNull();
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after: long(600) })).toMatch(/longer than 500/);
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field, after: null })).toBeNull();
    }
  });

  it("refuses a blank area objective or owner, which the export requires", () => {
    for (const field of ["goal", "owner"]) expect(validateChange({ entity: "AREA", key: "ALPHA", field, after: "" })).toMatch(/can't be empty/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "goal", after: long(2001) })).toMatch(/longer than 2000/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "owner", after: long(301) })).toMatch(/longer than 300/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "kpiName", after: long(301) })).toMatch(/longer than 300/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "kpiTarget", after: long(501) })).toMatch(/longer than 500/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "kpiName", after: null })).toBeNull();
  });

  it("holds table rows to the export's column limits", () => {
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "risks", after: [{ risk: long(2001), mitigation: null, owner: null }] })).toMatch(/longer than 2000/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "risks", after: [{ risk: "r", mitigation: null, owner: long(201) }] })).toMatch(/longer than 200/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "milestones", after: [{ title: long(501), owner: null, dueAt: null }] })).toMatch(/longer than 500/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "dependencies", after: [{ title: "t", owner: null, dueAt: null, byWhen: long(101) }] })).toMatch(/longer than 100/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "milestones", after: Array.from({ length: 51 }, () => ({ title: "t", owner: null, dueAt: null })) })).toMatch(/more than 50 rows/);
  });

  it("uses the export's own rule for every field, relaxing none", () => {
    const I = CHARTER_RULES.initiative;
    expect(SI_FIELD_RULES).toEqual({ name: I.name, teamLead: I.siLead, secondaryLead: I.eltSponsor, valueWhenComplete: I.objective, quantMetric: I.metric, quantTarget: I.target, baseline: I.baseline, ebitdaValue: I.ebitdaValue, investmentCost: I.investmentCost });
    expect(AREA_FIELD_RULES).toEqual({ name: CHARTER_RULES.area.name, goal: CHARTER_RULES.area.goal, kpiName: CHARTER_RULES.area.kpiName, kpiTarget: CHARTER_RULES.area.kpiTarget, owner: CHARTER_RULES.area.owner });
    expect(ROW_RULES.risks).toEqual(CHARTER_RULES.risks);
    expect(ROW_RULES.dependencies).toEqual({ title: CHARTER_RULES.dependencies.need, owner: CHARTER_RULES.dependencies.fromWhom, dueAt: "day", byWhen: CHARTER_RULES.dependencies.byWhen });
    expect(ROW_RULES.milestones).toEqual({ title: CHARTER_RULES.milestones.title, owner: CHARTER_RULES.milestones.owner, dueAt: "day" });
    // The one rule the draft adds: a measure's name can't be blank (the importer writes a measure only from a non-blank name).
    expect(KPI_FIELD_RULES).toEqual({ name: { max: CHARTER_RULES.area.kpiName.max, required: true }, target: CHARTER_RULES.area.kpiTarget });
    expect(validateChange({ entity: "KPI", key: "TEST:ALPHA", field: "name", after: "" })).toMatch(/can't be empty/);
  });
});

describe("validateChange", () => {
  it("keeps SI status out of the draft", () => {
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "status", after: "AT_RISK" })).toMatch(/monthly update/);
  });

  it("refuses markup, an empty name, a bad day and malformed rows", () => {
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "valueWhenComplete", after: "<b>bold</b>" })).toMatch(/plain text/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "name", after: "  " })).toMatch(/can't be empty/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", after: { retiredAt: "2026-02-30", retiredReason: "x" } })).toMatch(/YYYY-MM-DD/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "milestones", after: [{ title: "x", owner: null, dueAt: "soon" }] })).toMatch(/must be a day/);
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "risks", after: [{ risk: "x", script: "y" }] })).toMatch(/unknown column/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "kind", after: "ENABLER" })).toMatch(/can't change/);
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "order", after: 1.5 })).toMatch(/whole number/);
    expect(validateChange({ entity: "KPI", key: "TEST:ALPHA", field: "target", after: "120" })).toBeNull();
    expect(validateChange({ entity: "AREA", key: "ALPHA", field: "order", after: 100 })).toMatch(/0 to 99/);
  });

  it("refuses an impossible day without throwing", () => {
    for (const retiredAt of ["2026-13-01", "2026-02-31", "2026-00-10", "0000-99-99"]) {
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", after: { retiredAt, retiredReason: "x" } })).toMatch(/YYYY-MM-DD/);
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-001", field: "milestones", after: [{ title: "x", owner: null, dueAt: retiredAt }] })).toMatch(/must be a day/);
    }
  });

  it("accepts only the charter export's identifiers, so nothing can reach an inherited property", () => {
    for (const key of ["__proto__", "constructor", "toString", "test-si-001", "", "A".repeat(41)]) {
      expect(validateChange({ entity: "INITIATIVE", key, field: "name", after: "x" })).toMatch(/upper-case/);
      expect(validateChange({ entity: "AREA", key, field: "goal", after: "x" })).toMatch(/upper-case/);
    }
    expect(validateChange({ entity: "KPI", key: "__proto__", field: "target", after: "x" })).toMatch(/PLAN:AREA/);
    expect(validateChange({ entity: "KPI", key: "ALPHA", field: "target", after: "x" })).toMatch(/PLAN:AREA/);
    const state = base();
    expect(applyChange(state, { entity: "AREA", key: "__proto__", field: "goal", before: null, after: "polluted" })).toMatch(/upper-case/);
    expect(applyChange(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "strategicArea", before: "ALPHA", after: "__proto__" })).toMatch(/Choose a pillar/);
    expect(({} as Record<string, unknown>).goal).toBeUndefined();
    expect(valueAt(state, { entity: "INITIATIVE", key: "constructor", field: "name" })).toBeUndefined();
    expect(valueAt(state, { entity: "AREA", key: "__proto__", field: "goal" })).toBeUndefined();
  });

  it("holds a new SI's source key to the charter export's shape", () => {
    const add = (sourceKey: string | null): NewSi => ({ sourceKey, fields: { name: "New", strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } });
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-009", field: "create", after: add("alpha:new-one") })).toBeNull();
    expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-009", field: "create", after: add(null) })).toBeNull();
    for (const bad of ["", "ab", "Alpha:New", "alpha new", "<b>x</b>", "a".repeat(121), "alpha:\u0000"]) {
      expect(validateChange({ entity: "INITIATIVE", key: "TEST-SI-009", field: "create", after: add(bad) })).toMatch(/source key/);
    }
  });
});

describe("replay", () => {
  it("applies active, unpublished changes in list order over the base version", () => {
    const changes = [
      si("TEST-SI-001", "quantTarget", "10", "20", { seq: 2, id: "b" }),
      si("TEST-SI-001", "quantTarget", "5", "10", { seq: 1, id: "a", releaseId: "r1" }),
      si("TEST-SI-001", "baseline", "5", "6", { seq: 3, id: "c", undone: true }),
      change({ entity: "AREA", key: "ALPHA", field: "goal", before: "Grow alpha.", after: "Grow alpha faster.", seq: 4, id: "d" }),
    ];
    const { state, problems } = replay(base(), changes);
    expect(problems).toEqual([]);
    expect(state.sis["TEST-SI-001"].fields.quantTarget).toBe("20");
    expect(state.sis["TEST-SI-001"].fields.baseline).toBe("5");
    expect(state.areas.ALPHA.goal).toBe("Grow alpha faster.");
    expect(state.sis["TEST-SI-001"].fields.status).toBe("ON_TRACK");
  });

  it("reports a change that no longer applies instead of guessing", () => {
    const { problems } = replay(base(), [si("TEST-SI-404", "name", null, "Ghost"), si("TEST-SI-001", "strategicArea", "ALPHA", "GAMMA"), si("TEST-SI-002", "unretire", null, null)]);
    expect(problems.map((p) => p.message)).toEqual(["There is no SI TEST-SI-404.", "There is no pillar or enabler GAMMA.", "TEST-SI-002 is not retired."]);
  });

  it("creates, retires and brings back SIs without touching the base", () => {
    const original = base();
    const add: NewSi = { sourceKey: "beta:two", fields: { name: "Beta two", strategicArea: "BETA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } };
    const { state } = replay(original, [
      si("TEST-SI-004", "create", null, add),
      si("TEST-SI-001", "retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged into TEST-SI-004" }),
      si("TEST-SI-003", "unretire", { retiredAt: "2026-10-01", retiredReason: "Done" }, null),
    ]);
    expect(state.sis["TEST-SI-004"]).toMatchObject({ sourceKey: "beta:two", retiredAt: null, fields: { name: "Beta two", status: null, quantMetric: null } });
    expect(state.sis["TEST-SI-001"]).toMatchObject({ retiredAt: "2026-11-24", retiredReason: "Merged into TEST-SI-004" });
    expect(state.sis["TEST-SI-003"].retiredAt).toBeNull();
    expect(original).toEqual(base());
  });

  it("refuses a new SI whose source key another SI has, retired or not", () => {
    const create = (sourceKey: string | null) => ({ entity: "INITIATIVE" as const, key: "TEST-SI-004", field: "create", before: null, after: { sourceKey, fields: { name: "Again", strategicArea: "BETA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } } });
    const state = base();
    expect(applyChange(state, create("alpha:one"))).toBe("The source key alpha:one already belongs to TEST-SI-001.");
    expect(applyChange(state, create("beta:one"))).toBe("The source key beta:one already belongs to TEST-SI-003.");
    expect(state).toEqual(base());
    // Two without one are two SIs.
    expect(applyChange(state, create(null))).toBeNull();
    expect(applyChange(state, { ...create(null), key: "TEST-SI-005" })).toBeNull();
  });
});

describe("checkStale", () => {
  it("refuses an edit whose screen showed an older value, and only for that field", () => {
    const { state } = replay(base(), [si("TEST-SI-001", "quantTarget", "10", "12")]);
    expect(checkStale(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget" }, "10")).toEqual({ ok: false, current: "12" });
    expect(checkStale(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "baseline" }, "5")).toEqual({ ok: true });
    // Blank and missing are the same value.
    expect(checkStale(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "ebitdaValue" }, "")).toEqual({ ok: true });
  });

  it("doesn't depend on the order of a row's keys (JSONB reorders them)", () => {
    const state = base();
    expect(checkStale(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "milestones" }, [{ dueAt: "2027-03-31", owner: "Lee Lead", title: "First value" }])).toEqual({ ok: true });
    expect(sameValue({ a: 1, b: [{ x: "", y: 2 }] }, { b: [{ y: 2, x: null }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    const reordered = structuredClone(state);
    reordered.sis["TEST-SI-001"].tables.milestones = [{ dueAt: "2027-03-31", owner: "Lee Lead", title: "First value" }];
    expect(diffSnapshots(state, reordered, { retiredAt: "2026-12-05", retiredReason: "x" }).changes).toEqual([]);
  });
});

describe("planUndo", () => {
  it("undoes a rename and a later edit to the renamed SI independently (codes never change)", () => {
    const rename = si("TEST-SI-001", "name", "Alpha one", "Alpha first");
    const edit = si("TEST-SI-001", "quantTarget", "10", "15");
    const changes = [rename, edit];
    expect(planUndo(changes, [rename.id])).toEqual({ ok: true, ids: [rename.id] });
    expect(planUndo(changes, [edit.id])).toEqual({ ok: true, ids: [edit.id] });
    const { state } = replay(base(), [{ ...rename, undone: true }, edit]);
    expect(state.sis["TEST-SI-001"].fields).toMatchObject({ name: "Alpha one", quantTarget: "15" });
  });

  it("blocks undoing an earlier change to a field a later change also set, and offers both", () => {
    const a = si("TEST-SI-001", "quantTarget", "10", "12");
    const b = si("TEST-SI-001", "quantTarget", "12", "14");
    const changes = [a, b];
    expect(planUndo(changes, [b.id])).toEqual({ ok: true, ids: [b.id] });
    expect(planUndo(changes, [a.id])).toEqual({ ok: false, reason: "blocked", blockers: [b.id], cascade: [b.id, a.id] });
    expect(planUndo(changes, [b.id, a.id])).toEqual({ ok: true, ids: [b.id, a.id] });
    const { state } = replay(base(), [{ ...a, undone: true }, { ...b, undone: true }]);
    expect(state.sis["TEST-SI-001"].fields.quantTarget).toBe("10");
  });

  it("treats retire and unretire as one slot", () => {
    const retire = si("TEST-SI-001", "retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged" });
    const back = si("TEST-SI-001", "unretire", { retiredAt: "2026-11-24", retiredReason: "Merged" }, null);
    expect(slotOf(retire)).toBe(slotOf(back));
    expect(planUndo([retire, back], [retire.id])).toMatchObject({ ok: false, blockers: [back.id] });
  });

  it("takes every later change to an SI with its creation", () => {
    const add: NewSi = { sourceKey: null, fields: { name: "New", strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } };
    const create = si("TEST-SI-009", "create", null, add);
    const other = si("TEST-SI-002", "baseline", "5", "7");
    const edit = si("TEST-SI-009", "quantMetric", null, "Units");
    const tableEdit = si("TEST-SI-009", "risks", [], [{ risk: "Slip", mitigation: null, owner: null }]);
    expect(planUndo([create, other, edit, tableEdit], [create.id])).toEqual({ ok: false, reason: "blocked", blockers: [tableEdit.id, edit.id], cascade: [tableEdit.id, edit.id, create.id] });
  });

  it("undoes a batch as a unit and is blocked by later changes outside it", () => {
    const one = si("TEST-SI-001", "teamLead", "Lee Lead", "Kim Lead", { batchId: "deck" });
    const two = si("TEST-SI-002", "teamLead", "Lee Lead", "Kim Lead", { batchId: "deck" });
    expect(planUndo([one, two], [one.id])).toEqual({ ok: true, ids: [two.id, one.id] });
    const later = si("TEST-SI-002", "teamLead", "Kim Lead", "Max Lead");
    const unrelated = si("TEST-SI-001", "baseline", "5", "8");
    expect(planUndo([one, two, later, unrelated], [one.id])).toEqual({ ok: false, reason: "blocked", blockers: [later.id], cascade: [later.id, two.id, one.id] });
  });

  it("pulls in a blocker's whole batch", () => {
    const a = si("TEST-SI-001", "baseline", "5", "6");
    const b1 = si("TEST-SI-001", "baseline", "6", "7", { batchId: "restore" });
    const b2 = si("TEST-SI-002", "baseline", "5", "9", { batchId: "restore" });
    expect(planUndo([a, b1, b2], [a.id])).toEqual({ ok: false, reason: "blocked", blockers: [b2.id, b1.id], cascade: [b2.id, b1.id, a.id] });
  });

  it("refuses published, undone and unknown changes", () => {
    const published = si("TEST-SI-001", "baseline", "5", "6", { releaseId: "r1" });
    const undone = si("TEST-SI-001", "baseline", "5", "6", { undone: true });
    expect(planUndo([published], [published.id])).toEqual({ ok: false, reason: "published", id: published.id });
    expect(planUndo([undone], [undone.id])).toEqual({ ok: false, reason: "undone", id: undone.id });
    expect(planUndo([], ["nope"])).toEqual({ ok: false, reason: "not-found", id: "nope" });
  });
});

describe("retiredByUndo", () => {
  it("won't undo an SI's return while it has an edit not as last published", () => {
    const back = si("TEST-SI-003", "unretire", { retiredAt: "2026-10-01", retiredReason: "Done" }, null);
    const edit = (after: string) => si("TEST-SI-003", "baseline", "5", after, { id: "edit" });
    const left = (changes: DraftChange[], id: string) => retiredByUndo({ base: base(), state: replay(base(), changes).state, changes }, [id]);
    expect(left([back, edit("6")], back.id)).toBe("TEST-SI-003");
    expect(left([back, edit("5")], back.id)).toBeNull();
    expect(left([back], back.id)).toBeNull();
    expect(left([back, edit("6")], "edit")).toBeNull();
  });
});

describe("planStepBack", () => {
  it("undoes everything after a point, newest first, skipping published and undone changes", () => {
    const changes = [
      si("TEST-SI-001", "baseline", "5", "6", { seq: 1, id: "p", releaseId: "r1" }),
      si("TEST-SI-001", "baseline", "6", "7", { seq: 2, id: "a" }),
      si("TEST-SI-002", "baseline", "5", "8", { seq: 3, id: "b" }),
      si("TEST-SI-002", "name", "Alpha two", "x", { seq: 4, id: "u", undone: true }),
      si("TEST-SI-001", "quantTarget", "10", "11", { seq: 5, id: "c" }),
    ];
    expect(planStepBack(changes, 2)).toEqual({ ids: ["c", "b"], to: 2 });
    expect(planStepBack(changes, 5)).toEqual({ ids: [], to: 5 });
  });

  it("steps back past a batch that runs across the point", () => {
    const changes = [
      si("TEST-SI-001", "baseline", "5", "6", { seq: 1, id: "a" }),
      si("TEST-SI-001", "teamLead", "Lee Lead", "Kim", { seq: 2, id: "b1", batchId: "deck" }),
      si("TEST-SI-002", "teamLead", "Lee Lead", "Kim", { seq: 3, id: "b2", batchId: "deck" }),
      si("TEST-SI-002", "baseline", "5", "9", { seq: 4, id: "c" }),
    ];
    expect(planStepBack(changes, 2)).toEqual({ ids: ["c", "b2", "b1"], to: 1 });
  });
});

describe("planRedo", () => {
  it("adds an undone change again while its field still holds the value it started from", () => {
    const a = si("TEST-SI-001", "quantTarget", "10", "12", { undone: true });
    const { state } = replay(base(), [a]);
    expect(planRedo(state, [a], a.id)).toEqual({ ok: true, batch: false, changes: [{ entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "10", after: "12" }] });
  });

  it("refuses when the field changed since, or the change is published or active", () => {
    const a = si("TEST-SI-001", "quantTarget", "10", "12", { undone: true });
    const b = si("TEST-SI-001", "quantTarget", "10", "13");
    const { state } = replay(base(), [a, b]);
    expect(planRedo(state, [a, b], a.id)).toEqual({ ok: false, reason: "changed-since", id: a.id, current: "13" });
    expect(planRedo(state, [a, b], b.id)).toEqual({ ok: false, reason: "not-undone" });
    const p = si("TEST-SI-001", "baseline", "5", "6", { releaseId: "r1", undone: true });
    expect(planRedo(state, [p], p.id)).toEqual({ ok: false, reason: "published" });
  });

  it("brings a batch member's whole batch back, in order, as undo took it", () => {
    const one = si("TEST-SI-001", "teamLead", "Lee Lead", "Kim Lead", { batchId: "deck", undone: true });
    const two = si("TEST-SI-002", "teamLead", "Lee Lead", "Kim Lead", { batchId: "deck", undone: true });
    const other = si("TEST-SI-002", "baseline", "5", "6", { undone: true });
    const { state } = replay(base(), [one, two, other]);
    const redo = planRedo(state, [one, two, other], two.id);
    expect(redo).toMatchObject({ ok: true, batch: true });
    expect(redo.ok && redo.changes.map((c) => c.key)).toEqual(["TEST-SI-001", "TEST-SI-002"]);
    // One member's field changed since: the whole batch is refused, naming it.
    const moved = si("TEST-SI-002", "teamLead", "Lee Lead", "Max Lead");
    const { state: later } = replay(base(), [one, two, moved]);
    expect(planRedo(later, [one, two, moved], one.id)).toEqual({ ok: false, reason: "changed-since", id: two.id, current: "Max Lead" });
  });

  it("refuses a creation whose SI exists again", () => {
    const add: NewSi = { sourceKey: null, fields: { name: "New", strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } };
    const create = si("TEST-SI-001", "create", null, add, { undone: true });
    const { state } = replay(base(), [create]);
    expect(planRedo(state, [create], create.id)).toMatchObject({ ok: false, reason: "changed-since" });
  });
});

describe("restoreChanges", () => {
  it("turns the draft back into an earlier version, retiring SIs created since and never deleting", () => {
    const version = base();
    const add: NewSi = { sourceKey: "alpha:three", fields: { name: "Alpha three", strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] } };
    const { state: draft } = replay(version, [
      si("TEST-SI-001", "name", "Alpha one", "Alpha first"),
      si("TEST-SI-001", "milestones", tables.milestones, []),
      si("TEST-SI-002", "retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged" }),
      si("TEST-SI-003", "unretire", { retiredAt: "2026-10-01", retiredReason: "Done" }, null),
      si("TEST-SI-004", "create", null, add),
      change({ entity: "AREA", key: "BETA", field: "owner", before: "Bo Owner", after: "Cy Owner" }),
      change({ entity: "KPI", key: "TEST:ALPHA", field: "target", before: "100", after: "120" }),
    ]);
    const { changes, problems } = restoreChanges(draft, version, { number: 1, effectiveDate: "2026-12-05" });
    expect(problems).toEqual([]);
    expect(changes.map((c) => `${c.entity} ${c.key} ${c.field}`)).toEqual([
      "INITIATIVE TEST-SI-001 name",
      "INITIATIVE TEST-SI-001 milestones",
      "INITIATIVE TEST-SI-002 unretire",
      "INITIATIVE TEST-SI-003 retire",
      "INITIATIVE TEST-SI-004 retire",
      "AREA BETA owner",
      "KPI TEST:ALPHA target",
    ]);
    expect(changes.find((c) => c.key === "TEST-SI-004")?.after).toEqual({ retiredAt: "2026-12-05", retiredReason: "Restored to version 1." });

    // Applied to the draft, the restore gives the version back on every draft field.
    const restored = structuredClone(draft);
    for (const c of changes) expect(applyChange(restored, c)).toBeNull();
    const { "TEST-SI-004": created, ...rest } = restored.sis;
    expect(created.retiredAt).toBe("2026-12-05");
    expect({ ...restored, sis: rest }).toEqual(version);
    expect(diffSnapshots(restored, version, { retiredAt: "2026-12-05", retiredReason: "x" }).changes).toEqual([]);
  });

  it("brings an SI back retired with its other values as last published, so the draft stays publishable", () => {
    const version = base();
    const old = version.sis["TEST-SI-003"].fields.name;
    // Since version 4: brought back and renamed live (the base), then renamed again in the draft.
    const published = structuredClone(version);
    published.sis["TEST-SI-003"] = { ...published.sis["TEST-SI-003"], retiredAt: null, retiredReason: null, fields: { ...published.sis["TEST-SI-003"].fields, name: "Renamed live" } };
    const { state: draft } = replay(published, [si("TEST-SI-003", "name", "Renamed live", "Renamed in draft")]);
    const { changes, problems } = restoreChanges(draft, version, { number: 4, effectiveDate: "2026-12-05", base: published });
    expect(changes.map((c) => `${c.key} ${c.field} ${JSON.stringify(c.after)}`)).toEqual(['TEST-SI-003 retire {"retiredAt":"2026-10-01","retiredReason":"Done"}', 'TEST-SI-003 name "Renamed live"']);
    expect(problems).toEqual(["TEST-SI-003 is retired in version 4: it comes back retired, with its name as last published, not as in version 4."]);
    expect(old).not.toBe("Renamed live");
    // Without a base (no published values to go back to), the draft's values stay.
    expect(restoreChanges(draft, version, { number: 4, effectiveDate: "2026-12-05" }).changes.map((c) => c.field)).toEqual(["retire"]);
  });

  it("resets an SI the version doesn't have to its last published values when it retires it, so the draft stays publishable", () => {
    const version = base();
    const published = base();
    published.sis["TEST-SI-004"] = structuredClone(published.sis["TEST-SI-001"]);
    published.sis["TEST-SI-004"].sourceKey = "alpha:four";
    const draft = structuredClone(published);
    draft.sis["TEST-SI-004"].fields.name = "Edited in the draft";
    draft.sis["TEST-SI-004"].tables.milestones = [];
    // Created in the draft and never published: nothing to reset it to.
    draft.sis["TEST-SI-005"] = { ...structuredClone(draft.sis["TEST-SI-004"]), sourceKey: "alpha:five" };
    const { changes, problems } = restoreChanges(draft, version, { number: 1, effectiveDate: "2026-12-05", base: published });
    expect(problems).toEqual([]);
    expect(changes.map((c) => `${c.key} ${c.field}`)).toEqual(["TEST-SI-004 retire", "TEST-SI-005 retire", "TEST-SI-004 name", "TEST-SI-004 milestones"]);
    for (const c of changes) expect(applyChange(draft, c)).toBeNull();
    expect(draft.sis["TEST-SI-004"].fields).toEqual(published.sis["TEST-SI-004"].fields);
    expect(draft.sis["TEST-SI-004"].tables).toEqual(published.sis["TEST-SI-004"].tables);
  });

  it("reports what a restore can't make instead of creating it", () => {
    const version = base();
    const draft = base();
    delete draft.sis["TEST-SI-002"];
    delete draft.areas.BETA;
    const { problems } = restoreChanges(draft, version, { number: 1, effectiveDate: "2026-12-05" });
    expect(problems).toEqual(["TEST-SI-002 is in the version but not in the draft; a restore can't create it.", "Area BETA is not in the draft; the draft doesn't create or delete it."]);
  });

  it("keeps the draft's reason when both retire on the same day", () => {
    const draft = base();
    draft.sis["TEST-SI-003"].retiredReason = "Merged into TEST-SI-001";
    expect(restoreChanges(draft, base(), { number: 1, effectiveDate: "2026-12-05" }).changes).toEqual([]);
    // A different day is restored, with the version's reason.
    draft.sis["TEST-SI-003"].retiredAt = "2026-11-24";
    expect(restoreChanges(draft, base(), { number: 1, effectiveDate: "2026-12-05" }).changes).toEqual([
      { entity: "INITIATIVE", key: "TEST-SI-003", field: "retire", before: { retiredAt: "2026-11-24", retiredReason: "Merged into TEST-SI-001" }, after: { retiredAt: "2026-10-01", retiredReason: "Done" } },
    ]);
  });

  it("fills a same-day draft retirement that has no reason", () => {
    const draft = base();
    draft.sis["TEST-SI-003"].retiredReason = "  ";
    expect(restoreChanges(draft, base(), { number: 1, effectiveDate: "2026-12-05" }).changes).toEqual([
      { entity: "INITIATIVE", key: "TEST-SI-003", field: "retire", before: { retiredAt: "2026-10-01", retiredReason: "  " }, after: { retiredAt: "2026-10-01", retiredReason: "Done" } },
    ]);
    const version = base();
    version.sis["TEST-SI-003"].retiredReason = null;
    draft.sis["TEST-SI-003"].retiredReason = null;
    expect(restoreChanges(draft, version, { number: 1, effectiveDate: "2026-12-05" }).changes).toEqual([
      { entity: "INITIATIVE", key: "TEST-SI-003", field: "retire", before: { retiredAt: "2026-10-01", retiredReason: null }, after: { retiredAt: "2026-10-01", retiredReason: "Restored to version 1." } },
    ]);
  });

  it("reports a version value the draft would refuse instead of restoring it", () => {
    const version = base();
    version.sis["TEST-SI-001"].fields.quantTarget = "x".repeat(600);
    version.areas.BETA.owner = "";
    const { changes, problems } = restoreChanges(base(), version, { number: 1, effectiveDate: "2026-12-05" });
    expect(changes).toEqual([]);
    expect(problems).toEqual(["TEST-SI-001 quantTarget: quantTarget is longer than 500 characters. Not restored.", "Area BETA owner: owner can't be empty. Not restored."]);
  });

  it("gives a retirement recorded without a reason the restore's reason, so it can be published", () => {
    const version = base();
    version.sis["TEST-SI-002"] = { ...version.sis["TEST-SI-002"], retiredAt: "2026-09-01", retiredReason: null };
    const { changes, problems } = restoreChanges(base(), version, { number: 2, effectiveDate: "2026-12-05" });
    expect(problems).toEqual([]);
    expect(changes).toEqual([{ entity: "INITIATIVE", key: "TEST-SI-002", field: "retire", before: { retiredAt: null, retiredReason: null }, after: { retiredAt: "2026-09-01", retiredReason: "Restored to version 2." } }]);
    expect(validateChange(changes[0])).toBeNull();
    // A draft SI retired the same day without a reason gets one too (the export requires it).
    expect(restoreChanges(version, version, { number: 2, effectiveDate: "2026-12-05" }).changes).toEqual([
      { entity: "INITIATIVE", key: "TEST-SI-002", field: "retire", before: { retiredAt: "2026-09-01", retiredReason: null }, after: { retiredAt: "2026-09-01", retiredReason: "Restored to version 2." } },
    ]);
  });

  it("refuses a version 1 snapshot, which would bring back every retired SI", () => {
    const v1 = { ...base(), version: 1 as const };
    expect(restoreChanges(base(), v1, { number: 1, effectiveDate: "2026-12-05" })).toEqual({ changes: [], problems: ["Version 1 has no published snapshot (snapshot version 1), so it can't be restored."] });
  });

  it("leaves SI status alone", () => {
    const draft = base();
    draft.sis["TEST-SI-001"].fields.status = "OFF_TRACK";
    expect(restoreChanges(draft, base(), { number: 1, effectiveDate: "2026-12-05" }).changes).toEqual([]);
  });
});

describe("snapshots", () => {
  it("builds a version 2 snapshot the importer reads back, with a hash that ignores key order", () => {
    const rows = {
      sis: [{ code: "TEST-SI-002", sourceKey: "alpha:two", retiredAt: new Date("2026-11-24T00:00:00.000Z"), retiredReason: "Merged", fields: fields("Alpha two", "ALPHA"), tables }],
      areas: [{ code: "ALPHA", fields: { name: "Alpha", order: 1 } }],
      kpis: [{ metricKey: "TEST:ALPHA", fields: { name: "Alpha units", target: "100" } }],
    };
    const snapshot = snapshotFromRows(rows);
    expect(snapshot.version).toBe(2);
    expect(snapshot.sis["TEST-SI-002"]).toMatchObject({ retiredAt: "2026-11-24", retiredReason: "Merged", sourceKey: "alpha:two" });
    expect(readSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    const reordered = JSON.parse(stableJson(snapshot)) as ImportSnapshot;
    expect(snapshotHash(reordered)).toBe(snapshotHash(snapshot));
    expect(stableJson({ b: 1, a: [{ d: undefined, c: 2 }] })).toBe('{"a":[{"c":2,"d":null}],"b":1}');
    expect(snapshotHash({ ...snapshot, areas: { ALPHA: { name: "Alpha", order: 2 } } })).not.toBe(snapshotHash(snapshot));
  });

  it("reads a value at any target, and undefined where there is none", () => {
    const state = base();
    expect(valueAt(state, { entity: "INITIATIVE", key: "TEST-SI-003", field: "retire" })).toEqual({ retiredAt: "2026-10-01", retiredReason: "Done" });
    expect(valueAt(state, { entity: "INITIATIVE", key: "TEST-SI-009", field: "create" })).toBeNull();
    expect(valueAt(state, { entity: "INITIATIVE", key: "TEST-SI-009", field: "name" })).toBeUndefined();
    expect(valueAt(state, { entity: "KPI", key: "TEST:ALPHA", field: "target" })).toBe("100");
  });
});
