import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Tx } from "./plan-baseline";

// The backfill's writes and revert on a real, disposable Postgres with the
// migrations applied. Skipped unless PLAN_DRAFT_TEST_DATABASE_URL is set (a
// local container): never point it at a shared or production database.
// Test fixtures only: neutral codes, not business data.
const url = process.env.PLAN_DRAFT_TEST_DATABASE_URL;

describe.skipIf(!url)("plan baseline backfill on real Postgres", () => {
  let mod: typeof import("./plan-baseline");
  let db: import("../../prisma/generated/node/client").PrismaClient;
  const code = `TEST-BL-${Date.now()}`;
  const at = new Date("2026-12-02T09:00:00Z");
  let planId = "";

  // Serializable, as the script runs it. The other real-Postgres files run in parallel on the same database, and their serializable
  // publishes can fail this file's transactions with a false write conflict (P2034): retried, as a person would rerun the script.
  const tx = async <T,>(f: (t: Tx) => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await db.$transaction((t) => f(t as unknown as Tx), { isolationLevel: "Serializable", timeout: 60_000 });
      } catch (e) {
        if (!(await import("./plan-draft-db")).isWriteConflict(e) || attempt >= 5) throw e;
      }
    }
  };

  beforeAll(async () => {
    mod = await import("./plan-baseline");
    const { PrismaClient } = await import("../../prisma/generated/node/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const plan = await db.planVersion.create({ data: { code, title: "Test plan" } });
    planId = plan.id;
    const area = await db.strategicArea.create({ data: { planVersionId: plan.id, kind: "VALUE_DRIVER", code: "ALPHA", name: "Alpha", order: 1, kpiName: "Alpha measure", kpiTarget: "10" } });
    await db.kpiDefinition.create({ data: { metricKey: `${code}:ALPHA`, name: "Alpha measure", target: "12", sourceType: "MANUAL", strategicAreaId: area.id } });
    for (const n of [1, 2]) {
      await db.initiative.create({
        data: { code: `${code}-SI-${n}`, name: `Si ${n}`, value: 3, lift: 3, quadrant: "QUICK_WIN", planVersionId: plan.id, strategicAreaId: area.id, sourceManaged: true, teamLead: "Lee Lead", milestones: { create: [{ title: `Milestone ${n}`, order: 0 }] } },
      });
    }
    // Not managed by the importer: not in the baseline.
    await db.initiative.create({ data: { code: `${code}-LOCAL`, name: "Local", value: 1, lift: 1, quadrant: "FILL_IN", planVersionId: plan.id } });
  });

  afterAll(async () => {
    if (!db) return;
    await db.planChange.deleteMany({ where: { draft: { planVersionId: planId } } });
    await db.planDraft.deleteMany({ where: { planVersionId: planId } });
    await db.planRelease.deleteMany({ where: { planVersionId: planId } });
    await db.initiativeMilestone.deleteMany({ where: { initiative: { planVersionId: planId } } });
    await db.initiative.deleteMany({ where: { planVersionId: planId } });
    await db.kpiDefinition.deleteMany({ where: { metricKey: `${code}:ALPHA` } });
    await db.strategicArea.deleteMany({ where: { planVersionId: planId } });
    await db.planVersion.deleteMany({ where: { id: planId } });
    await db.auditLog.deleteMany({ where: { after: { path: ["plan"], equals: code } } });
    await db.$disconnect();
  });

  it("names the correction sets audited since the last charter import, not the import itself or a reverted set", async () => {
    const run = await db.importRun.create({ data: { planVersionId: planId, sourceFileName: "refresh.pdf", status: "CONFIRMED", createdAt: new Date(Date.now() - 60_000) } });
    const row = (after: object) => db.auditLog.create({ data: { action: "UPDATE", entity: "Initiative", entityId: "x", after: { plan: code, ...after } } });
    await row({ source: `${code} set a` });
    await row({ source: `${code} set b` });
    await row({ source: `${code} set b`, reverted: true });
    await row({ source: `${code} set c 2026-12-01` });
    await row({ source: `${code} set c revert` });
    await row({ source: `${code} deck.pptx`, importRun: run.id });
    const names = (await mod.loadBaselineState(db as unknown as Tx, code)).correctionsSince.filter((n) => n.startsWith(code));
    expect(names).toEqual([`${code} set a`]);
    await db.importRun.delete({ where: { id: run.id } });
  });

  it("reads table rows that share an order in a stable order", async () => {
    const si = await db.initiative.findFirstOrThrow({ where: { code: `${code}-SI-1` }, select: { id: true } });
    await db.initiativeMilestone.create({ data: { id: "tied-a", initiativeId: si.id, title: "Tied A", order: 5 } });
    await db.initiativeMilestone.create({ data: { id: "tied-b", initiativeId: si.id, title: "Tied B", order: 5 } });
    const read = async () => (await mod.loadBaselineState(db as unknown as Tx, code)).rows.sis.find((s) => s.code === `${code}-SI-1`)!.tables.milestones.map((m) => m.title);
    // Ticking A off (not a managed field) rewrites its row after B's on disk; the read stays in id order.
    await db.initiativeMilestone.update({ where: { id: "tied-a" }, data: { completedAt: new Date() } });
    await db.$executeRawUnsafe("ANALYZE \"InitiativeMilestone\"");
    expect(await read()).toEqual(["Milestone 1", "Tied A", "Tied B"]);
    await db.initiativeMilestone.update({ where: { id: "tied-b" }, data: { completedAt: new Date() } });
    expect(await read()).toEqual(["Milestone 1", "Tied A", "Tied B"]);
    await db.initiativeMilestone.deleteMany({ where: { initiativeId: si.id, title: { startsWith: "Tied" } } });
  });

  it("writes version 1 of the live rows and an empty draft on it, audited, and refuses a stale hash", async () => {
    const dry = mod.planBaseline(await mod.loadBaselineState(db as unknown as Tx, code), at);
    expect(dry.kind).toBe("create");
    if (dry.kind !== "create") return;
    expect(Object.keys(dry.snapshot.sis)).toEqual([`${code}-SI-1`, `${code}-SI-2`]);
    expect(dry.snapshot.kpis[`${code}:ALPHA`]).toEqual({ name: "Alpha measure", target: "12" });
    expect(dry.counts).toMatchObject({ sis: 2, areas: 1, kpis: 1, milestones: 2 });

    await expect(tx((t) => mod.writeBaseline(t, code, "0".repeat(12), at, "Test"))).rejects.toThrow(/changed since the dry run/);
    // Two applies at once: exactly one writes.
    const both = await Promise.allSettled([0, 1].map(() => tx((t) => mod.writeBaseline(t, code, dry.hash.slice(0, 12), at, "Test"))));
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.planRelease.count({ where: { planVersionId: planId } })).toBe(1);
    const record = (both.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof mod.writeBaseline>>>).value;
    const release = await db.planRelease.findUniqueOrThrow({ where: { id: record.releaseId } });
    expect(release).toMatchObject({ number: 1, kind: "BASELINE", snapshotHash: dry.hash, importRunId: null });
    expect(await db.planDraft.findUniqueOrThrow({ where: { id: record.draftId } })).toMatchObject({ baseReleaseId: release.id, revision: 0, nextSeq: 1 });
    const audits = await db.auditLog.findMany({ where: { entityId: { in: [record.releaseId, record.draftId] } }, select: { action: true, entity: true } });
    expect(audits).toEqual(expect.arrayContaining([{ action: "CREATE", entity: "PlanRelease" }, { action: "CREATE", entity: "PlanDraft" }]));

    // Run again: nothing to do, and a second write refuses.
    expect(mod.planBaseline(await mod.loadBaselineState(db as unknown as Tx, code), at).kind).toBe("done");
    await expect(tx((t) => mod.writeBaseline(t, code, dry.hash.slice(0, 12), at, "Test"))).rejects.toThrow(/Nothing to do/);

    // Revert refuses once the draft has a change, then removes both rows when it hasn't.
    const change = await db.planChange.create({ data: { draftId: record.draftId, seq: 1, entity: "INITIATIVE", targetKey: `${code}-SI-1`, field: "name", after: "X", source: "MANUAL" } });
    await expect(tx((t) => mod.revertBaseline(t, record))).rejects.toThrow(/has 1 change/);
    await db.planChange.delete({ where: { id: change.id } });
    await tx((t) => mod.revertBaseline(t, record));
    expect(await db.planRelease.count({ where: { planVersionId: planId } })).toBe(0);
    expect(await db.planDraft.count({ where: { planVersionId: planId } })).toBe(0);
    expect(await db.auditLog.count({ where: { entityId: { in: [record.releaseId, record.draftId] }, action: "DELETE" } })).toBe(2);
  });
});
