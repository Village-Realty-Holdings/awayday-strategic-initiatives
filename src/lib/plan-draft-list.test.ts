import { describe, expect, it } from "vitest";
import type { ImportSnapshot } from "./charter-import-plan";
import type { DraftAccess } from "./plan-draft-access";
import { showValue } from "@/app/(app)/plan/draft/show-value";
import { ROW_RULES, type DraftChange } from "./plan-draft";
import type { Tx } from "./plan-draft-load";
import { cellText, changeWhere, draftFreshness, filterQuery, COLUMNS, fullValue, loadConfirm, namesAt, readFilters, rowActions, rowLines, targetLabel } from "./plan-draft-list";

// The Changes list's filters, labels and row actions. Test fixtures only: neutral codes, not business data.
const state = { version: 2, sis: { "T-1": { fields: { name: "New name", strategicArea: "ALPHA" } }, "T-2": { fields: { name: "Two", strategicArea: "BETA" } } }, areas: { ALPHA: { name: "Alpha" }, BETA: { name: "Beta" } }, kpis: {} } as unknown as ImportSnapshot;
const base = { ...state, sis: { "T-1": { fields: { name: "Old name", strategicArea: "ALPHA" } }, "T-2": { fields: { name: "Two", strategicArea: "BETA" } } } } as unknown as ImportSnapshot;
const change = (seq: number, key: string, field: string, over: Partial<DraftChange> = {}): DraftChange => ({ id: `c${seq}`, seq, batchId: null, entity: "INITIATIVE", key, field, before: "b", after: "a", source: "MANUAL", undone: false, releaseId: null, ...over });
const access = (over: Partial<DraftAccess>): DraftAccess => ({ userId: "me", admin: false, editor: false, app: true, leads: new Set(), ...over });

describe("filters", () => {
  it("reads known filters and ignores the rest", () => {
    expect(readFilters({ pillar: "ALPHA", group: "nope", source: "DECK", state: "toString", page: "-2", q: " x ", evil: "1" })).toEqual({ pillar: "ALPHA", si: undefined, group: undefined, source: "DECK", by: undefined, state: "open", q: "x", page: 1 });
    expect(filterQuery(readFilters({ si: "T&1", page: "3" }))).toBe("?si=T%261&page=3");
    expect(filterQuery(readFilters({}))).toBe("");
  });

  it("asks the database for each one", () => {
    const where = (f: object) => JSON.stringify(changeWhere("d", "T", state, { state: "all", ...f }));
    expect(where({ pillar: "ALPHA" })).toContain('"targetKey":{"in":["T-1"]}');
    expect(where({ pillar: "ALPHA" })).toContain('"T:ALPHA"');
    expect(where({ group: "charter" })).toContain("notIn");
    expect(where({ group: "pillar" })).toContain('["AREA","KPI"]');
    expect(where({ group: "retirement" })).toContain("unretire");
    expect(where({ state: "undone" })).toContain("undoneAt");
    expect(where({ by: "Dana" })).toContain('"createdBy":"Dana"');
  });
});

