import { describe, expect, it } from "vitest";
import type { CharterExport } from "./charter-export";
import { charterExport, exportItem } from "./charter-import-fixtures";
import {
  formatImportPlan,
  incomingSiFields,
  incomingTables,
  parseDecisionsFile,
  parseImportArgs,
  planCharterImport,
  readSnapshot,
  readyToApply,
  snapshotFromExport,
  type CurrentSi,
  type Decisions,
  type PlanInput,
} from "./charter-import-plan";

// The charter import's decisions, against synthetic exports and stored state:
// what is written, what is flagged for an explicit decision, what stops the
// import, and that nothing is ever deleted.

const none: Decisions = { accept: [], keep: [] };

/** The stored SI exactly as an import of `item` would have left it. */
function storedFrom(data: CharterExport, code: string, over: Partial<CurrentSi> = {}): CurrentSi {
  const item = data.initiatives.find((i) => i.code === code)!;
  const fields = incomingSiFields(item);
  return {
    code,
    name: item.name,
    planCode: data.plan.code,
    sourceKey: item.sourceKey,
    sourceManaged: true,
    retiredAt: null,
    fields: {
      name: fields.name,
      strategicArea: fields.strategicArea,
      teamLead: fields.teamLead,
      secondaryLead: fields.secondaryLead,
      valueWhenComplete: fields.valueWhenComplete ?? null,
      quantMetric: fields.quantMetric,
      quantTarget: fields.quantTarget,
      baseline: fields.baseline,
      ebitdaValue: fields.ebitdaValue,
      investmentCost: fields.investmentCost,
      status: fields.status ?? null,
    },
    tables: incomingTables(item),
    ...over,
  };
}

/** A database left exactly by importing `prior`, now importing `next`. */
function input(prior: CharterExport, next: CharterExport, over: Partial<PlanInput> = {}): PlanInput {
  return {
    data: next,
    sis: prior.initiatives.map((i) => storedFrom(prior, i.code)),
    areas: prior.areas.map((a) => ({
      code: a.code,
      fields: { kind: a.kind, name: a.name, goal: a.goal, kpiName: a.kpiName ?? null, kpiTarget: a.kpiTarget ?? null, owner: a.owner, order: a.order },
    })),
    kpis: prior.areas.filter((a) => a.kpiName).map((a) => ({ metricKey: `${prior.plan.code}:${a.code}`, fields: { name: a.kpiName, target: a.kpiTarget ?? null } })),
    prior: { source: "baseline", snapshot: snapshotFromExport(prior) },
    decisions: none,
    ...over,
  };
}

