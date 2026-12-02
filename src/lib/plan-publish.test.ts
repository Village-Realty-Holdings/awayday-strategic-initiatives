import { describe, expect, it } from "vitest";
import { charterExport } from "./charter-import-fixtures";
import { incomingSiFields, incomingTables, planCharterImport, snapshotFromExport, type CurrentSi, type ImportSnapshot, type PlanInput } from "./charter-import-plan";
import { applyChange, snapshotFromRows } from "./plan-draft";
import { classifyFlags, draftFieldsOf, draftToExport, previewHash, previewLines, publishWarnings } from "./plan-publish";

// Publishing a draft through the importer, without a database: the draft state
// as an export, the importer's plan against live with the base version as
// prior, and which flags are drift. Synthetic plan; none of it is plan data.

const source = charterExport();

/** Live rows exactly as importing the fixture left them. */
function liveSis(): CurrentSi[] {
  return source.initiatives.map((item) => {
    const f = incomingSiFields(item);
    return {
      code: item.code,
      name: item.name,
      planCode: "TEST",
      sourceKey: item.sourceKey,
      sourceManaged: true,
      retiredAt: null,
      fields: { name: f.name, strategicArea: f.strategicArea, teamLead: f.teamLead, secondaryLead: f.secondaryLead, valueWhenComplete: f.valueWhenComplete ?? null, quantMetric: f.quantMetric, quantTarget: f.quantTarget, baseline: f.baseline, ebitdaValue: f.ebitdaValue, investmentCost: f.investmentCost, status: f.status ?? null },
      tables: incomingTables(item),
    };
  });
}
const liveAreas = () => source.areas.map((a) => ({ code: a.code, fields: { kind: a.kind, name: a.name, goal: a.goal, kpiName: a.kpiName ?? null, kpiTarget: a.kpiTarget ?? null, owner: a.owner, order: a.order } }));
// The measure holds a reviewed goal line that differs from the area's headline target.
const liveKpis = () => [{ metricKey: "TEST:ALPHA", fields: { name: "Alpha KPI", target: "Reviewed goal line" } }];

/** Version 1: a snapshot of live. */
function base(sis = liveSis()): ImportSnapshot {
  return snapshotFromRows({ sis: sis.map((s) => ({ code: s.code, sourceKey: s.sourceKey, retiredAt: s.retiredAt, retiredReason: null, fields: s.fields, tables: s.tables })), areas: liveAreas(), kpis: liveKpis() });
}

function planFor(state: ImportSnapshot, live: CurrentSi[], prior: ImportSnapshot, decisions = { accept: [] as string[], keep: [] as string[] }) {
  const exp = draftToExport(state, { code: "TEST", title: "Synthetic plan" }, 2);
  if (!exp.ok) throw new Error(exp.errors.join("; "));
  const input: PlanInput = { data: exp.data, sis: live, areas: liveAreas(), kpis: liveKpis(), prior: { source: "snapshot", snapshot: prior }, decisions, kpiOverride: exp.kpiOverride };
  return { exp, plan: planCharterImport(input) };
}

const edit = (state: ImportSnapshot, c: Parameters<typeof applyChange>[1]) => {
  const next = structuredClone(state);
  expect(applyChange(next, c)).toBeNull();
  return next;
};

describe("draftToExport", () => {
  it("writes the draft state as an export that reads back exactly as the draft holds it", () => {
    const state = base();
    const exp = draftToExport(state, { code: "TEST", title: "Synthetic plan" }, 2);
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    expect(exp.data.source).toEqual({ name: "Plan draft", revision: "v2" });
    for (const item of exp.data.initiatives) {
      const si = state.sis[item.code];
      expect({ ...incomingSiFields(item), status: undefined }).toEqual({ ...si.fields, status: undefined });
      expect(incomingTables(item)).toEqual(si.tables);
      expect(item.status).toBeNull();
    }
    expect(exp.kpiOverride).toEqual({ "TEST:ALPHA": { name: "Alpha KPI", target: "Reviewed goal line" }, "TEST:BETA": null });
  });

  it("lists the draft's retirements, and refuses what the export's rules refuse, naming the SI", () => {
    const retired = edit(base(), { entity: "INITIATIVE", key: "TEST-SI-002", field: "retire", before: null, after: { retiredAt: "2026-11-24", retiredReason: "Merged into TEST-SI-001" } });
    const exp = draftToExport(retired, { code: "TEST", title: "Synthetic plan" }, 2);
    expect(exp.ok && exp.data.retired).toEqual([{ code: "TEST-SI-002", effectiveDate: "2026-11-24", reason: "Merged into TEST-SI-001" }]);
    expect(exp.ok && exp.data.initiatives.map((i) => i.code)).toEqual(["TEST-SI-001"]);

    const broken = structuredClone(base());
    broken.sis["TEST-SI-001"].fields.teamLead = null;
    broken.sis["TEST-SI-002"].sourceKey = null;
    const bad = draftToExport(broken, { code: "TEST", title: "Synthetic plan" }, 2);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors.join(" | ")).toMatch(/TEST-SI-002 has no source key.*\| TEST-SI-001 siLead/);
  });

  it("refuses a dependency whose date and note disagree, instead of publishing it differently", () => {
    const state = structuredClone(base());
    state.sis["TEST-SI-001"].tables.dependencies = [{ title: "Need", owner: null, dueAt: "2027-02-28", byWhen: "End of Q1 2027" }];
    const exp = draftToExport(state, { code: "TEST", title: "Synthetic plan" }, 2);
    expect(!exp.ok && exp.errors).toEqual(["TEST-SI-001 dependencies: a row's date and its note disagree, so it can't be published exactly; edit the row in the draft."]);
  });
});

