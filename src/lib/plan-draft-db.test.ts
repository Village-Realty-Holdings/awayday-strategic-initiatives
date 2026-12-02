import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportSnapshot } from "./charter-import-plan";

// An in-memory stand-in for the few tables the draft writes. Test fixtures only: neutral codes, not business data.
type Row = Record<string, unknown>;
const db = vi.hoisted(() => {
  const state = { settings: new Map<string, string>(), drafts: new Map<string, Row>(), releases: new Map<string, Row>(), changes: [] as Row[], audit: [] as Row[], deckItems: [] as Row[], users: [] as Row[], sis: [] as Row[], failNextWith: null as unknown, failTimes: 0 };
  const pick = (row: Row | undefined, select?: Record<string, boolean>) => (row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k] ?? null])) : (row ?? null));
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === "object" && "in" in v) return (v.in as unknown[]).includes(row[k]);
      if (v && typeof v === "object" && "not" in v) return (row[k] ?? null) !== v.not;
      if (v && typeof v === "object" && "gt" in v) return (row[k] as number) > (v.gt as number);
      return (row[k] ?? null) === v;
    });
  const tx = {
    setting: { findUnique: async ({ where }: { where: { key: string } }) => (state.settings.has(where.key) ? { key: where.key, value: state.settings.get(where.key)! } : null) },
    planDraft: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => pick(state.drafts.get(where.id), select),
      update: async ({ where, data, select }: { where: { id: string }; data: Record<string, { increment: number }>; select?: Record<string, boolean> }) => {
        const row = state.drafts.get(where.id);
        if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
        for (const [k, v] of Object.entries(data)) row[k] = (row[k] as number) + v.increment;
        return pick(row, select);
      },
    },
    planRelease: { findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => pick(state.releases.get(where.id), select) },
    planChange: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => pick(state.changes.find((c) => c.id === where.id), select),
      findMany: async ({ where, take, select }: { where: Row; take: number; select?: Record<string, boolean> }) =>
        state.changes
          .filter((c) => matches(c, where))
          .sort((a, b) => (a.seq as number) - (b.seq as number))
          .slice(0, take)
          .map((c) => pick(structuredClone(c), select)),
      createMany: async ({ data }: { data: Row[] }) => {
        for (const d of data) {
          if (state.changes.some((c) => c.draftId === d.draftId && c.seq === d.seq)) throw new Error("unique draftId, seq");
          state.changes.push({ before: null, after: null, undoneAt: null, releaseId: null, createdAt: new Date(), ...structuredClone(d) });
        }
        return { count: data.length };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = state.changes.filter((c) => matches(c, where));
        for (const c of hit) Object.assign(c, data);
        return { count: hit.length };
      },
    },
    deckExtractionItem: {
      findMany: async ({ where }: { where: Row }) => structuredClone(state.deckItems.filter((i) => matches(i, where))),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = state.deckItems.filter((i) => matches(i, where));
        for (const i of hit) Object.assign(i, data);
        return { count: hit.length };
      },
    },
    user: { findUnique: async ({ where }: { where: { id: string } }) => state.users.find((u) => u.id === where.id) ?? null },
    initiative: { findMany: async ({ where }: { where: Row }) => state.sis.filter((i) => matches(i, where)) },
    auditLog: { create: async ({ data }: { data: Row }) => (state.audit.push(data), data) },
  };
  // Rolls back on any throw, as a real transaction does.
  const $transaction = async (work: (t: typeof tx) => Promise<unknown>) => {
    if (state.failNextWith) {
      const e = state.failNextWith;
      if (--state.failTimes <= 0) state.failNextWith = null;
      throw e;
    }
    const saved = { drafts: structuredClone([...state.drafts]), changes: structuredClone(state.changes), audit: structuredClone(state.audit) };
    try {
      return await work(tx);
    } catch (e) {
      state.drafts = new Map(saved.drafts);
      state.changes = saved.changes;
      state.audit = saved.audit;
      throw e;
    }
  };
  return { state, tx, $transaction };
});
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: db.$transaction } }));
const ai = vi.hoisted(() => ({ available: true }));
vi.mock("@/lib/ai-features", () => ({ getAiFeatures: async () => ai }));

