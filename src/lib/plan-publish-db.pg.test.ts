import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The app's client is built for Workers (WASM); tests use the Node client the CLI scripts use.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("../../prisma/generated/node/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PLAN_DRAFT_TEST_DATABASE_URL }) }) };
});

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
  const admin = { id: "u-admin", name: "Ada Admin", role: "admin" };
  let planId = "";
  let draftId = "";
  let v1 = "";
  let activeBefore: string[] = [];
  let priorSetting: string | null = null;
  const si1 = `${code}-SI-1`;

  beforeAll(async () => {
    pub = await import("./plan-publish-db");
    drafts = await import("./plan-draft-db");
    const baseline = await import("./plan-baseline");
    db = (await import("@/lib/prisma")).prisma as unknown as typeof db;
    activeBefore = (await db.planVersion.findMany({ where: { active: true }, select: { id: true } })).map((p) => p.id);
    priorSetting = (await db.setting.findUnique({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY } }))?.value ?? null;
    await db.setting.upsert({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY }, create: { key: drafts.PLAN_DRAFT_SETTING_KEY, value: "on" }, update: { value: "on" } });
    const plan = await db.planVersion.create({ data: { code, title: "Test plan" } });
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
    if (priorSetting === null) await db.setting.deleteMany({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY } });
    else await db.setting.update({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY }, data: { value: priorSetting } });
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
    expect(r).toMatchObject({ ok: true, number: 2, changes: 2 });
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
});
