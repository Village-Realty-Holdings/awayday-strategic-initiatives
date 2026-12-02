import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ImportSnapshot } from "./charter-import-plan";

// The app's client is built for Workers (WASM); tests use the Node client the CLI scripts use.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("../../prisma/generated/node/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  return { prisma: new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PLAN_DRAFT_TEST_DATABASE_URL }) }) };
});

// Runs against a real, disposable Postgres with the migrations applied, because
// locking can't be faked. Skipped unless PLAN_DRAFT_TEST_DATABASE_URL is set,
// e.g. a local container: never point it at a shared or production database.
// Test fixtures only: neutral codes, not business data.
const url = process.env.PLAN_DRAFT_TEST_DATABASE_URL;

describe.skipIf(!url)("plan draft writers on real Postgres", () => {
  let mod: typeof import("./plan-draft-db");
  let db: import("../../prisma/generated/node/client").PrismaClient;
  const code = `TEST-PG-${Date.now()}`;
  const admin = { id: "u-admin", name: "Ada Admin", role: "admin" };
  let draftId = "";
  let priorSetting: string | null = null;

  beforeAll(async () => {
    mod = await import("./plan-draft-db");
    db = (await import("@/lib/prisma")).prisma as unknown as typeof db;
    const fields = (name: string) => ({ name, strategicArea: "ALPHA", teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: "An objective.", quantMetric: "A metric", quantTarget: "10", baseline: "5", ebitdaValue: null, investmentCost: null, status: "ON_TRACK" });
    const snapshot: ImportSnapshot = { version: 2, sis: {}, areas: {}, kpis: {} };
    for (let i = 1; i <= 8; i++) snapshot.sis[`TEST-SI-00${i}`] = { fields: fields(`Si ${i}`), tables: { risks: [], dependencies: [], milestones: [] }, sourceKey: null, retiredAt: null, retiredReason: null };
    const plan = await db.planVersion.create({ data: { code, title: "Test plan" } });
    const release = await db.planRelease.create({ data: { planVersionId: plan.id, number: 1, kind: "BASELINE", snapshot: snapshot as object, snapshotHash: "test" } });
    draftId = (await db.planDraft.create({ data: { planVersionId: plan.id, baseReleaseId: release.id } })).id;
    priorSetting = (await db.setting.findUnique({ where: { key: mod.PLAN_DRAFT_SETTING_KEY } }))?.value ?? null;
    await db.setting.upsert({ where: { key: mod.PLAN_DRAFT_SETTING_KEY }, create: { key: mod.PLAN_DRAFT_SETTING_KEY, value: "on" }, update: { value: "on" } });
  });

  afterAll(async () => {
    if (!db) return;
    const plan = await db.planVersion.findUnique({ where: { code } });
    if (plan) {
      await db.planChange.deleteMany({ where: { draftId } });
      await db.planDraft.deleteMany({ where: { id: draftId } });
      await db.planRelease.deleteMany({ where: { planVersionId: plan.id } });
      await db.planVersion.delete({ where: { id: plan.id } });
    }
    if (priorSetting === null) await db.setting.deleteMany({ where: { key: mod.PLAN_DRAFT_SETTING_KEY } });
    else await db.setting.update({ where: { key: mod.PLAN_DRAFT_SETTING_KEY }, data: { value: priorSetting } });
    await db.$disconnect();
  });

  it("lets 8 people change different fields at once, in a gapless order", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => mod.addDraftChanges(admin, draftId, [{ entity: "INITIATIVE", key: `TEST-SI-00${i + 1}`, field: "name", before: `Si ${i + 1}`, after: `Changed ${i + 1}`, expectedBefore: `Si ${i + 1}` }], { source: "MANUAL" })),
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    const seqs = (await db.planChange.findMany({ where: { draftId }, select: { seq: true }, orderBy: { seq: "asc" } })).map((r) => r.seq);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("lets only one of two people change the same field from the same value", async () => {
    const edit = (after: string) => mod.addDraftChanges(admin, draftId, [{ entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "10", after, expectedBefore: "10" }], { source: "MANUAL" });
    const results = await Promise.all([edit("11"), edit("12")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ status: 409, conflict: { setBy: { by: "Ada Admin" } } });
  });
});