import { MAX_CHANGES_PER_CALL, MAX_OPEN_CHANGES, PLAN_DRAFT_SETTING_KEY, addDraftChanges, loadDraft, redoDraftChange, stepBackDraft, undoDraftChanges, type NewChange, type Tx } from "./plan-draft-db";

const admin = { id: "u-admin", name: "Ada Admin", role: "admin" };
const editor = { id: "u-editor", name: "Eli Editor", role: "editor" };

function snapshot(): ImportSnapshot {
  const fields = (name: string) => ({ name, strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: "An objective.", quantMetric: "A metric", quantTarget: "10", baseline: "5", ebitdaValue: null, investmentCost: null, status: "ON_TRACK" });
  const tables = { risks: [], dependencies: [], milestones: [] };
  return {
    version: 2,
    sis: {
      "TEST-SI-001": { fields: fields("Alpha one"), tables: structuredClone(tables), sourceKey: "alpha:one", retiredAt: null, retiredReason: null },
      "TEST-SI-002": { fields: fields("Alpha two"), tables: structuredClone(tables), sourceKey: "alpha:two", retiredAt: null, retiredReason: null },
    },
    areas: { ALPHA: { kind: "VALUE_DRIVER", name: "Alpha", goal: "Grow alpha.", kpiName: "Alpha units", kpiTarget: "100", owner: "Ola Owner", order: 1 } },
    kpis: { "TEST:ALPHA": { name: "Alpha units", target: "100" } },
  };
}

const t = db.tx as unknown as Tx;
const name = (key: string, before: string, after: string): NewChange => ({ entity: "INITIATIVE", key, field: "name", before, after, expectedBefore: before });
const active = () => db.state.changes.filter((c) => c.undoneAt === null);

beforeEach(() => {
  db.state.settings = new Map([[PLAN_DRAFT_SETTING_KEY, "on"]]);
  db.state.drafts = new Map([["d1", { id: "d1", planVersionId: "pv1", baseReleaseId: "r1", revision: 0, nextSeq: 1 }]]);
  db.state.releases = new Map([["r1", { id: "r1", planVersionId: "pv1", snapshot: snapshot() }]]);
  db.state.changes = [];
  db.state.audit = [];
  db.state.deckItems = [];
  const user = (id: string, role: string, appAccess = ["initiatives"]) => ({ id, role, appAccess });
  db.state.users = [user("u-admin", "admin"), user("u-editor", "editor"), user("u-lead", "user"), user("u-other", "user"), user("u-user", "user"), user("u-out", "editor", [])];
  db.state.sis = [
    { code: "TEST-SI-001", planVersionId: "pv1", ownerUserId: "u-lead", teamLead: "Lee Lead" },
    { code: "TEST-SI-002", planVersionId: "pv1", ownerUserId: null, teamLead: "Oli Other" },
  ];
  db.state.failNextWith = null;
  db.state.failTimes = 0;
});

describe("loadDraft", () => {
  it("replays unpublished changes on the base version", async () => {
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "Alpha first")], { source: "MANUAL" });
    const loaded = await loadDraft(t, "d1");
    expect(loaded?.state.sis["TEST-SI-001"].fields.name).toBe("Alpha first");
    expect(loaded?.base.sis["TEST-SI-001"].fields.name).toBe("Alpha one");
    expect(loaded?.changes).toHaveLength(1);
  });

  it("returns null for an unknown draft and refuses a base from another plan or a v1 snapshot", async () => {
    expect(await loadDraft(t, "nope")).toBeNull();
    db.state.releases.set("r1", { id: "r1", planVersionId: "other", snapshot: snapshot() });
    await expect(loadDraft(t, "d1")).rejects.toThrow(/base version/);
    db.state.releases.set("r1", { id: "r1", planVersionId: "pv1", snapshot: { ...snapshot(), version: 1 } });
    await expect(loadDraft(t, "d1")).rejects.toThrow(/base version/);
  });
});