describe("publishing through the importer", () => {
  it("writes nothing and flags nothing for a draft with no changes, keeping the measure's own goal line", () => {
    const { plan } = planFor(base(), liveSis(), base());
    expect(previewLines(plan)).toEqual([]);
    expect(plan.flags).toEqual([]);
    expect(plan.errors).toEqual([]);
    expect(publishWarnings(plan)).toEqual([]);
  });

  it("writes the draft's changes, and accepts its own lead change and retirement without asking", () => {
    let state = edit(base(), { entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "20", after: "25" });
    state = edit(state, { entity: "INITIATIVE", key: "TEST-SI-001", field: "teamLead", before: "Lee Lead", after: "Nia New" });
    state = edit(state, { entity: "KPI", key: "TEST:ALPHA", field: "target", before: "Reviewed goal line", after: "New goal line" });
    state = edit(state, { entity: "INITIATIVE", key: "TEST-SI-002", field: "retire", before: null, after: { retiredAt: "2026-11-24", retiredReason: "Merged" } });
    const first = planFor(state, liveSis(), base()).plan;
    const { auto, drift } = classifyFlags(first, base());
    expect(drift).toEqual([]);
    expect(auto).toEqual(["TEST-SI-001:teamLead"]);
    const { plan } = planFor(state, liveSis(), base(), { accept: auto, keep: [] });
    expect(plan.errors).toEqual([]);
    expect(plan.undecided).toEqual([]);
    expect(previewLines(plan).map((l) => `${l.subject.split(" ")[0]} ${l.field} → ${String(l.to)}`)).toEqual([
      "Measure target → New goal line",
      "TEST-SI-001 teamLead → Nia New",
      "TEST-SI-001 quantTarget → 25",
      "TEST-SI-002 retiredAt → 2026-11-24 · Merged",
    ]);
  });

  it("flags a live edit made outside the draft as drift for the admin, on the fields the draft changed", () => {
    const state = edit(base(), { entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "20", after: "25" });
    const live = liveSis();
    live[0].fields.quantTarget = "22";
    // A live edit on a field the draft didn't change stays live, unflagged.
    live[0].fields.baseline = "11";
    const { plan } = planFor(state, live, base());
    const { auto, drift } = classifyFlags(plan, base());
    expect(auto).toEqual([]);
    expect(drift.map((f) => [f.key, f.current, f.incoming, f.prior])).toEqual([["TEST-SI-001:quantTarget", "22", "25", "20"]]);
    expect(previewLines(plan)).toEqual([]);
    expect(previewLines(planFor(state, live, base(), { accept: ["TEST-SI-001:quantTarget"], keep: [] }).plan)).toEqual([{ subject: "TEST-SI-001 First test initiative", field: "quantTarget", from: "22", to: "25" }]);
    // A lead edited live and in the draft is drift too, not an automatic lead change.
    const leads = liveSis();
    leads[0].fields.teamLead = "Live Lead";
    const leadDraft = edit(base(), { entity: "INITIATIVE", key: "TEST-SI-001", field: "teamLead", before: "Lee Lead", after: "Nia New" });
    expect(classifyFlags(planFor(leadDraft, leads, base()).plan, base()).drift.map((f) => f.key)).toEqual(["TEST-SI-001:teamLead"]);
  });

  it("treats bringing an SI back as the draft's own change, unless it was retired live outside the draft", () => {
    const retiredLive = liveSis();
    retiredLive[1].retiredAt = new Date("2026-11-24T00:00:00Z");
    const baseRetired = base(retiredLive);
    const unretired = edit(baseRetired, { entity: "INITIATIVE", key: "TEST-SI-002", field: "unretire", before: null, after: null });
    expect(classifyFlags(planFor(unretired, retiredLive, baseRetired).plan, baseRetired)).toMatchObject({ auto: ["TEST-SI-002:retiredAt"], drift: [] });
    // Retired live after version 1, still active in the draft: drift.
    expect(classifyFlags(planFor(base(), retiredLive, base()).plan, base()).drift.map((f) => f.key)).toEqual(["TEST-SI-002:retiredAt"]);
  });
});

describe("preview hash", () => {
  it("moves with the open changes and live's draft fields, not with an SI's status", () => {
    const live = base();
    const h = previewHash({ baseReleaseId: "r1", open: [{ id: "c1", seq: 1 }], live });
    const statusOnly = structuredClone(live);
    statusOnly.sis["TEST-SI-001"].fields.status = "OFF_TRACK";
    expect(previewHash({ baseReleaseId: "r1", open: [{ id: "c1", seq: 1 }], live: statusOnly })).toBe(h);
    const edited = structuredClone(live);
    edited.sis["TEST-SI-001"].fields.baseline = "99";
    expect(previewHash({ baseReleaseId: "r1", open: [{ id: "c1", seq: 1 }], live: edited })).not.toBe(h);
    expect(previewHash({ baseReleaseId: "r1", open: [{ id: "c1", seq: 1 }, { id: "c2", seq: 2 }], live })).not.toBe(h);
    expect(draftFieldsOf(live).sis["TEST-SI-001"].fields).not.toHaveProperty("status");
    expect(snapshotFromExport(source).version).toBe(1);
  });
});