describe("labels", () => {
  it("names an SI as it was when the change was made", () => {
    const names = namesAt({ base, changes: [change(1, "T-1", "quantTarget"), change(2, "T-1", "name", { after: "New name" }), change(3, "T-1", "baseline")] });
    expect(names.at("c1", "T-1")).toBe("Old name");
    expect(names.at("c2", "T-1")).toBe("Old name");
    expect(names.at("c3", "T-1")).toBe("New name");
    expect(targetLabel({ id: "c1", entity: "INITIATIVE", targetKey: "T-1", field: "quantTarget" }, { state }, names)).toMatchObject({ pillar: "Alpha", subject: "T-1, Old name" });
    expect(targetLabel({ id: "x", entity: "KPI", targetKey: "T:BETA", field: "target" }, { state }, names)).toMatchObject({ pillar: "Beta", subject: "Measure T:BETA" });
  });

  it("shows a table's rows by column, in one order, so no two different rows read the same", () => {
    expect(Object.entries(COLUMNS).map(([t, c]) => [t, Object.keys(c)])).toEqual(Object.entries(ROW_RULES).map(([t, c]) => [t, Object.keys(c)]));
    expect(fullValue([{ risk: "A risk", owner: "Lee Lead" }], 8000, "risks")).toBe("Risk: A risk / Mitigation: — / Owner: Lee Lead");
    expect(fullValue([{ owner: null, mitigation: "Lee Lead", risk: "A risk" }], 8000, "risks")).toBe("Risk: A risk / Mitigation: Lee Lead / Owner: —");
    expect(rowLines("dependencies", [{ byWhen: "Q1", dueAt: null, owner: "IT", title: "Data" }])).toEqual(["Need: Data / From whom: IT / Due: — / By when: Q1"]);
    expect(rowLines("milestones", [{ dueAt: "2027-01-31", title: "Go", owner: "" }])).toEqual(["Milestone: Go / Owner: — / Due: 2027-01-31"]);
    // A line break in a cell is shown, not followed.
    expect(rowLines("risks", [{ risk: "R1\nR2" }])).toEqual(["Risk: R1⏎R2 / Mitigation: — / Owner: —"]);
    // Text that looks like the next column, a blank cell or a line break is quoted.
    const lines = [{ risk: "A", mitigation: "B / Owner: C" }, { risk: "A", mitigation: "B", owner: "C" }, { risk: "A / Mitigation: B", owner: "C" }, { risk: "—" }, { risk: "R1⏎R2" }, { risk: "R1\nR2" }, { risk: '"—"' }].map((r) => rowLines("risks", [r])[0]);
    expect(new Set(lines).size).toBe(lines.length);
    expect(lines[0]).toBe('Risk: A / Mitigation: "B / Owner: C" / Owner: —');
    // So is a column's own name, whatever its colon, and a slash's look-alikes and the braille blank.
    for (const risk of ["A Owner: C", "A owner : C", "A OWNER\uFF1A C", "A Owner\u2236 C", "A Due: 2027", "A \u2215 B", "A\u2044B", "A \uFF0F B", "A \u29F8 B", "A\u2800/\u2800B", "\u2800"]) expect(rowLines("risks", [{ risk }])).toEqual([`Risk: ${JSON.stringify(risk)} / Mitigation: — / Owner: —`]);
    for (const risk of ["Ownership: C", "and/or", "The owner is C"]) expect(rowLines("risks", [{ risk }])).toEqual([`Risk: ${risk} / Mitigation: — / Owner: —`]);
    // A part of a cell is quoted when the whole is, or when the part alone could pass for something else.
    expect([cellText("A", "A / B"), cellText("— A", "B — A"), cellText("  ", "A  B"), cellText("A\nB"), cellText("")]).toEqual(['"A"', '"— A"', '"  "', "A⏎B", "—"]);
    expect(fullValue([], 8000, "risks")).toBe("(no rows)");
    expect(fullValue("text", 8000, "name")).toBe("text");
  });

  it("shows a value in full, bounded", () => {
    expect(fullValue([{ risk: "A", owner: null }, { risk: "B", owner: "O" }])).toBe("A\nB · O");
    expect(fullValue("x".repeat(9000))).toHaveLength(8000);
    expect(fullValue(null)).toBe("(blank)");
    // Text that says so itself is told apart from a cleared field.
    const blanks = [null, "(blank)", '"(blank)"', "(Blank)"];
    for (const show of [(v: unknown) => fullValue(v), showValue]) {
      expect(show("(blank)")).toBe('"(blank)"');
      expect(new Set(blanks.map(show)).size).toBe(blanks.length);
    }
  });
});