describe("planCharterImport", () => {
  it("re-importing the same export changes nothing and flags nothing", () => {
    const data = charterExport();
    const plan = planCharterImport(input(data, data));
    expect(plan.initiatives.map((i) => i.kind)).toEqual(["unchanged", "unchanged"]);
    expect(plan.areas.map((a) => a.kind)).toEqual(["unchanged", "unchanged"]);
    expect(plan.kpis.map((k) => k.kind)).toEqual(["unchanged"]);
    expect(plan.flags).toEqual([]);
    expect(plan.errors).toEqual([]);
    expect(readyToApply(plan)).toBe(true);
  });

  it("writes a deck change the app never touched, without asking", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [exportItem({ target: "25", name: "Renamed test initiative" }), prior.initiatives[1]] });
    const plan = planCharterImport(input(prior, next));
    expect(plan.flags).toEqual([]);
    expect(plan.initiatives[0]).toMatchObject({
      kind: "update",
      changes: [
        { field: "name", from: "First test initiative", to: "Renamed test initiative" },
        { field: "quantTarget", from: "20", to: "25" },
      ],
      write: { fields: { name: "Renamed test initiative", quantTarget: "25" }, tables: [], restore: false },
    });
  });

  it("flags every lead change for review, even one the app never edited", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [exportItem({ siLead: "New Lead", eltSponsor: "New Sponsor" }), prior.initiatives[1]] });
    const plan = planCharterImport(input(prior, next));
    expect(plan.flags.map((f) => [f.key, f.reason, f.current, f.incoming, f.decision])).toEqual([
      ["TEST-SI-001:teamLead", "lead-conflict", "Lee Lead", "New Lead", null],
      ["TEST-SI-001:secondaryLead", "lead-conflict", "Sam Sponsor", "New Sponsor", null],
    ]);
    expect(plan.initiatives[0].write.fields).toEqual({});
    expect(plan.initiatives[0].held.map((c) => c.field)).toEqual(["teamLead", "secondaryLead"]);
    expect(readyToApply(plan)).toBe(false);
  });

  it("reads a published version (snapshot v2) as the prior exactly as a v1 snapshot", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [exportItem({ target: "25" }), prior.initiatives[1]] });
    const edited = input(prior, next);
    edited.sis[0] = { ...edited.sis[0], fields: { ...edited.sis[0].fields, quantTarget: "22 (agreed in review)" } };
    const v1 = snapshotFromExport(prior);
    const v2 = { ...v1, version: 2 as const, sis: Object.fromEntries(Object.entries(v1.sis).map(([code, si]) => [code, { ...si, sourceKey: `alpha:${code}`, retiredAt: null, retiredReason: null }])) };
    const fromV2 = planCharterImport({ ...edited, prior: { source: "snapshot", snapshot: v2 } });
    expect(fromV2.flags).toEqual(planCharterImport(edited).flags);
    expect(fromV2.flags.map((f) => [f.key, f.reason])).toEqual([["TEST-SI-001:quantTarget", "edited-since-import"]]);
  });

  it("flags a field edited in the app since the prior import, and leaves it alone until decided", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [exportItem({ target: "25" }), prior.initiatives[1]] });
    const edited = input(prior, next);
    edited.sis[0] = { ...edited.sis[0], fields: { ...edited.sis[0].fields, quantTarget: "22 (agreed in review)" } };
    const plan = planCharterImport(edited);
    expect(plan.flags).toEqual([
      { key: "TEST-SI-001:quantTarget", subject: "TEST-SI-001", field: "quantTarget", reason: "edited-since-import", current: "22 (agreed in review)", incoming: "25", prior: "20", decision: null },
    ]);
    expect(plan.initiatives[0].write.fields).toEqual({});

    // --accept writes the export's value; --keep keeps the app's.
    const accepted = planCharterImport({ ...edited, decisions: { accept: ["TEST-SI-001:quantTarget"], keep: [] } });
    expect(accepted.initiatives[0].write.fields).toEqual({ quantTarget: "25" });
    expect(readyToApply(accepted)).toBe(true);
    const kept = planCharterImport({ ...edited, decisions: { accept: [], keep: ["TEST-SI-001:quantTarget"] } });
    expect(kept.initiatives[0].write.fields).toEqual({});
    expect(readyToApply(kept)).toBe(true);
    // Either way the snapshot records the deck's value, so the next import of the
    // same export neither overwrites the kept value nor asks again.
    expect(kept.snapshot.sis["TEST-SI-001"].fields.quantTarget).toBe("25");
    const nextRun = planCharterImport({ ...edited, decisions: none, prior: { source: "snapshot", snapshot: JSON.parse(JSON.stringify(kept.snapshot)) } });
    expect(nextRun.flags).toEqual([]);
    expect(nextRun.initiatives[0]).toMatchObject({ kind: "unchanged", write: { fields: {} } });
  });

  it("leaves an app edit alone when the deck did not change that field", () => {
    const data = charterExport();
    const state = input(data, data);
    state.sis[0] = { ...state.sis[0], fields: { ...state.sis[0].fields, teamLead: "Lead set in the app", baseline: "12 (corrected)" } };
    state.sis[0].tables = { ...state.sis[0].tables, milestones: [] };
    const plan = planCharterImport(state);
    expect(plan.flags).toEqual([]);
    expect(plan.initiatives[0]).toMatchObject({ kind: "unchanged", changes: [], held: [], write: { fields: {}, tables: [] } });
  });

  it("keeps the stored status when the charter leaves it blank, and flags a status set by monthly updates", () => {
    const prior = charterExport();
    const blankStatus = charterExport({ initiatives: [exportItem({ status: null }), prior.initiatives[1]] });
    const updated = input(prior, blankStatus);
    updated.sis[0] = { ...updated.sis[0], fields: { ...updated.sis[0].fields, status: "AT_RISK" } };
    expect(planCharterImport(updated).flags).toEqual([]);
    expect(planCharterImport(updated).initiatives[0].kind).toBe("unchanged");

    const marked = charterExport({ initiatives: [exportItem({ status: "Off track" }), prior.initiatives[1]] });
    const plan = planCharterImport({ ...updated, data: marked });
    expect(plan.flags.map((f) => [f.key, f.reason, f.current, f.incoming])).toEqual([["TEST-SI-001:status", "edited-since-import", "AT_RISK", "OFF_TRACK"]]);
  });

  it("never overwrites a reviewed KPI target silently: kept when the deck is unchanged, flagged when it moved", () => {
    const prior = charterExport();
    const state = input(prior, prior);
    state.kpis = [{ metricKey: "TEST:ALPHA", fields: { name: "Alpha KPI", target: "2026 goal 12% · reviewed" } }];
    const unchanged = planCharterImport(state);
    expect(unchanged.flags).toEqual([]);
    expect(unchanged.kpis[0]).toMatchObject({ kind: "unchanged", write: {} });

    const moved = charterExport({ areas: [{ ...prior.areas[0], kpiTarget: "15% budget" }, prior.areas[1]] });
    const plan = planCharterImport({ ...state, data: moved });
    expect(plan.flags.map((f) => [f.key, f.reason, f.current, f.incoming, f.prior])).toEqual([
      ["kpi:TEST:ALPHA:target", "edited-since-import", "2026 goal 12% · reviewed", "15% budget", "10% budget"],
    ]);
    expect(plan.kpis[0].write).toEqual({});
  });

  it("takes a measure's own values from a per-area override, and leaves an area with a null override without a measure", () => {
    const prior = charterExport();
    const state = input(prior, prior);
    state.kpis = [{ metricKey: "TEST:ALPHA", fields: { name: "Alpha KPI", target: "Reviewed goal line" } }];
    state.prior = { source: "snapshot", snapshot: { ...snapshotFromExport(prior), kpis: { "TEST:ALPHA": { name: "Alpha KPI", target: "Reviewed goal line" } } } };
    // The area's own headline target differs from the measure's reviewed one: with the override, the measure is unchanged.
    const kept = planCharterImport({ ...state, kpiOverride: { "TEST:ALPHA": { name: "Alpha KPI", target: "Reviewed goal line" }, "TEST:BETA": null } });
    expect(kept.kpis).toEqual([expect.objectContaining({ metricKey: "TEST:ALPHA", kind: "unchanged" })]);
    expect(kept.flags).toEqual([]);
    const moved = planCharterImport({ ...state, kpiOverride: { "TEST:ALPHA": { name: "Alpha KPI", target: "New goal line" }, "TEST:BETA": null } });
    expect(moved.kpis[0]).toMatchObject({ kind: "update", write: { target: "New goal line" } });
    // Without an override the area's kpiName/kpiTarget derive the measure, as before.
    expect(planCharterImport(state).kpis[0].changes).toEqual([{ field: "target", from: "Reviewed goal line", to: "10% budget" }]);
  });

  it("compares rows whatever order their keys are stored in", () => {
    const prior = charterExport();
    const state = input(prior, prior);
    const snap = snapshotFromExport(prior);
    // Stored JSON gives keys back in its own order.
    const reorder = <T extends object>(rows: T[]) => rows.map((r) => Object.fromEntries(Object.entries(r).reverse()) as T);
    for (const si of Object.values(snap.sis)) si.tables = { risks: reorder(si.tables.risks), dependencies: reorder(si.tables.dependencies), milestones: reorder(si.tables.milestones) };
    // An app edit to the rows, with the deck's rows as they were last time: the app edit stands, unflagged.
    state.sis[0].tables = { ...state.sis[0].tables, risks: [{ risk: "Edited in the app", mitigation: null, owner: null }] };
    const plan = planCharterImport({ ...state, prior: { source: "snapshot", snapshot: snap } });
    expect(plan.flags).toEqual([]);
    expect(plan.initiatives.every((i) => i.kind === "unchanged")).toBe(true);
  });

  it("replaces only charter tables whose rows changed, and flags tables edited in the app", () => {
    const prior = charterExport();
    const next = charterExport({
      initiatives: [exportItem({ milestones: [...exportItem().milestones, { title: "Milestone three", owner: null, due: "Jun 2027" }] }), prior.initiatives[1]],
    });
    const plan = planCharterImport(input(prior, next));
    expect(plan.initiatives[0].tables).toEqual([
      { table: "risks", from: 1, to: 1, write: false, held: false },
      { table: "dependencies", from: 1, to: 1, write: false, held: false },
      { table: "milestones", from: 2, to: 3, write: true, held: false },
    ]);
    expect(plan.initiatives[0].write.tables).toEqual(["milestones"]);

    // Same row count, edited text: still seen, and flagged because the app changed it.
    const edited = input(prior, next);
    edited.sis[0].tables = { ...edited.sis[0].tables, milestones: [{ ...edited.sis[0].tables.milestones[0], title: "Milestone one (renamed in app)" }, edited.sis[0].tables.milestones[1]] };
    const flagged = planCharterImport(edited);
    expect(flagged.flags.map((f) => [f.key, f.reason])).toEqual([["TEST-SI-001:milestones", "edited-since-import"]]);
    expect(flagged.initiatives[0].write.tables).toEqual([]);
  });

  it("flags every change when there is no record of the prior import", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [exportItem({ target: "25" }), prior.initiatives[1]] });
    const plan = planCharterImport(input(prior, next, { prior: null }));
    expect(plan.flags.map((f) => [f.key, f.reason])).toEqual([["TEST-SI-001:quantTarget", "no-baseline"]]);
    expect(plan.warnings[0]).toMatch(/No record of what the prior import wrote/);
  });

  it("creates new SIs with their charter rows and no flags", () => {
    const prior = charterExport();
    const next = charterExport({ initiatives: [...prior.initiatives, exportItem({ code: "TEST-SI-003", sourceKey: "alpha:third", name: "Third test initiative", status: "Not started" })] });
    const plan = planCharterImport(input(prior, next));
    const created = plan.initiatives[2];
    expect(created).toMatchObject({ code: "TEST-SI-003", kind: "create", write: { tables: ["risks", "dependencies", "milestones"] } });
    expect(created.write.fields.status).toBeNull();
    expect(plan.flags).toEqual([]);
  });

  it("retires instead of deleting, and stops on an SI that is neither listed nor retired", () => {
    const prior = charterExport();
    const missing = charterExport({ initiatives: [prior.initiatives[0]] });
    const stopped = planCharterImport(input(prior, missing));
    expect(stopped.errors).toEqual([expect.stringMatching(/^TEST-SI-002 Second test initiative is in plan TEST but not in the export\. List it, or retire it/)]);
    expect(readyToApply(stopped)).toBe(false);

    const retiring = charterExport({ initiatives: [prior.initiatives[0]], retired: [{ code: "TEST-SI-002", effectiveDate: "2026-11-24", reason: "Merged into TEST-SI-001" }] });
    const plan = planCharterImport(input(prior, retiring));
    expect(plan.errors).toEqual([]);
    expect(plan.retirements).toEqual([
      { code: "TEST-SI-002", name: "Second test initiative", kind: "retire", from: null, to: new Date("2026-11-24T00:00:00.000Z"), reason: "Merged into TEST-SI-001", write: true },
    ]);
    // Already retired on the same day: nothing to do.
    const again = input(prior, retiring);
    again.sis[1] = { ...again.sis[1], retiredAt: new Date("2026-11-24T00:00:00.000Z") };
    expect(planCharterImport(again).retirements[0]).toMatchObject({ kind: "unchanged", write: false });
    // A different day is a flagged change.
    again.sis[1] = { ...again.sis[1], retiredAt: new Date("2026-12-31T00:00:00.000Z") };
    const moved = planCharterImport(again);
    expect(moved.flags.map((f) => [f.key, f.reason])).toEqual([["TEST-SI-002:retiredAt", "retirement-changed"]]);
    expect(moved.retirements[0]).toMatchObject({ kind: "change", write: false });
  });

  it("brings a retired SI back only on an explicit decision", () => {
    const data = charterExport();
    const state = input(data, data);
    state.sis[1] = { ...state.sis[1], retiredAt: new Date("2026-11-24T00:00:00.000Z") };
    const plan = planCharterImport(state);
    expect(plan.flags.map((f) => [f.key, f.reason])).toEqual([["TEST-SI-002:retiredAt", "restores-retired"]]);
    expect(plan.initiatives[1].write.restore).toBe(false);
    const accepted = planCharterImport({ ...state, decisions: { accept: ["TEST-SI-002:retiredAt"], keep: [] } });
    expect(accepted.initiatives[1]).toMatchObject({ kind: "update", write: { restore: true } });
  });

  it("refuses unknown retired codes, codes of another plan, reused source keys and stray decisions", () => {
    const prior = charterExport();
    const next = charterExport({
      initiatives: [...prior.initiatives, exportItem({ code: "TEST-SI-004", sourceKey: "alpha:first-initiative", name: "Copy" })],
      retired: [{ code: "TEST-SI-404", effectiveDate: "2026-11-24", reason: "Unknown" }],
    });
    const state = input(prior, next, { decisions: { accept: ["TEST-SI-001:name"], keep: ["TEST-SI-001:name"] } });
    state.sis.push({ ...storedFrom(prior, "TEST-SI-001"), code: "OLD-SI-001", planCode: "OLD", sourceKey: "old:x" });
    const plan = planCharterImport(state);
    expect(plan.errors).toEqual(
      expect.arrayContaining([
        "TEST-SI-001:name is both accepted and kept; choose one.",
        expect.stringMatching(/^TEST-SI-004: source key alpha:first-initiative already belongs to TEST-SI-001/),
        "Retired TEST-SI-404 is not a stored initiative.",
        "--accept/--keep TEST-SI-001:name matches no flagged change.",
      ]),
    );
  });

  it("flags an area's owner change and reports areas the export no longer lists", () => {
    const prior = charterExport();
    const next = charterExport({ areas: [{ ...prior.areas[0], owner: "Other Owner", name: "Alpha renamed" }] , initiatives: [prior.initiatives[0]], retired: [{ code: "TEST-SI-002", effectiveDate: "2026-11-24", reason: "Moved" }] });
    const plan = planCharterImport(input(prior, next));
    expect(plan.areas[0].changes).toEqual([{ field: "name", from: "Alpha", to: "Alpha renamed" }]);
    expect(plan.flags.map((f) => [f.key, f.reason])).toEqual([["area:ALPHA:owner", "lead-conflict"]]);
    expect(plan.warnings).toContain("Area BETA is stored but not in the export; it is left as it is.");
  });

  it("records a snapshot the next import reads back", () => {
    const data = charterExport();
    const plan = planCharterImport(input(data, data));
    const stored = JSON.parse(JSON.stringify(plan.snapshot));
    expect(readSnapshot(stored)).toEqual(stored);
    expect(readSnapshot({ version: 2 })).toBeNull();
    expect(readSnapshot({ version: 3, sis: {}, areas: {}, kpis: {} })).toBeNull();
    const published = { ...stored, version: 2, sis: { "TEST-SI-001": { ...stored.sis["TEST-SI-001"], sourceKey: "alpha:one", retiredAt: null, retiredReason: null } } };
    expect(readSnapshot(published)).toEqual(published);
    expect(readSnapshot(null)).toBeNull();
    expect(stored.sis["TEST-SI-001"].tables.milestones).toEqual([
      { title: "Milestone one", owner: "Lee Lead", dueAt: "2026-12-31" },
      { title: "Milestone two", owner: "Lee Lead", dueAt: "2027-03-31" },
    ]);
  });
});

