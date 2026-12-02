import { describe, expect, it } from "vitest";
import type { SnapshotSi } from "./charter-import-plan";
import { areaChanges, charterChanges, FORM_FIELDS, formTables, readShownArea, readShownCharter, shownCharter, tableChange, type FormField } from "./plan-draft-form";

// What a saved charter or pillar form changes in the plan draft. Test fixtures only: neutral codes, not business data.
const si = {
  fields: { name: "Alpha one", strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: "Line one.\nLine two. ", quantMetric: "A metric", quantTarget: "10", baseline: "5", ebitdaValue: null, investmentCost: null, status: "ON_TRACK" },
  tables: {
    risks: [{ risk: "A risk", mitigation: null, owner: "Lee Lead" }],
    dependencies: [{ title: "A need", owner: "Finance", dueAt: "2026-10-30", byWhen: null }, { title: "Another", owner: null, dueAt: null, byWhen: "Q1 2027" }],
    milestones: [{ title: "First", owner: null, dueAt: "2026-12-01" }],
  },
  sourceKey: "alpha:one",
  retiredAt: null,
  retiredReason: null,
} as unknown as SnapshotSi;
const shown = shownCharter(si);
/** What the browser posts for an untouched form: text boxes send CRLF and forms trim. */
const untouched = () => ({
  fields: Object.fromEntries(FORM_FIELDS.map((f) => [f, shown.fields[f]?.replace(/\n/g, "\r\n").trim() ?? null])) as Record<FormField, string | null>,
  tables: Object.fromEntries(Object.entries(formTables(shown.tables)).map(([t, rows]) => [t, JSON.stringify(rows)])),
});

describe("charterChanges", () => {
  it("changes nothing for an untouched form", () => {
    expect(charterChanges("TEST-SI-001", shown, untouched())).toEqual({ changes: [] });
  });

  it("takes only what the person changed, expecting what they saw", () => {
    const post = untouched();
    post.fields.quantTarget = " 12 ";
    post.fields.baseline = null;
    expect(charterChanges("TEST-SI-001", shown, post)).toEqual({
      changes: [
        { entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "10", after: "12", expectedBefore: "10" },
        { entity: "INITIATIVE", key: "TEST-SI-001", field: "baseline", before: "5", after: null, expectedBefore: "5" },
      ],
    });
  });

  it("keeps the stored values of rows the person left alone", () => {
    const rows = formTables(shown.tables).dependencies;
    const c = tableChange("dependencies", shown.tables.dependencies, JSON.stringify([rows[1], { need: "New need", fromWhom: "", byWhen: "Q2 2027" }]));
    expect(c).toEqual({ rows: [shown.tables.dependencies[1], { title: "New need", owner: null, dueAt: "2027-06-30", byWhen: "Q2 2027" }] });
  });

  it("refuses a table that can't be read or is too long, and leaves one that wasn't posted", () => {
    expect(tableChange("risks", shown.tables.risks, "")).toMatchObject({ error: expect.stringContaining("couldn't be read") });
    expect(tableChange("risks", shown.tables.risks, "{}")).toHaveProperty("error");
    expect(tableChange("risks", shown.tables.risks, JSON.stringify(Array.from({ length: 51 }, () => ({ risk: "r" }))))).toMatchObject({ error: expect.stringContaining("At most 50") });
    expect(charterChanges("TEST-SI-001", shown, { fields: untouched().fields, tables: {} })).toEqual({ changes: [] });
    // Emptied by hand is a change.
    expect(tableChange("risks", shown.tables.risks, "[]")).toEqual({ rows: [] });
  });
});

describe("the hidden values", () => {
  it("reads back what a form showed, and nothing else", () => {
    expect(readShownCharter(JSON.stringify(shown))).toEqual(shown);
    for (const bad of [null, "", "nope", "{}", JSON.stringify({ ...shown, fields: { ...shown.fields, name: 1 } }), JSON.stringify({ ...shown, tables: { risks: "x" } })]) expect(readShownCharter(bad)).toBeNull();
    expect(readShownArea(JSON.stringify({ name: "Alpha", goal: null, owner: "O" }))).toEqual({ name: "Alpha", goal: null, owner: "O" });
    expect(readShownArea(JSON.stringify({ name: "Alpha" }))).toBeNull();
  });

  it("makes pillar changes from what changed", () => {
    expect(areaChanges("ALPHA", { name: "Alpha", goal: "Grow.", owner: "O" }, { name: "Alpha", goal: "Grow more.", owner: "O " })).toEqual([{ entity: "AREA", key: "ALPHA", field: "goal", before: "Grow.", after: "Grow more.", expectedBefore: "Grow." }]);
  });
});