describe("row actions", () => {
  const changes = [change(1, "T-1", "name"), change(2, "T-1", "name"), change(3, "T-2", "name", { undone: true }), change(4, "T-2", "quantTarget", { source: "RESTORE", undone: true })];
  const by = new Map([["c1", "me"], ["c2", "other"]]);
  const act = (a: DraftAccess, i: number) => rowActions(a, { state, base, changes }, by)(changes[i]);

  it("offers an undo that takes later changes only to someone who may undo them all", () => {
    expect(act(access({ admin: true }), 0)).toMatchObject({ undo: "cascade", undoCount: 2, stepBack: 1 });
    expect(act(access({ editor: true }), 1)).toMatchObject({ undo: "free", stepBack: 0 });
    expect(act(access({ leads: new Set(["T-1"]) }), 0)).toMatchObject({ undo: "cascade", stepBack: 1 });
    expect(act(access({ leads: new Set(["T-2"]) }), 0)).toMatchObject({ undo: null, stepBack: 0 });
    expect(act(access({}), 1)).toMatchObject({ undo: null, redo: false, stepBack: 0 });
  });

  it("offers a redo to whoever may make the change, and a restore's only to admins", () => {
    expect(act(access({ leads: new Set(["T-2"]) }), 2).redo).toBe(true);
    expect(act(access({ leads: new Set(["T-1"]) }), 2).redo).toBe(false);
    expect(act(access({ editor: true }), 3).redo).toBe(false);
    expect(act(access({ admin: true }), 3).redo).toBe(true);
  });

  it("offers no redo of a deck's change to anyone but admins", () => {
    const deck = [change(1, "T-1", "name", { source: "DECK", undone: true })];
    const redo = (a: DraftAccess) => rowActions(a, { state, base, changes: deck }, by)(deck[0]).redo;
    expect([redo(access({ editor: true })), redo(access({ leads: new Set(["T-1"]) })), redo(access({ admin: true }))]).toEqual([false, false, true]);
  });

  it("offers no redo of an edit to an SI retired in the draft, unless the redo brings it back too", () => {
    const published = { ...base, sis: { ...base.sis, "T-1": { ...base.sis["T-1"], tables: { risks: [] } } } } as unknown as ImportSnapshot;
    const retired = { ...state, sis: { ...state.sis, "T-1": { ...state.sis["T-1"], retiredAt: "2026-11-24" } } } as unknown as ImportSnapshot;
    const edits = [change(1, "T-1", "quantTarget", { undone: true }), change(2, "T-1", "risks", { undone: true }), change(3, "T-2", "quantTarget", { undone: true }), change(4, "T-1", "unretire", { undone: true, batchId: "b" }), change(5, "T-1", "quantTarget", { undone: true, batchId: "b" })];
    const act = rowActions(access({ admin: true }), { state: retired, base: published, changes: edits }, by);
    expect(edits.map((c) => act(c).redo)).toEqual([false, false, true, true, true]);
  });

  it("offers no redo the server would refuse: an AI-inferred value while AI is off, a retirement of an SI the draft has edited", () => {
    const ai = [change(1, "T-2", "name", { source: "DECK", undone: true, aiInferred: true })];
    const redo = (aiOn: boolean) => rowActions(access({ admin: true }), { state, base, changes: ai }, by, { aiOn })(ai[0]).redo;
    expect([redo(true), redo(false)]).toEqual([true, false]);
    const tables = { risks: [], dependencies: [], milestones: [] };
    const si = (name: string) => ({ fields: { name, strategicArea: "ALPHA" }, tables, retiredAt: null });
    const published = { ...base, sis: { "T-1": si("One") } } as unknown as ImportSnapshot;
    const edited = { ...base, sis: { "T-1": si("Edited in the draft") } } as unknown as ImportSnapshot;
    const retire = [change(1, "T-1", "retire", { undone: true })];
    const over = (now: ImportSnapshot) => rowActions(access({ admin: true }), { state: now, base: published, changes: retire }, by)(retire[0]).redo;
    expect([over(published), over(edited)]).toEqual([true, false]);
  });

  it("says when an undo would take more changes than one call may, and where a step back wouldn't", async () => {
    const many = Array.from({ length: 501 }, (_, i) => change(i + 1, "T-1", "name"));
    const act = rowActions(access({ admin: true }), { state, base, changes: many }, new Map());
    expect(act(many[0])).toMatchObject({ undo: "too-many", undoCount: 501 });
    expect(act(many[1])).toMatchObject({ undo: "cascade", undoCount: 500 });
    const tx = { planChange: { findMany: async () => [] } } as unknown as Tx;
    const loaded = { state, base, changes: many } as never;
    expect(await loadConfirm(tx, loaded, access({ admin: true }), { undo: "c1" })).toMatchObject({ tooMany: true });
    expect(await loadConfirm(tx, loaded, access({ admin: true }), { undo: "c2" })).toMatchObject({ tooMany: false });
    expect(await loadConfirm(tx, loaded, access({ admin: true }), { back: 0 })).toMatchObject({ tooMany: false });
  });

  it("offers nothing on a published change", () => {
    expect(rowActions(access({ admin: true }), { state, base, changes }, by)(change(9, "T-1", "name", { releaseId: "r" }))).toMatchObject({ undo: null, redo: false, stepBack: 0 });
  });
});

describe("freshness", () => {
  it("asks the database for a few names, grouped, and only when something was added", async () => {
    const asked: unknown[] = [];
    const tx = { planDraft: { findUnique: async () => ({ id: "d", revision: 7, nextSeq: 4 }) }, planChange: { groupBy: async (q: unknown) => (asked.push(q), [{ createdBy: "Dana" }]) } } as unknown as Tx;
    expect(await draftFreshness(tx, "p", 4)).toEqual({ revision: 7, added: 0, by: [] });
    expect(asked).toEqual([]);
    expect(await draftFreshness(tx, "p", 1)).toEqual({ revision: 7, added: 3, by: ["Dana"] });
    expect(asked).toMatchObject([{ by: ["createdBy"], take: 5 }]);
  });
});
