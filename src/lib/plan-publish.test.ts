import { describe, expect, it } from "vitest";
import { charterExport } from "./charter-import-fixtures";
import { incomingSiFields, incomingTables, planCharterImport, snapshotFromExport, type CurrentSi, type ImportSnapshot, type PlanInput } from "./charter-import-plan";
import { applyChange, snapshotFromRows } from "./plan-draft";
import { classifyFlags, draftFieldsOf, draftToExport, previewHash, previewLines, publishWarnings, reconcileLive } from "./plan-publish";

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

  it("exports a whitespace-only objective as none, so the importer doesn't write it and a publish then clear it", () => {
    const state = structuredClone(base());
    state.sis["TEST-SI-001"].fields.valueWhenComplete = "  \n ";
    const exp = draftToExport(state, { code: "TEST", title: "Synthetic plan" }, 2);
    expect(exp.ok && exp.data.initiatives.find((i) => i.code === "TEST-SI-001")?.objective).toBeNull();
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

describe("reconcileLive: what the importer can't decide", () => {
  const code = source.initiatives[0].code;
  const other = source.initiatives[1].code;
  const retire = (snap: ImportSnapshot, c: string, day: string, reason: string | null) => {
    const next = structuredClone(snap);
    next.sis[c] = { ...next.sis[c], retiredAt: day, retiredReason: reason };
    return next;
  };

  it("asks about an SI retired in the base and the draft but brought back live; undecided keeps it active and left alone", () => {
    const b = retire(base(), code, "2026-11-24", "Merged");
    const r = reconcileLive(b, b, base(), {});
    expect(r.drift.map((d) => [d.key, d.reason])).toEqual([[`${code}:restored-live`, "restored-live"]]);
    expect([r.omit, r.keepUnlisted]).toEqual([[code], [code]]);
    const taken = reconcileLive(b, b, base(), { [`${code}:restored-live`]: "take" });
    expect([taken.omit, taken.keepUnlisted]).toEqual([[], []]);
  });

  it("doesn't ask when the draft itself retires an SI", () => {
    const d = retire(base(), code, "2026-11-24", "Merged");
    expect(reconcileLive(d, base(), base(), {})).toMatchObject({ drift: [], omit: [], errors: [] });
  });

  it("asks about an SI deleted live (keep deleted, or recreate), and leaves out retired ones that aren't live", () => {
    const live = structuredClone(base());
    delete live.sis[code];
    const r = reconcileLive(base(), base(), live, {});
    expect(r.drift.map((d) => [d.key, d.base])).toEqual([[`${code}:deleted`, "active"]]);
    expect(r.omit).toEqual([code]);
    // The base had it retired; the draft brought it back.
    const back = retire(base(), code, "2026-11-24", "Merged");
    expect(reconcileLive(base(), back, live, {}).drift.map((d) => d.base)).toEqual(["retired 2026-11-24 · Merged"]);
    expect(reconcileLive(base(), base(), live, { [`${code}:deleted`]: "take" }).omit).toEqual([]);
    // Retired and deleted live, or added in the draft and retired before it was ever published.
    const d = retire(base(), code, "2026-11-24", "Merged");
    d.sis["NEW-9"] = { ...structuredClone(d.sis[other]), sourceKey: "new:9", retiredAt: "2026-11-24", retiredReason: "Restored to version 1." };
    const q = reconcileLive(d, base(), live, {});
    expect(q.drift).toEqual([]);
    expect(q.omit.sort()).toEqual([code, "NEW-9"].sort());
    expect(q.warnings).toHaveLength(2);
  });

  it("leaves an unchanged retirement out of the export, so a live one with no reason doesn't block a publish", () => {
    const live = retire(base(), code, "2026-11-24", null);
    const r = reconcileLive(live, live, live, {});
    expect(r).toMatchObject({ drift: [], omit: [code], writes: [], errors: [] });
    expect(draftToExport(live, { code: "TEST", title: "Synthetic plan" }, 2, { omit: r.omit }).ok).toBe(true);
    expect(draftToExport(live, { code: "TEST", title: "Synthetic plan" }, 2).ok).toBe(false);
  });

  it("writes a reason the draft changed; asks when live changed the retirement too, on either path", () => {
    const b = retire(base(), code, "2026-11-24", "Merged");
    const d = retire(base(), code, "2026-11-24", "Corrected reason");
    expect(reconcileLive(d, b, b, {}).writes).toEqual([{ code, field: "retiredReason", from: "Merged", to: "Corrected reason" }]);
    // Live changed the reason, the draft didn't.
    const live = retire(base(), code, "2026-11-24", "Changed live");
    const r = reconcileLive(b, b, live, {});
    expect(r.drift.map((x) => [x.key, x.live, x.draft])).toEqual([[`${code}:retirement`, "retired 2026-11-24 · Changed live", "retired 2026-11-24 · Merged"]]);
    expect([r.writes, r.omit]).toEqual([[], [code]]);
    expect(reconcileLive(b, b, live, { [`${code}:retirement`]: "take" }).writes).toEqual([{ code, field: "retiredReason", from: "Changed live", to: "Merged" }]);
    // Both changed the reason on the same day.
    expect(reconcileLive(d, b, live, {}).drift.map((x) => x.key)).toEqual([`${code}:retirement`]);
    // The draft moved the day, live changed the reason: asked, and taking it accepts the importer's own flag.
    const moved = retire(base(), code, "2026-11-30", "Merged");
    const q = reconcileLive(moved, b, live, {});
    expect([q.drift.map((x) => x.key), q.omit, q.covered]).toEqual([[`${code}:retirement`], [code], []]);
    const t = reconcileLive(moved, b, live, { [`${code}:retirement`]: "take" });
    expect([t.omit, t.covered, t.errors]).toEqual([[], [`${code}:retiredAt`], []]);
    // The base active, both retired on the same day with different reasons.
    const both = retire(base(), code, "2026-11-24", "Draft reason");
    expect(reconcileLive(both, base(), live, {}).drift.map((x) => x.key)).toEqual([`${code}:retirement`]);
  });

  it("asks about an SI brought back live even when the draft moved its retirement day", () => {
    const b = retire(base(), code, "2026-11-24", "Merged");
    const d = retire(base(), code, "2026-11-30", "Merged");
    const r = reconcileLive(d, b, base(), {});
    expect(r.drift.map((x) => x.key)).toEqual([`${code}:restored-live`]);
    expect([r.omit, r.keepUnlisted]).toEqual([[code], [code]]);
  });

  it("names a retirement it would publish with no reason, instead of the export's type error", () => {
    const b = retire(base(), code, "2026-11-24", null);
    // Live retired again on another day; taking the draft's would publish a retirement with no reason.
    const live = retire(base(), code, "2026-11-30", null);
    expect(reconcileLive(b, b, live, {})).toMatchObject({ errors: [], omit: [code] });
    expect(reconcileLive(b, b, live, { [`${code}:retirement`]: "take" }).errors).toEqual([expect.stringContaining(`${code} has no retirement reason in the draft`)]);
    expect(reconcileLive(b, b, base(), { [`${code}:restored-live`]: "take" }).errors).toEqual([expect.stringContaining(`${code} has no retirement reason in the draft`)]);
  });

  it("writes an objective the draft cleared; asks when live changed it too", () => {
    const b = base();
    expect(b.sis[code].fields.valueWhenComplete).toBeTruthy();
    const d = edit(b, { entity: "INITIATIVE", key: code, field: "valueWhenComplete", before: b.sis[code].fields.valueWhenComplete, after: null });
    expect(reconcileLive(d, b, b, {}).writes).toEqual([{ code, field: "valueWhenComplete", from: b.sis[code].fields.valueWhenComplete, to: null }]);
    const live = structuredClone(b);
    live.sis[code].fields.valueWhenComplete = "Changed live";
    const r = reconcileLive(d, b, live, {});
    expect([r.drift.map((x) => x.key), r.writes]).toEqual([[`${code}:objective-cleared`], []]);
    expect(reconcileLive(d, b, live, { [`${code}:objective-cleared`]: "take" }).writes).toEqual([{ code, field: "valueWhenComplete", from: "Changed live", to: null }]);
  });

  it("refuses edits the draft made to an SI it holds retired, naming the SI and the fields", () => {
    const d = retire(edit(base(), { entity: "INITIATIVE", key: code, field: "name", before: base().sis[code].fields.name, after: "Renamed" }), code, "2026-11-24", "Merged");
    const r = reconcileLive(d, base(), base(), {});
    expect(r.errors).toEqual([expect.stringContaining(`${code} is retired in the draft, so its name change can't go live`)]);
    // A value changed live on a retired SI, with the draft unchanged from the base, is not the draft's edit.
    const b = retire(base(), code, "2026-11-24", "Merged");
    const live = structuredClone(b);
    live.sis[code].fields.baseline = "Live edit";
    expect(reconcileLive(b, b, live, {}).errors).toEqual([]);
  });

  it("asks about a measure deleted live; kept deleted, the export doesn't recreate it", () => {
    const live = structuredClone(base());
    delete live.kpis["TEST:ALPHA"];
    const r = reconcileLive(base(), base(), live, {});
    expect(r.drift.map((d) => d.key)).toEqual(["TEST:ALPHA:deleted"]);
    expect(r.kpiNone).toEqual(["TEST:ALPHA"]);
    const exp = draftToExport(base(), { code: "TEST", title: "Synthetic plan" }, 2, { kpiNone: r.kpiNone });
    expect(exp.ok && exp.kpiOverride["TEST:ALPHA"]).toBeNull();
  });
});

describe("isWriteConflict", () => {
  it("knows Prisma's P2034 and a conflict Postgres reports at commit", async () => {
    const { isWriteConflict } = await import("./plan-draft-db");
    expect(isWriteConflict({ code: "P2034" })).toBe(true);
    expect(isWriteConflict(Object.assign(new Error("DriverAdapterError"), { cause: { kind: "TransactionWriteConflict" } }))).toBe(true);
    expect(isWriteConflict({ kind: "TransactionWriteConflict" })).toBe(true);
    expect(isWriteConflict(new Error("other"))).toBe(false);
    expect(isWriteConflict(null)).toBe(false);
  });
});
