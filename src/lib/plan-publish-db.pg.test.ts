import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The app's client is built for Workers (WASM); tests use the Node client the CLI scripts use.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("../../prisma/generated/node/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PLAN_DRAFT_TEST_DATABASE_URL }) }) };
});

// AI features on: a redo of an AI-inferred change asks (the real switch is a shared row that the AI fill tests flip).
vi.mock("@/lib/ai-features", () => ({ getAiFeatures: async () => ({ available: true, reason: null }) }));

// Publish and restore on a real, disposable Postgres with the migrations
// applied. Skipped unless PLAN_DRAFT_TEST_DATABASE_URL is set (a local
// container): never point it at a shared or production database (a publish
// makes its plan the active one, as every import does; the test puts the
// active flags back). Test fixtures only: neutral codes, not business data.
const url = process.env.PLAN_DRAFT_TEST_DATABASE_URL;

describe.skipIf(!url)("plan publish and restore on real Postgres", () => {
  let pub: typeof import("./plan-publish-db");
  let drafts: typeof import("./plan-draft-db");
  let db: import("../../prisma/generated/node/client").PrismaClient;
  const code = `TPUB${Date.now().toString(36).toUpperCase()}`;
  const admin = { id: `${code}-admin`, name: "Ada Admin", role: "admin" };
  let planId = "";
  let draftId = "";
  let v1 = "";
  let activeBefore: string[] = [];
  const si1 = `${code}-SI-1`;

  beforeAll(async () => {
    pub = await import("./plan-publish-db");
    drafts = await import("./plan-draft-db");
    const baseline = await import("./plan-baseline");
    db = (await import("@/lib/prisma")).prisma as unknown as typeof db;
    await db.user.create({ data: { ...admin, email: `${admin.id}@example.test` } });
    activeBefore = (await db.planVersion.findMany({ where: { active: true }, select: { id: true } })).map((p) => p.id);
    await db.setting.upsert({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY }, create: { key: drafts.PLAN_DRAFT_SETTING_KEY, value: "on" }, update: { value: "on" } });
    // The active plan, as a draft's is (a publish refuses for a plan that isn't); afterAll puts the active flags back.
    const plan = await db.planVersion.create({ data: { code, title: "Test plan", active: true } });
    planId = plan.id;
    const area = await db.strategicArea.create({ data: { planVersionId: plan.id, kind: "VALUE_DRIVER", code: "ALPHA", name: "Alpha", goal: "Alpha goal", owner: "Owen Owner", order: 1, kpiName: "Alpha measure", kpiTarget: "10" } });
    await db.kpiDefinition.create({ data: { metricKey: `${code}:ALPHA`, name: "Alpha measure", target: "Reviewed 12", sourceType: "MANUAL", strategicAreaId: area.id } });
    for (const n of [1, 2]) {
      await db.initiative.create({
        data: {
          code: `${code}-SI-${n}`, name: `Si ${n}`, value: 3, lift: 3, quadrant: "QUICK_WIN", planVersionId: plan.id, strategicAreaId: area.id, cimDriver: "ALPHA",
          sourceManaged: true, sourceKey: `alpha:si-${n}`, teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", quantTarget: "20", baseline: "10",
          milestones: { create: [{ title: `Milestone ${n}`, order: 0, dueAt: new Date("2027-01-31T00:00:00Z") }] },
        },
      });
    }
    const t = (f: (tx: never) => Promise<unknown>) => db.$transaction((tx) => f(tx as never), { isolationLevel: "Serializable", timeout: 60_000 });
    const dry = baseline.planBaseline(await baseline.loadBaselineState(db as never, code), new Date());
    if (dry.kind !== "create") throw new Error("fixture");
    const record = (await t((tx) => baseline.writeBaseline(tx, code, dry.hash.slice(0, 12), new Date(), "Test"))) as { releaseId: string; draftId: string };
    v1 = record.releaseId;
    draftId = record.draftId;
  });

  afterAll(async () => {
    if (!db) return;
    await db.planChange.deleteMany({ where: { draftId } });
    await db.planDraft.deleteMany({ where: { id: draftId } });
    await db.planRelease.deleteMany({ where: { planVersionId: planId } });
    await db.importRun.deleteMany({ where: { planVersionId: planId } });
    await db.initiativeMilestone.deleteMany({ where: { initiative: { planVersionId: planId } } });
    await db.initiative.deleteMany({ where: { planVersionId: planId } });
    await db.kpiDefinition.deleteMany({ where: { metricKey: `${code}:ALPHA` } });
    await db.strategicArea.deleteMany({ where: { planVersionId: planId } });
    await db.planVersion.deleteMany({ where: { id: planId } });
    await db.planVersion.updateMany({ where: { id: { in: activeBefore } }, data: { active: true } });
    // The `plan.draft` setting stays "on": the real-Postgres files run in parallel on the same disposable database, and switching it back under another file fails that file's writes.
    await db.user.deleteMany({ where: { id: { startsWith: code } } });
    await db.$disconnect();
  });

  const add = (field: string, before: unknown, after: unknown, key = si1, entity: "INITIATIVE" | "KPI" = "INITIATIVE") => drafts.addDraftChanges(admin, draftId, [{ entity, key, field, before, after, expectedBefore: before }], { source: "MANUAL" });
  const preview = async () => {
    const r = await pub.previewPublish(admin, draftId);
    if (!r.ok) throw new Error(r.error);
    return r.preview;
  };

  it("publishes the draft as version 2: live written, measure's own target kept, changes marked, draft moved on", async () => {
    expect((await add("quantTarget", "20", "25")).ok).toBe(true);
    expect((await add("target", "Reviewed 12", "Reviewed 14", `${code}:ALPHA`, "KPI")).ok).toBe(true);
    const p = await preview();
    expect(p).toMatchObject({ baseNumber: 1, nextNumber: 2, openChanges: 2, drift: [], errors: [] });
    expect(p.lines.map((l) => `${l.field}:${String(l.to)}`).sort()).toEqual(["quantTarget:25", "target:Reviewed 14"]);
    const r = await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {}, note: "First publish" });
    expect(r.ok ? r : r.error).toMatchObject({ ok: true, number: 2, changes: 2 });
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).quantTarget).toBe("25");
    expect((await db.kpiDefinition.findUniqueOrThrow({ where: { metricKey: `${code}:ALPHA` } })).target).toBe("Reviewed 14");
    // The area's own headline target is untouched by the measure's change.
    expect((await db.strategicArea.findFirstOrThrow({ where: { planVersionId: planId, code: "ALPHA" } })).kpiTarget).toBe("10");
    const release = await db.planRelease.findFirstOrThrow({ where: { planVersionId: planId, number: 2 } });
    expect(release).toMatchObject({ kind: "PUBLISH", note: "First publish", publishedBy: "Ada Admin" });
    expect(release.importRunId).toBeTruthy();
    expect(await db.planChange.count({ where: { draftId, releaseId: release.id } })).toBe(2);
    expect((await db.planDraft.findUniqueOrThrow({ where: { id: draftId } })).baseReleaseId).toBe(release.id);
    expect(await db.auditLog.count({ where: { entity: "PlanRelease", entityId: release.id } })).toBe(1);
    expect((await preview()).errors).toContain("The draft has no unpublished changes.");
  });

  it("asks the admin about a live edit made outside the draft, and keeps live when told to", async () => {
    await db.initiative.update({ where: { code: si1 }, data: { baseline: "11" } });
    expect((await add("baseline", "10", "12")).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => [d.key, d.live, d.draft, d.base])).toEqual([[`${si1}:baseline`, "11", "12", "10"]]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} })).toMatchObject({ ok: false, status: 400 });
    const r = await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si1}:baseline`]: "keep" } });
    expect(r).toMatchObject({ ok: true, number: 3 });
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).baseline).toBe("11");
  });

  it("refuses a publish whose preview is stale, and a non-admin", async () => {
    expect((await add("quantTarget", "25", "26")).ok).toBe(true);
    const p = await preview();
    expect((await add("quantTarget", "26", "27")).ok).toBe(true);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} })).toMatchObject({ ok: false, status: 409 });
    expect(await pub.publishDraft({ ...admin, role: "editor" }, draftId, { hash: (await preview()).hash, choices: {} })).toMatchObject({ ok: false, status: 403 });
  });

  it("goes by the person's own row: a session that still says admin can't publish, restore or preview either", async () => {
    const people = [
      { id: `${code}-editor`, name: "Eli Editor", role: "editor", appAccess: ["initiatives"] },
      { id: `${code}-user`, name: "Una User", role: "user", appAccess: ["initiatives"] },
      { id: `${code}-out`, name: "Noa None", role: "editor", appAccess: [] },
    ];
    await db.user.createMany({ data: people.map((p) => ({ ...p, email: `${p.id}@example.test` })) });
    const p = await preview();
    expect(p.errors).toEqual([]);
    const restore = await pub.previewRestore(admin, draftId, 1);
    if (!restore.ok) throw new Error(restore.error);
    const before = [await db.planRelease.count({ where: { planVersionId: planId } }), await db.planChange.count({ where: { draftId } })];
    // The last has no row at all (deleted since they signed in).
    for (const { id, name } of [...people, { id: `${code}-gone`, name: "Gia Gone" }]) {
      const stale = { id, name, role: "admin" };
      const refused = { ok: false, status: 403, error: "Only admins can publish or restore the plan." };
      expect(await pub.previewPublish(stale, draftId)).toEqual(refused);
      expect(await pub.publishDraft(stale, draftId, { hash: p.hash, choices: {} })).toEqual(refused);
      expect(await pub.previewRestore(stale, draftId, 1)).toEqual(refused);
      expect(await pub.restoreVersion(stale, draftId, 1, restore.preview.hash)).toEqual(refused);
    }
    expect([await db.planRelease.count({ where: { planVersionId: planId } }), await db.planChange.count({ where: { draftId } })]).toEqual(before);
    expect((await live(si1)).quantTarget).toBe("25");
    // The same preview is still good for an admin (the next test publishes).
    expect((await preview()).hash).toBe(p.hash);
  });

  it("refuses a restore by an admin demoted while it waits for the draft's lock", async () => {
    const late = { id: `${code}-late`, name: "Lou Late", role: "admin" };
    await db.user.create({ data: { ...late, appAccess: ["initiatives"], email: `${late.id}@example.test` } });
    const restore = await pub.previewRestore(late, draftId, 1);
    if (!restore.ok) throw new Error(restore.error);
    const before = await db.planChange.count({ where: { draftId } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    const writer = db.$transaction(
      async (tx) => {
        await tx.planDraft.update({ where: { id: draftId }, data: { revision: { increment: 1 } } });
        held();
        await gate;
      },
      { timeout: 30_000 },
    );
    await holding;
    const restoring = pub.restoreVersion(late, draftId, 1, restore.preview.hash);
    await new Promise((r) => setTimeout(r, 300));
    await db.user.update({ where: { id: late.id }, data: { role: "editor" } });
    release();
    await writer;
    expect(await restoring).toEqual({ ok: false, status: 403, error: "Only admins can publish or restore the plan." });
    expect(await db.planChange.count({ where: { draftId } })).toBe(before);
  });

  it("refuses a publish by an admin demoted while it waits for the draft's lock, when the writer it waited for rolls back", async () => {
    const late = { id: `${code}-late2`, name: "Pat Late", role: "admin" };
    await db.user.create({ data: { ...late, appAccess: ["initiatives"], email: `${late.id}@example.test` } });
    const p = await pub.previewPublish(late, draftId);
    if (!p.ok) throw new Error(p.error);
    expect(p.preview.errors).toEqual([]);
    const releases = await db.planRelease.count({ where: { planVersionId: planId } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // A refused draft write: it takes the lock, then rolls back, so nothing it did fails the publish that waited.
    const writer = db
      .$transaction(
        async (tx) => {
          await tx.planDraft.update({ where: { id: draftId }, data: { revision: { increment: 1 } } });
          held();
          await gate;
          throw new Error("refused");
        },
        { timeout: 30_000 },
      )
      .catch(() => undefined);
    await holding;
    const publishing = pub.publishDraft(late, draftId, { hash: p.preview.hash, choices: {} });
    await new Promise((r) => setTimeout(r, 300));
    await db.user.update({ where: { id: late.id }, data: { role: "editor" } });
    release();
    await writer;
    expect(await publishing).toEqual({ ok: false, status: 403, error: "Only admins can publish or restore the plan." });
    expect(await db.planRelease.count({ where: { planVersionId: planId } })).toBe(releases);
    expect((await preview()).hash).toBe(p.preview.hash);
  });

  it("lets a writer and a publish race: both succeed, and the write lands in the version or stays open", async () => {
    const p = await preview();
    const [published, written] = await Promise.all([pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} }), add("name", "Si 1", "Renamed 1")]);
    expect(written.ok).toBe(true);
    // The publish took the lock first (the write then waits and stays open) or second (its preview is stale: 409, nothing written).
    if (published.ok) {
      const change = await db.planChange.findFirstOrThrow({ where: { draftId, field: "name" } });
      expect(change.releaseId).toBeNull();
      expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).name).toBe("Si 1");
    } else {
      expect(published).toMatchObject({ status: 409 });
    }
    const again = await preview();
    expect(again.errors).toEqual([]);
    expect(await pub.publishDraft(admin, draftId, { hash: again.hash, choices: {} })).toMatchObject({ ok: true });
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).name).toBe("Renamed 1");
  });

  it("restores version 1 into the draft as one batch, and publishes it as a RESTORE version", async () => {
    const r = await pub.previewRestore(admin, draftId, 1);
    if (!r.ok) throw new Error(r.error);
    expect(r.preview.changes.map((c) => `${c.key}:${c.field}`).sort()).toEqual([`${code}:ALPHA:target`, `${si1}:baseline`, `${si1}:name`, `${si1}:quantTarget`].sort());
    expect(await pub.restoreVersion(admin, draftId, 1, "stale")).toMatchObject({ ok: false, status: 409 });
    const added = await pub.restoreVersion(admin, draftId, 1, r.preview.hash);
    expect(added).toMatchObject({ ok: true, added: 4 });
    expect(new Set((await db.planChange.findMany({ where: { draftId, releaseId: null, undoneAt: null }, select: { batchId: true, source: true } })).map((c) => `${c.source}:${c.batchId}`)).size).toBe(1);
    const p = await preview();
    // Live's baseline 11 was kept at version 3, so version 1's 10 is a plain change now.
    expect(p.drift).toEqual([]);
    const done = await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} });
    expect(done.ok).toBe(true);
    const release = await db.planRelease.findFirstOrThrow({ where: { planVersionId: planId }, orderBy: { number: "desc" } });
    expect(release).toMatchObject({ kind: "RESTORE", restoredFromReleaseId: v1 });
    const si = await db.initiative.findUniqueOrThrow({ where: { code: si1 } });
    expect([si.name, si.quantTarget, si.baseline]).toEqual(["Si 1", "20", "10"]);
    expect((await db.kpiDefinition.findUniqueOrThrow({ where: { metricKey: `${code}:ALPHA` } })).target).toBe("Reviewed 12");
  });

  const si2 = `${code}-SI-2`;
  const live = (c: string) => db.initiative.findUniqueOrThrow({ where: { code: c } });
  const publishNow = async (choices: Record<string, "keep" | "take"> = {}) => {
    const p = await preview();
    expect(p.errors).toEqual([]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices })).toMatchObject({ ok: true });
    return p;
  };
  const newSi = (n: number) => ({ fields: { name: `Si ${n}`, strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor" }, tables: { risks: [], dependencies: [], milestones: [] }, sourceKey: `alpha:si-${n}` });

  it("refuses, overwriting nothing, when a live edit commits while the publish runs", async () => {
    expect((await add("quantTarget", "20", "25")).ok).toBe(true);
    const p = await preview();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let edited!: () => void;
    const editing = new Promise<void>((r) => (edited = r));
    const editor = db.$transaction(
      async (tx) => {
        await tx.initiative.update({ where: { code: si1 }, data: { quantTarget: "99" } });
        edited();
        await gate;
      },
      { timeout: 30_000 },
    );
    await editing;
    const publishing = pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await editor;
    expect(await publishing).toMatchObject({ ok: false, status: 409 });
    expect((await live(si1)).quantTarget).toBe("99");
    // Live back as it was and the change undone, for the next tests.
    await db.initiative.update({ where: { code: si1 }, data: { quantTarget: "20" } });
    const open = await db.planChange.findMany({ where: { draftId, releaseId: null, undoneAt: null }, select: { id: true } });
    expect((await drafts.undoDraftChanges(admin, draftId, open.map((c) => c.id))).ok).toBe(true);
  });

  it("doesn't let a publish stand in for the last file import", async () => {
    const { loadCharterState } = await import("./charter-import-db");
    expect(await db.importRun.count({ where: { planVersionId: planId } })).toBeGreaterThan(0);
    const state = await loadCharterState(db as never, { plan: { code, title: "Test plan" }, areas: [], initiatives: [], retired: [] } as never, { decisions: { accept: [], keep: [] } });
    expect(state.priorRun).toBeNull();
  });

  it("asks before retiring again an SI brought back live, and leaves it active when told to keep live", async () => {
    expect((await add("retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged" }, si2)).ok).toBe(true);
    await publishNow();
    expect((await live(si2)).retiredAt).not.toBeNull();
    await db.initiative.update({ where: { code: si2 }, data: { retiredAt: null, retiredReason: null } });
    expect((await add("baseline", "10", "13")).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => [d.key, d.reason])).toEqual([[`${si2}:restored-live`, "restored-live"]]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {} })).toMatchObject({ ok: false, status: 400 });
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si2}:restored-live`]: "keep" } })).toMatchObject({ ok: true });
    expect((await live(si2)).retiredAt).toBeNull();
    expect((await live(si1)).baseline).toBe("13");
  });

  it("publishes past a live retirement with no reason, and writes a reason the draft corrects", async () => {
    await db.initiative.update({ where: { code: si2 }, data: { retiredAt: new Date("2026-11-30T00:00:00Z"), retiredReason: null } });
    expect((await add("baseline", "13", "14")).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => d.key)).toEqual([`${si2}:retiredAt`]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si2}:retiredAt`]: "keep" } })).toMatchObject({ ok: true });
    expect((await add("baseline", "14", "15")).ok).toBe(true);
    await publishNow();
    expect((await add("retire", { retiredAt: "2026-11-30", retiredReason: null }, { retiredAt: "2026-11-30", retiredReason: "Corrected reason" }, si2)).ok).toBe(true);
    const q = await publishNow();
    expect(q.lines).toEqual([{ subject: si2, field: "retiredReason", from: null, to: "Corrected reason" }]);
    const row = await live(si2);
    expect(row.retiredReason).toBe("Corrected reason");
    expect(await db.auditLog.count({ where: { entity: "Initiative", entityId: row.id, after: { path: ["retiredReason"], equals: "Corrected reason" } } })).toBe(1);
  });

  it("refuses the draft's edits to an SI it holds retired, naming it", async () => {
    expect((await add("name", "Si 2", "Renamed 2", si2)).ok).toBe(true);
    const p = await preview();
    expect(p.errors).toEqual([expect.stringContaining(`${si2} is retired in the draft, so its name change can't go live`)]);
    const open = await db.planChange.findMany({ where: { draftId, releaseId: null, undoneAt: null }, select: { id: true } });
    expect((await drafts.undoDraftChanges(admin, draftId, open.map((c) => c.id))).ok).toBe(true);
  });

  it("leaves out a retired SI deleted live, and asks before recreating an active one", async () => {
    await db.initiativeMilestone.deleteMany({ where: { initiative: { code: si2 } } });
    await db.initiative.delete({ where: { code: si2 } });
    expect((await add("create", null, newSi(3), `${code}-SI-3`)).ok).toBe(true);
    const p = await publishNow();
    expect(p.warnings).toContain(`${si2} was deleted live; it stays deleted.`);
    const si3 = `${code}-SI-3`;
    expect((await live(si3)).name).toBe("Si 3");
    await db.initiative.delete({ where: { code: si3 } });
    expect((await add("baseline", "15", "16")).ok).toBe(true);
    const q = await preview();
    expect(q.drift.map((d) => d.key)).toEqual([`${si3}:deleted`]);
    expect(await pub.publishDraft(admin, draftId, { hash: q.hash, choices: { [`${si3}:deleted`]: "keep" } })).toMatchObject({ ok: true });
    expect(await db.initiative.findUnique({ where: { code: si3 } })).toBeNull();
  });

  it("leaves out an SI the draft added and a restore retired before it was ever published", async () => {
    expect(await pub.previewRestore(admin, draftId, 99_999_999_999)).toMatchObject({ ok: false, status: 404 });
    const si4 = `${code}-SI-4`;
    expect((await add("create", null, newSi(4), si4)).ok).toBe(true);
    const latest = (await db.planRelease.findFirstOrThrow({ where: { planVersionId: planId }, orderBy: { number: "desc" } })).number;
    const r = await pub.previewRestore(admin, draftId, latest);
    if (!r.ok) throw new Error(r.error);
    expect(r.preview.changes.map((c) => `${c.key}:${c.field}`)).toEqual([`${si4}:retire`]);
    expect(await pub.restoreVersion(admin, draftId, latest, r.preview.hash)).toMatchObject({ ok: true });
    const p = await publishNow();
    expect(p.warnings).toContain(`${si4} was added in the draft and retired before it was published; it is left out.`);
    expect(await db.initiative.findUnique({ where: { code: si4 } })).toBeNull();
  });

  const si5 = `${code}-SI-5`;
  const retirementOf = async (c: string) => {
    const r = await live(c);
    return { retiredAt: r.retiredAt ? r.retiredAt.toISOString().slice(0, 10) : null, retiredReason: r.retiredReason };
  };
  const latestNumber = async () => (await db.planRelease.findFirstOrThrow({ where: { planVersionId: planId }, orderBy: { number: "desc" } })).number;

  it("asks about an SI brought back live even when the draft moved its retirement day", async () => {
    expect((await add("create", null, newSi(5), si5)).ok).toBe(true);
    await publishNow();
    expect((await add("retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged" }, si5)).ok).toBe(true);
    await publishNow();
    await db.initiative.update({ where: { code: si5 }, data: { retiredAt: null, retiredReason: null } });
    expect((await add("retire", { retiredAt: "2026-11-24", retiredReason: "Merged" }, { retiredAt: "2026-11-30", retiredReason: "Merged" }, si5)).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => d.key)).toEqual([`${si5}:restored-live`]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si5}:restored-live`]: "keep" } })).toMatchObject({ ok: true });
    expect((await live(si5)).retiredAt).toBeNull();
  });

  it("asks when live changed a retirement's reason and the draft its day, once, and takes the draft's when told", async () => {
    expect((await add("retire", { retiredAt: null, retiredReason: null }, { retiredAt: "2026-11-24", retiredReason: "Merged" }, si5)).ok).toBe(true);
    await publishNow();
    await db.initiative.update({ where: { code: si5 }, data: { retiredReason: "Changed live" } });
    expect((await add("retire", { retiredAt: "2026-11-24", retiredReason: "Merged" }, { retiredAt: "2026-11-30", retiredReason: "Merged" }, si5)).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => [d.key, d.live])).toEqual([[`${si5}:retirement`, "retired 2026-11-24 · Changed live"]]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si5}:retirement`]: "take" } })).toMatchObject({ ok: true });
    expect(await retirementOf(si5)).toEqual({ retiredAt: "2026-11-30", retiredReason: "Merged" });
  });

  it("restores a version that holds an SI retired without bringing back its old values, and publishes", async () => {
    const k = await latestNumber();
    // Since version k: brought back and renamed live, kept live at the next publish.
    await db.initiative.update({ where: { code: si5 }, data: { retiredAt: null, retiredReason: null, name: "Renamed live 5" } });
    expect((await add("baseline", "16", "17")).ok).toBe(true);
    const p = await preview();
    expect(p.drift.map((d) => d.key)).toEqual([`${si5}:restored-live`]);
    expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: { [`${si5}:restored-live`]: "keep" } })).toMatchObject({ ok: true });
    const r = await pub.previewRestore(admin, draftId, k);
    if (!r.ok) throw new Error(r.error);
    expect(r.preview.changes.filter((c) => c.key === si5).map((c) => c.field)).toEqual(["retire"]);
    expect(r.preview.problems).toContain(`${si5} is retired in version ${k}: it comes back retired, with its name as last published, not as in version ${k}.`);
    expect(await pub.restoreVersion(admin, draftId, k, r.preview.hash)).toMatchObject({ ok: true });
    await publishNow();
    const row = await live(si5);
    expect([row.retiredAt?.toISOString().slice(0, 10), row.name]).toEqual(["2026-11-30", "Renamed live 5"]);
  });

  it("writes an objective the draft cleared, audited", async () => {
    expect((await add("valueWhenComplete", null, "Value one")).ok).toBe(true);
    await publishNow();
    expect((await live(si1)).valueWhenComplete).toBe("Value one");
    expect((await add("valueWhenComplete", "Value one", null)).ok).toBe(true);
    const p = await publishNow();
    expect(p.lines).toEqual([{ subject: si1, field: "valueWhenComplete", from: "Value one", to: null }]);
    const row = await live(si1);
    expect(row.valueWhenComplete).toBeNull();
    expect(await db.auditLog.count({ where: { entity: "Initiative", entityId: row.id, before: { path: ["valueWhenComplete"], equals: "Value one" } } })).toBe(1);
  });

  it("publishes AI-inferred values only with the admin's tick, checked on the server", async () => {
    const added = await drafts.addDraftChanges(admin, draftId, [{ entity: "INITIATIVE", key: si1, field: "ebitdaValue", before: null, after: "None yet", expectedBefore: null, note: "AI-inferred from slide 4: “EBITDA: None yet”" }], { source: "DECK", aiInferred: true });
    expect(added.ok).toBe(true);
    const p = await preview();
    expect(p.aiInferred).toMatchObject([{ subject: `${si1} Si 1`, field: "ebitdaValue", before: null, after: "None yet", note: "AI-inferred from slide 4: “EBITDA: None yet”", replaced: false }]);
    // However the call is made, a missing tick, or anything but true, refuses and writes nothing.
    for (const aiChecked of [undefined, false, "yes" as unknown as boolean]) {
      expect(await pub.publishDraft(admin, draftId, { hash: p.hash, choices: {}, aiChecked })).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/Tick that you checked the 1 AI-inferred value/) });
    }
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).ebitdaValue).toBeNull();
    // Undone and redone it is still AI-inferred; a later edit replaces it, and the tick is still asked.
    const id = added.ok ? added.ids[0] : "";
    expect((await drafts.undoDraftChanges(admin, draftId, [id])).ok).toBe(true);
    expect((await preview()).aiInferred).toEqual([]);
    expect((await drafts.redoDraftChange(admin, draftId, id)).ok).toBe(true);
    expect((await preview()).aiInferred).toHaveLength(1);
    expect((await add("ebitdaValue", "None yet", "None")).ok).toBe(true);
    const replaced = await preview();
    expect(replaced.aiInferred).toMatchObject([{ replaced: true }]);
    expect(await pub.publishDraft(admin, draftId, { hash: replaced.hash, choices: {} })).toMatchObject({ ok: false, status: 400 });
    const done = await pub.publishDraft(admin, draftId, { hash: replaced.hash, choices: {}, aiChecked: true });
    expect(done).toMatchObject({ ok: true });
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si1 } })).ebitdaValue).toBe("None");
    const audit = await db.auditLog.findFirstOrThrow({ where: { entity: "PlanRelease", entityId: done.ok ? done.releaseId : "" } });
    expect(audit.after).toMatchObject({ aiInferredChecked: [expect.any(String)] });
    expect((await preview()).aiInferred).toEqual([]);
    // The change undone before this publish is history now: it leaves the draft with the version, and can't be redone onto the new base.
    const after = await db.planDraft.findUniqueOrThrow({ where: { id: draftId }, select: { nextSeq: true, baseRelease: { select: { throughSeq: true } } } });
    expect(after.baseRelease?.throughSeq).toBe(after.nextSeq - 1);
    expect(await db.planChange.count({ where: { draftId, releaseId: null, undoneAt: { not: null } } })).toBeGreaterThan(0);
    expect((await db.$transaction((tx) => drafts.loadDraft(tx as never, draftId)))!.changes).toEqual([]);
    expect(await drafts.redoDraftChange(admin, draftId, id)).toMatchObject({ ok: false, status: 404 });
  });
});