describe("addDraftChanges", () => {
  it("adds changes in order with seqs, the author, one batch for several, and an audit row", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1"), name("TEST-SI-002", "Alpha two", "A2")], { source: "DECK", deck: { extractionId: "x1", itemKey: "slide-3", slide: 3 } });
    expect(r.ok).toBe(true);
    expect(db.state.changes.map((c) => [c.seq, c.targetKey, c.after, c.createdBy, c.deckSlide])).toEqual([
      [1, "TEST-SI-001", "A1", "Ada Admin", 3],
      [2, "TEST-SI-002", "A2", "Ada Admin", 3],
    ]);
    expect(db.state.changes[0].batchId).toBeTruthy();
    expect(db.state.changes[0].batchId).toBe(db.state.changes[1].batchId);
    expect(db.state.drafts.get("d1")).toMatchObject({ nextSeq: 3, revision: 1 });
    expect(db.state.audit).toHaveLength(1);
    expect(db.state.audit[0]).toMatchObject({ userId: "u-admin", entity: "PlanChange", action: "CREATE" });
  });

  it("leaves a single change out of a batch unless asked", async () => {
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL", batch: true });
    expect(db.state.changes[0].batchId).toBeNull();
    expect(db.state.changes[1].batchId).toBeTruthy();
  });

  it("refuses a stale edit with 409 and the draft's value, and writes nothing", async () => {
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2"), name("TEST-SI-001", "Alpha one", "Mine")], { source: "MANUAL" });
    expect(r).toMatchObject({ ok: false, status: 409, conflict: { index: 1, current: "A1", setBy: { changeId: db.state.changes[0].id, by: "Ada Admin" } } });
    expect(db.state.changes).toHaveLength(1);
    expect(db.state.audit).toHaveLength(1);
    expect(db.state.drafts.get("d1")).toMatchObject({ nextSeq: 2 });
  });

  it("checks each change against the ones before it in the same call", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1"), name("TEST-SI-001", "A1", "A2")], { source: "MANUAL" });
    expect(r.ok).toBe(true);
    expect((await loadDraft(t, "d1"))?.state.sis["TEST-SI-001"].fields.name).toBe("A2");
  });

  it("names no author when an edit is stale against an earlier edit in the same call", async () => {
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "A1", "A2"), name("TEST-SI-001", "A1", "A3")], { source: "MANUAL" });
    expect(r).toMatchObject({ ok: false, status: 409, conflict: { index: 1, current: "A2", setBy: null } });
  });

  it("refuses an invalid value with 400", async () => {
    const r = await addDraftChanges(admin, "d1", [{ entity: "INITIATIVE", key: "TEST-SI-001", field: "teamLead", before: "Lee Lead", after: " ", expectedBefore: "Lee Lead" }], { source: "MANUAL" });
    expect(r).toMatchObject({ ok: false, status: 400, conflict: { index: 0 } });
    expect(db.state.changes).toHaveLength(0);
  });

  it("takes each person's changes only where they may make them", async () => {
    const si: NewChange = name("TEST-SI-001", "Alpha one", "A1");
    const pillar: NewChange = { entity: "AREA", key: "ALPHA", field: "goal", before: "Grow alpha.", after: "Grow.", expectedBefore: "Grow alpha." };
    const measure: NewChange = { entity: "KPI", key: "TEST:ALPHA", field: "target", before: "100", after: "120", expectedBefore: "100" };
    const areaKpi: NewChange = { entity: "AREA", key: "ALPHA", field: "kpiTarget", before: "100", after: "120", expectedBefore: "100" };
    const retire: NewChange = { entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", before: { retiredAt: null, retiredReason: null }, after: { retiredAt: "2026-11-24", retiredReason: "Done." }, expectedBefore: { retiredAt: null, retiredReason: null } };
    const all = { si, pillar, measure, areaKpi, retire };
    const people = {
      admin: [admin, ["si", "pillar", "measure", "areaKpi", "retire"]],
      editor: [editor, ["si", "pillar"]],
      lead: [{ id: "u-lead", name: "Lee Lead", role: "user" }, ["si"]],
      otherLead: [{ id: "u-other", name: "Oli Other", role: "user" }, []],
      user: [{ id: "u-user", name: "Uma User", role: "user" }, []],
      noApp: [{ id: "u-out", name: "Lee Lead", role: "editor" }, []],
    } as const;
    for (const [who, [actor, may]] of Object.entries(people)) {
      for (const [what, change] of Object.entries(all)) {
        db.state.changes = [];
        const r = await addDraftChanges(actor, "d1", [change], { source: "MANUAL" });
        expect([who, what, r.ok ? "ok" : r.status]).toEqual([who, what, (may as readonly string[]).includes(what) ? "ok" : 403]);
      }
    }
    // One change that isn't theirs refuses the whole call.
    db.state.changes = [];
    expect(await addDraftChanges(people.lead[0], "d1", [si, name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" })).toMatchObject({ ok: false, status: 403 });
    expect(db.state.changes).toHaveLength(0);
  });

  it("takes rights from the person's own row, not the session, and leading from the linked account, not a name", async () => {
    const add = (actor: { id: string; name: string; role: string }, key = "TEST-SI-001") => {
      db.state.changes = [];
      return addDraftChanges(actor, "d1", [name(key, key === "TEST-SI-001" ? "Alpha one" : "Alpha two", "A1")], { source: "MANUAL" });
    };
    // The session still says admin or editor; the row says user, has no app access, or is gone.
    for (const [id, role] of [["u-user", "admin"], ["u-user", "editor"], ["u-out", "editor"], ["u-gone", "admin"]]) expect([id, role, await add({ id, name: "X", role })]).toMatchObject([id, role, { ok: false, status: 403 }]);
    // And the other way: the row's role counts at once.
    expect(await add({ ...admin, role: "user" })).toMatchObject({ ok: true });
    // A name, a renamed one included, makes no one a lead; the linked account does, whatever its name.
    expect(await add({ id: "u-user", name: "Lee Lead", role: "user" })).toMatchObject({ ok: false, status: 403 });
    expect(await add({ id: "u-other", name: "Oli Other", role: "user" }, "TEST-SI-002")).toMatchObject({ ok: false, status: 403 });
    expect(await add({ id: "u-lead", name: "Renamed", role: "user" })).toMatchObject({ ok: true });
    expect(await add({ id: "u-lead", name: "Oli Other", role: "user" }, "TEST-SI-002")).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses people without rights, a switched-off draft, empty and oversized calls, and an unknown source", async () => {
    expect(await addDraftChanges({ ...editor, id: "u-user", role: "user" }, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" })).toMatchObject({ ok: false, status: 403 });
    expect(await addDraftChanges(admin, "d1", [], { source: "MANUAL" })).toMatchObject({ ok: false, status: 400 });
    const many = Array.from({ length: MAX_CHANGES_PER_CALL + 1 }, () => name("TEST-SI-001", "Alpha one", "A1"));
    expect(await addDraftChanges(admin, "d1", many, { source: "MANUAL" })).toMatchObject({ ok: false, status: 400 });
    expect(await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "PARSER" as never })).toMatchObject({ ok: false, status: 400 });
    db.state.settings.set(PLAN_DRAFT_SETTING_KEY, "off");
    expect(await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" })).toMatchObject({ ok: false, status: 403 });
    expect(db.state.changes).toHaveLength(0);
  });

  it("returns 404 for an unknown draft", async () => {
    expect(await addDraftChanges(admin, "nope", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" })).toMatchObject({ ok: false, status: 404 });
  });

  it("names no author when the stale value is the base version's", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Not this", "A1")], { source: "MANUAL" });
    expect(r).toMatchObject({ ok: false, status: 409, conflict: { current: "Alpha one", setBy: null } });
  });

  it("retries a write conflict, answers busy when it keeps failing, and rethrows other errors", async () => {
    db.state.failNextWith = Object.assign(new Error("write conflict"), { code: "P2034" });
    db.state.failTimes = 2;
    expect((await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" })).ok).toBe(true);
    db.state.failNextWith = Object.assign(new Error("write conflict"), { code: "P2034" });
    db.state.failTimes = 3;
    expect(await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" })).toEqual({ ok: false, status: 409, error: "The draft is busy; try again." });
    db.state.failNextWith = new Error("database down");
    await expect(addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" })).rejects.toThrow("database down");
  });
});

describe("undo, step back and redo", () => {
  it("undoes a change, records who, and refuses undoing it twice", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const id = r.ok ? r.ids[0] : "";
    expect(await undoDraftChanges(admin, "d1", [id])).toMatchObject({ ok: true, ids: [id] });
    expect(db.state.changes[0]).toMatchObject({ undoneBy: "Ada Admin", undoneById: "u-admin" });
    expect((await loadDraft(t, "d1"))?.state.sis["TEST-SI-001"].fields.name).toBe("Alpha one");
    expect(await undoDraftChanges(admin, "d1", [id])).toMatchObject({ ok: false, status: 409 });
  });

  it("blocks undo when a later change touches the same field and names the cascade", async () => {
    const a = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const b = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "A1", "A2")], { source: "MANUAL" });
    const [first, second] = [a.ok ? a.ids[0] : "", b.ok ? b.ids[0] : ""];
    expect(await undoDraftChanges(admin, "d1", [first])).toMatchObject({ ok: false, status: 409, conflict: { cascade: [second, first] } });
    expect(active()).toHaveLength(2);
    expect(await undoDraftChanges(admin, "d1", [second, first])).toMatchObject({ ok: true });
    expect(active()).toHaveLength(0);
  });

  it("undoes a whole batch together under one undo batch", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1"), name("TEST-SI-002", "Alpha two", "A2")], { source: "DECK" });
    await undoDraftChanges(admin, "d1", [r.ok ? r.ids[1] : ""]);
    expect(active()).toHaveLength(0);
    expect(db.state.changes[0].undoBatchId).toBeTruthy();
    expect(db.state.changes[0].undoBatchId).toBe(db.state.changes[1].undoBatchId);
  });

  it("steps back to a point in the list", async () => {
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" });
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "A1", "A3")], { source: "MANUAL" });
    expect(await stepBackDraft(admin, "d1", 1)).toMatchObject({ ok: true, to: 1 });
    expect(active().map((c) => c.seq)).toEqual([1]);
    const revision = db.state.drafts.get("d1")!.revision;
    expect(await stepBackDraft(admin, "d1", 1)).toMatchObject({ ok: true, ids: [] });
    expect(db.state.drafts.get("d1")!.revision).toBe(revision);
    expect(await stepBackDraft(admin, "d1", -1)).toMatchObject({ ok: false, status: 400 });
  });

  it("redoes an undone batch at the end with its sources, and refuses when the field moved on", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1"), name("TEST-SI-002", "Alpha two", "A2")], { source: "DECK", deck: { extractionId: "x1", itemKey: "slide-3", slide: 3 }, aiInferred: true, restoredFromReleaseId: "r1", assistantMessageId: "m1", note: "Slide 3 says so." });
    const ids = r.ok ? r.ids : [];
    await undoDraftChanges(admin, "d1", [ids[0]]);
    const redo = await redoDraftChange(admin, "d1", ids[0]);
    expect(redo.ok).toBe(true);
    const copies = active();
    expect(copies.map((c) => [c.seq, c.targetKey, c.after, c.source])).toEqual([
      [3, "TEST-SI-001", "A1", "DECK"],
      [4, "TEST-SI-002", "A2", "DECK"],
    ]);
    expect(copies.map((c) => [c.deckExtractionId, c.deckItemKey, c.deckSlide, c.aiInferred, c.restoredFromReleaseId, c.assistantMessageId])).toEqual([
      ["x1", "slide-3", 3, true, "r1", "m1"],
      ["x1", "slide-3", 3, true, "r1", "m1"],
    ]);
    expect(copies[0].note).toMatch(/^Slide 3 says so\. \(Redo of batch .+\.\)$/);
    // A redo of the redo keeps one link, not two.
    await undoDraftChanges(admin, "d1", [copies[0].id as string]);
    await redoDraftChange(admin, "d1", copies[0].id as string);
    expect(active()[0].note).toMatch(/^Slide 3 says so\. \(Redo of batch [^()]+\.\)$/);
    expect(copies[0].batchId).toBe(copies[1].batchId);
    expect(copies[0].batchId).not.toBe(db.state.changes[0].batchId);

    const one = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "A1", "B1")], { source: "MANUAL" });
    await undoDraftChanges(admin, "d1", [one.ok ? one.ids[0] : ""]);
    await addDraftChanges(admin, "d1", [name("TEST-SI-001", "A1", "C1")], { source: "MANUAL" });
    expect(await redoDraftChange(admin, "d1", one.ok ? one.ids[0] : "")).toMatchObject({ ok: false, status: 409 });
  });

  it("leaves a change undone before the base version as history: not read into the draft, not redoable", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const old = r.ok ? r.ids[0] : "";
    await undoDraftChanges(admin, "d1", [old]);
    // A publish settles every change made so far (its throughSeq), undone ones too.
    db.state.releases.get("r1")!.throughSeq = 1;
    const later = await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" });
    await undoDraftChanges(admin, "d1", [later.ok ? later.ids[0] : ""]);
    const loaded = await loadDraft(t, "d1");
    expect(loaded!.changes.map((c) => c.id)).toEqual(later.ok ? later.ids : []);
    expect(loaded!.draft.closedSeq).toBe(1);
    expect(await redoDraftChange(admin, "d1", old)).toMatchObject({ ok: false, status: 404 });
    expect(await redoDraftChange(admin, "d1", later.ok ? later.ids[0] : "")).toMatchObject({ ok: true });
  });

  it("never lets the draft pass the most changes it can hold: an add or a redo over it is refused, and undone ones don't count", async () => {
    const flip = (i: number) => ({ id: `seed${i}`, draftId: "d1", seq: i + 1, batchId: null, entity: "INITIATIVE", targetKey: "TEST-SI-001", field: "name", before: i % 2 ? "B" : "Alpha one", after: i % 2 ? "Alpha one" : "B", source: "MANUAL", undoneAt: null, releaseId: null, aiInferred: false, createdById: "u-admin" });
    db.state.changes = Array.from({ length: MAX_OPEN_CHANGES - 1 }, (_, i) => flip(i));
    // Many undone ones on top: they take no room.
    db.state.changes.push(...Array.from({ length: 50 }, (_, i) => ({ ...flip(0), id: `gone${i}`, seq: MAX_OPEN_CHANGES + i, targetKey: "TEST-SI-002", before: "Alpha two", after: "Z", undoneAt: new Date() })));
    db.state.drafts.get("d1")!.nextSeq = MAX_OPEN_CHANGES + 50;
    const full = await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2"), { ...name("TEST-SI-002", "A2", "A3") }], { source: "MANUAL" });
    expect(full).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/holds 4999 unpublished changes and can take 5000 at most/) });
    const last = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "B", "C")], { source: "MANUAL" });
    expect(last.ok).toBe(true);
    expect(await redoDraftChange(admin, "d1", "gone0")).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/can take 5000 at most/) });
    // Still loads, so undo and publish stay possible.
    expect((await loadDraft(t, "d1"))!.changes.filter((c) => !c.undone)).toHaveLength(MAX_OPEN_CHANGES);
    expect(await undoDraftChanges(admin, "d1", last.ok ? last.ids : [])).toMatchObject({ ok: true });
  });

  it("won't redo an AI-inferred change while AI features are off, as the deck page won't accept one", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "DECK", deck: { extractionId: "x1", itemKey: "ai:TEST-SI-001:name", slide: 3 }, aiInferred: true });
    const plain = await addDraftChanges(admin, "d1", [name("TEST-SI-002", "Alpha two", "A2")], { source: "MANUAL" });
    const ids = [r.ok ? r.ids[0] : "", plain.ok ? plain.ids[0] : ""];
    await undoDraftChanges(admin, "d1", ids);
    ai.available = false;
    try {
      expect(await redoDraftChange(admin, "d1", ids[0])).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/AI features are off/) });
      expect(await redoDraftChange(admin, "d1", ids[1])).toMatchObject({ ok: true });
    } finally {
      ai.available = true;
    }
    expect(await redoDraftChange(admin, "d1", ids[0])).toMatchObject({ ok: true });
  });

  it("won't retire an SI over edits the draft holds for it: they could never be published", async () => {
    const none = { retiredAt: null, retiredReason: null };
    const retire: NewChange = { entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", before: none, after: { retiredAt: "2026-11-24", retiredReason: "Merged." }, expectedBefore: none };
    const edit = await addDraftChanges(editor, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    expect(await addDraftChanges(admin, "d1", [retire], { source: "DECK" })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/TEST-SI-001 has unpublished changes in the draft \(name\).*Undo them, or publish them first/) });
    expect(active()).toHaveLength(1);
    // With its values set back in the same call (as a restore does), or once the edit is undone, it retires.
    expect(await addDraftChanges(admin, "d1", [retire, name("TEST-SI-001", "A1", "Alpha one")], { source: "RESTORE" })).toMatchObject({ ok: true });
    await stepBackDraft(admin, "d1", 0);
    expect(active()).toHaveLength(0);
    const alone = await addDraftChanges(admin, "d1", [retire], { source: "DECK" });
    expect(alone).toMatchObject({ ok: true });
    // A redo of the retirement meets the same rule.
    await undoDraftChanges(admin, "d1", alone.ok ? alone.ids : []);
    expect(await redoDraftChange(editor, "d1", edit.ok ? edit.ids[0] : "")).toMatchObject({ ok: true });
    expect(await redoDraftChange(admin, "d1", alone.ok ? alone.ids[0] : "")).toMatchObject({ ok: false, error: expect.stringMatching(/has unpublished changes in the draft \(name\)/) });
  });

  it("moves a deck item onto the redone copy of its change, along a chain of redos", async () => {
    const r = await addDraftChanges(
      admin,
      "d1",
      [
        { ...name("TEST-SI-001", "Alpha one", "A1"), deck: { itemKey: "TEST-SI-001:name", slide: 3 } },
        { ...name("TEST-SI-002", "Alpha two", "A2"), deck: { itemKey: "TEST-SI-002:name", slide: null } },
      ],
      { source: "DECK", deck: { extractionId: "x1" } },
    );
    const ids = r.ok ? r.ids : [];
    expect(db.state.changes.map((c) => [c.deckExtractionId, c.deckItemKey, c.deckSlide])).toEqual([
      ["x1", "TEST-SI-001:name", 3],
      ["x1", "TEST-SI-002:name", null],
    ]);
    db.state.deckItems = ids.map((id, i) => ({ key: `TEST-SI-00${i + 1}:name`, changeId: id, decision: null }));
    for (let i = 0; i < 2; i++) {
      const first = db.state.deckItems[0].changeId as string;
      await undoDraftChanges(admin, "d1", [first]);
      expect((await redoDraftChange(admin, "d1", first)).ok).toBe(true);
      expect(db.state.deckItems.map((x) => x.changeId)).toEqual(active().map((c) => c.id));
      expect(db.state.deckItems[0]).toMatchObject({ decision: "APPROVE", decidedBy: "Ada Admin" });
    }
  });

  it("leaves redoing a deck's change to admins, and audits what its item said before", async () => {
    for (const origin of ["PARSER", "AI"]) {
      db.state.changes = [];
      db.state.audit = [];
      const item = origin === "AI" ? "ai:TEST-SI-001:name" : "TEST-SI-001:name";
      const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "DECK", deck: { extractionId: "x1", itemKey: item, slide: 3 }, aiInferred: origin === "AI" });
      const id = r.ok ? r.ids[0] : "";
      await undoDraftChanges(admin, "d1", [id]);
      const at = new Date("2026-12-01T10:00:00Z");
      db.state.deckItems = [{ extractionId: "x1", key: item, origin, changeId: id, decision: "REJECT", decidedBy: "Bob Admin", decidedAt: at }];
      for (const actor of [editor, { id: "u-lead", name: "Lee Lead", role: "user" }]) expect(await redoDraftChange(actor, "d1", id)).toMatchObject({ ok: false, status: 403, error: expect.stringContaining("Only admins") });
      expect(db.state.deckItems[0]).toMatchObject({ decision: "REJECT", decidedBy: "Bob Admin", changeId: id });
      expect(active()).toHaveLength(0);
      const redo = await redoDraftChange(admin, "d1", id);
      const copy = redo.ok ? redo.ids[0] : "";
      expect(db.state.deckItems[0]).toMatchObject({ decision: "APPROVE", decidedBy: "Ada Admin", changeId: copy });
      expect(active()).toMatchObject([{ id: copy, aiInferred: origin === "AI" }]);
      expect(db.state.audit.filter((a) => a.entity === "DeckExtraction")).toEqual([
        {
          userId: "u-admin", action: "UPDATE", entity: "DeckExtraction", entityId: "x1",
          before: { items: [{ key: item, decision: "REJECT", decidedBy: "Bob Admin", decidedAt: at.toISOString(), changeId: id }] },
          after: { decision: "APPROVE", keys: [item], changes: [copy], redoOf: id },
        },
      ]);
    }
  });

  it("refuses redoing an edit to an SI retired in the draft, except a value as last published", async () => {
    const none = { retiredAt: null, retiredReason: null };
    const gone = { retiredAt: "2026-11-24", retiredReason: "Done." };
    const edit = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    const id = edit.ok ? edit.ids[0] : "";
    await undoDraftChanges(admin, "d1", [id]);
    await addDraftChanges(admin, "d1", [{ entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", before: none, after: gone, expectedBefore: none }], { source: "MANUAL" });
    for (const actor of [admin, editor, { id: "u-lead", name: "Lee Lead", role: "user" }]) expect(await redoDraftChange(actor, "d1", id)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("is retired in the draft") });
    expect(active().map((c) => c.field)).toEqual(["retire"]);
    await undoDraftChanges(admin, "d1", [active()[0].id as string]);
    expect(await redoDraftChange(editor, "d1", id)).toMatchObject({ ok: true });
    // A restore that retires an SI and puts its values back as published can be redone.
    const restore = await addDraftChanges(admin, "d1", [{ ...name("TEST-SI-001", "A1", "Alpha one") }, { entity: "INITIATIVE", key: "TEST-SI-001", field: "retire", before: none, after: gone, expectedBefore: none }], { source: "RESTORE" });
    const rid = restore.ok ? restore.ids[0] : "";
    await undoDraftChanges(admin, "d1", [rid]);
    expect(await redoDraftChange(admin, "d1", rid)).toMatchObject({ ok: true });
  });

  it("lets an editor undo their own change that they couldn't make now, and no one else's", async () => {
    const add = async () => {
      db.state.changes = [];
      const r = await addDraftChanges(admin, "d1", [{ entity: "AREA", key: "ALPHA", field: "kpiTarget", before: "100", after: "120", expectedBefore: "100" }], { source: "MANUAL" });
      return r.ok ? r.ids[0] : "";
    };
    const theirs = await add();
    expect(await undoDraftChanges(editor, "d1", [theirs])).toMatchObject({ ok: false, status: 403 });
    const own = await add();
    db.state.changes[0].createdById = editor.id;
    expect(await undoDraftChanges(editor, "d1", [own])).toMatchObject({ ok: true });
  });

  it("says how many changes one undo may take", async () => {
    expect(await undoDraftChanges(admin, "d1", Array.from({ length: MAX_CHANGES_PER_CALL + 1 }, (_, i) => `c${i}`))).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/At most 500 changes.*step back/) });
    expect(await undoDraftChanges(admin, "d1", [])).toMatchObject({ ok: false, status: 400 });
  });

  it("refuses redoing a change that isn't undone or doesn't exist", async () => {
    const r = await addDraftChanges(admin, "d1", [name("TEST-SI-001", "Alpha one", "A1")], { source: "MANUAL" });
    expect(await redoDraftChange(admin, "d1", r.ok ? r.ids[0] : "")).toMatchObject({ ok: false, status: 409 });
    expect(await redoDraftChange(admin, "d1", "nope")).toMatchObject({ ok: false, status: 404 });
  });
});
