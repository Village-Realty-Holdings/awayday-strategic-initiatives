import { describe, expect, it } from "vitest";
import type { ImportSnapshot } from "./charter-import-plan";
import type { DraftAccess } from "./plan-draft-access";
import type { DraftChange } from "./plan-draft";
import { changeWhere, filterQuery, fullValue, namesAt, readFilters, rowActions, targetLabel } from "./plan-draft-list";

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

  it("shows a value in full, bounded", () => {
    expect(fullValue([{ risk: "A", owner: null }, { risk: "B", owner: "O" }])).toBe("A\nB · O");
    expect(fullValue("x".repeat(9000))).toHaveLength(8000);
    expect(fullValue(null)).toBe("(blank)");
  });
});

describe("row actions", () => {
  const changes = [change(1, "T-1", "name"), change(2, "T-1", "name"), change(3, "T-2", "name", { undone: true }), change(4, "T-2", "quantTarget", { source: "RESTORE", undone: true })];
  const by = new Map([["c1", "me"], ["c2", "other"]]);
  const act = (a: DraftAccess, i: number) => rowActions(a, changes, by, changes[i]);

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

  it("offers nothing on a published change", () => {
    expect(rowActions(access({ admin: true }), changes, by, change(9, "T-1", "name", { releaseId: "r" }))).toMatchObject({ undo: null, redo: false, stepBack: 0 });
  });
});