describe("formatImportPlan", () => {
  it("prints changes, retirements, flags with the keys to decide them, and why nothing was written", () => {
    const prior = charterExport();
    const next = charterExport({
      initiatives: [exportItem({ siLead: "New Lead", target: "25" })],
      retired: [{ code: "TEST-SI-002", effectiveDate: "2026-11-24", reason: "Merged into TEST-SI-001" }],
    });
    const plan = planCharterImport(input(prior, next));
    const text = formatImportPlan(plan, { apply: false, source: { name: "Synthetic deck.pptx", revision: "v2", hash: "a".repeat(64), baseline: "prior.json" } });
    expect(text).toContain("DRY RUN · plan TEST · Synthetic deck.pptx (revision v2, sha256 aaaaaaaaaaaa)");
    expect(text).toContain("0 to create · 1 to change · 0 unchanged · 1 to retire · 1 flagged (1 undecided) · nothing deleted");
    expect(text).toContain("quantTarget: 20 → 25");
    expect(text).toContain("teamLead: HELD Lee Lead → New Lead");
    expect(text).toContain("- TEST-SI-002 Second test initiative: retired from 2026-11-24 · Merged into TEST-SI-001");
    expect(text).toContain("[UNDECIDED] TEST-SI-001:teamLead · lead changes");
    expect(text).toContain("--apply needs a decision for each of the 1 undecided flags.");
  });
});

describe("arguments", () => {
  it("requires a source and reads repeated decisions", () => {
    expect(() => parseImportArgs([])).toThrow(/--source FILE is required/);
    expect(() => parseImportArgs(["--source"])).toThrow(/needs a value/);
    expect(() => parseImportArgs(["--source", "x.json", "--allow-history-loss"])).toThrow(/Unknown option --allow-history-loss/);
    expect(parseImportArgs(["--source", "x.json", "--baseline", "p.json", "--accept", "A:x", "--keep", "B:y", "--accept", "C:z", "--by", "Angel", "--apply"])).toEqual({
      source: "x.json",
      baseline: "p.json",
      apply: true,
      accept: ["A:x", "C:z"],
      keep: ["B:y"],
      decisions: null,
      by: "Angel",
    });
  });

  it("reads a decisions file and rejects anything else", () => {
    expect(parseDecisionsFile('{"accept":["A:x"],"keep":[]}')).toEqual({ accept: ["A:x"], keep: [] });
    expect(() => parseDecisionsFile('{"accept":"A:x"}')).toThrow(/must be a list/);
    expect(() => parseDecisionsFile('{"overwrite":[]}')).toThrow(/Unknown decisions field/);
  });
});
