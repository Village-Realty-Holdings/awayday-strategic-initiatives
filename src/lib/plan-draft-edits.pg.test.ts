import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formTables, shownCharter, type FormField } from "./plan-draft-form";
import type { SnapshotSi } from "./charter-import-plan";

const code = `TFORM${Date.now().toString(36).toUpperCase()}`;

type Person = { id: string; name: string; role: string };
const m = vi.hoisted(() => ({
  flag: "off" as string | null,
  user: null as unknown as { id: string; name: string; role: string; email?: string },
  flash: vi.fn(),
}));

// The app's client is built for Workers (WASM); tests use the Node client the CLI scripts use.
// "The active plan" is this file's own plan, and the setting is this file's own, because the
// other real-Postgres files run in parallel on the same database.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("../../prisma/generated/node/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PLAN_DRAFT_TEST_DATABASE_URL }) });
  return {
    prisma: client.$extends({
      query: {
        planVersion: { findFirst: ({ args, query }) => query(args.where && "active" in args.where ? ({ ...args, where: { code } } as typeof args) : args) },
        setting: { findUnique: async ({ args, query }) => (args.where.key === "plan.draft" ? ((m.flag === null ? null : { key: "plan.draft", value: m.flag }) as never) : query(args)) },
      },
    }),
  };
});
vi.mock("@/lib/active-plan", async () => ({ getPlanAreas: async () => [], getActivePlan: async () => (await import("@/lib/prisma")).prisma.planVersion.findUnique({ where: { code }, select: { id: true, code: true, title: true } }) }));
vi.mock("@/lib/storage", () => ({ deleteAttachment: async () => {} }));
vi.mock("@/lib/flash", () => ({ flash: m.flash }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT FOUND");
  },
  usePathname: () => "/plan/draft/changes",
  useRouter: () => ({ refresh: () => {} }),
}));
// AI features on: a redo of an AI-inferred change asks (the real switch is a shared row that the AI fill tests flip).
vi.mock("@/lib/ai-features", () => ({ getAiFeatures: async () => ({ available: true, reason: null }) }));

// The session guards as src/lib/session.ts has them, for whoever is signed in.
vi.mock("@/lib/session", async () => {
  const { hasApp } = await import("@/lib/apps");
  const { canEdit } = await import("@/lib/roles");
  const refuse = (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  };
  const requireSession = async (o?: { role?: string }) => (o?.role && m.user.role !== o.role ? refuse("/") : { user: m.user });
  return {
    canEdit,
    requireSession,
    requireEditor: async () => (canEdit(m.user.role) ? { user: m.user } : refuse("/")),
    requireAdmin: async () => requireSession({ role: "admin" }),
    requireApp: async () => {
      const row = await (await import("@/lib/prisma")).prisma.user.findUnique({ where: { id: m.user.id } });
      return hasApp(row?.role ?? m.user.role, row?.appAccess, "initiatives") ? { user: m.user } : refuse("/no-access");
    },
  };
});

// The plan draft for everyone (P6) on a real, disposable Postgres with the
// migrations applied: the charter and pillar forms, MCP, undo / step back /
// redo, and reading the draft, for each kind of person, with the setting off
// and on. Skipped unless PLAN_DRAFT_TEST_DATABASE_URL is set (a local
// container): never point it at a shared or production database. Test fixtures
// only: neutral codes, not business data.
const url = process.env.PLAN_DRAFT_TEST_DATABASE_URL;

describe.skipIf(!url)("the plan draft for everyone on real Postgres", () => {
  let db: import("../../prisma/generated/node/client").PrismaClient;
  let drafts: typeof import("./plan-draft-db");
  let initiatives: typeof import("@/app/(app)/initiatives/actions");
  let review: typeof import("@/app/(app)/review-edit-actions");
  let actions: typeof import("@/app/(app)/plan/draft/actions");
  let planId = "";
  let areaId = "";
  let draftId = "";
  const si = (n: number) => `${code}-SI-00${n}`;
  const ids: Record<string, string> = {};
  const id = (k: string) => `${code}-${k}`;
  const people: Record<"admin" | "editor" | "lead" | "otherLead" | "user" | "noApp" | "named", Person> = {
    admin: { id: id("admin"), name: "Ada Admin", role: "admin" },
    editor: { id: id("editor"), name: "Eli Editor", role: "editor" },
    lead: { id: id("lead"), name: "Lee Lead", role: "user" },
    otherLead: { id: id("other"), name: "Oli Other", role: "user" },
    user: { id: id("user"), name: "Uma User", role: "user" },
    // SI-005's linked account, but without access to the app.
    noApp: { id: id("out"), name: "Lee Lead", role: "user" },
    // Took SI-004's lead's name (anyone can change their own); SI-004 has no linked account.
    named: { id: id("named"), name: "Nina Named", role: "user" },
  };

  const as = (p: Person) => (m.user = p);
  /** The error a refused save gave back to the form. */
  const refusal = async (work: Promise<unknown>) => ((await work) as { error: string }).error;
  /** The path an action redirected to, or the error it threw. */
  const went = async (work: Promise<unknown>) => {
    try {
      await work;
      return "returned";
    } catch (e) {
      const text = (e as Error).message;
      return text.startsWith("REDIRECT ") ? text.slice(9) : Promise.reject(e);
    }
  };
  const fd = (fields: Record<string, string | string[]>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) f.append(k, one);
    return f;
  };
  const live = (n: number) => db.initiative.findUniqueOrThrow({ where: { code: si(n) }, include: { riskLog: true } });
  const open = () => db.planChange.findMany({ where: { draftId, undoneAt: null, releaseId: null }, orderBy: { seq: "asc" } });
  const draftSi = async (n: number) => (await drafts.loadDraft(db as never, draftId))!.state.sis[si(n)];
  const audits = () => db.auditLog.count({ where: { entity: "PlanChange", userId: { startsWith: code } } });

  /** The charter form as the edit page would post it: from the draft's values, or live ones. */
  async function charterForm(n: number, over: Record<string, string> = {}, from: "draft" | "live" = "draft") {
    const row = await live(n);
    const base: Record<string, string> = { id: row.id, code: row.code, updatedAt: row.updatedAt.toISOString() };
    const put = (fields: Record<string, unknown>) => {
      for (const f of ["name", "secondaryLead", "teamLead", "valueWhenComplete", "quantMetric", "baseline", "quantTarget", "ebitdaValue", "investmentCost"]) base[f] = String(fields[f] ?? "");
    };
    if (from === "live") {
      put(row as unknown as Record<string, unknown>);
      base.risksJson = JSON.stringify(row.riskLog.map((r) => ({ id: r.id, risk: r.risk, mitigation: r.mitigation ?? "", owner: r.owner ?? "" })));
    } else {
      const s = (await draftSi(n)) as SnapshotSi;
      const shown = shownCharter(s);
      put(shown.fields as Record<FormField, string | null>);
      const tables = formTables(shown.tables);
      Object.assign(base, { risksJson: JSON.stringify(tables.risks), dependenciesJson: JSON.stringify(tables.dependencies), milestonesJson: JSON.stringify(tables.milestones), draftShown: JSON.stringify(shown) });
    }
    return fd({ ...base, ...over });
  }
  async function areaForm(over: Record<string, string> = {}, from: "draft" | "live" = "draft") {
    const a = (await drafts.loadDraft(db as never, draftId))!.state.areas.ALPHA;
    const shown = { name: a.name, goal: a.goal, owner: a.owner };
    return fd({ areaId, name: String(a.name), goal: String(a.goal), owner: String(a.owner), ...(from === "draft" ? { draftShown: JSON.stringify(shown) } : {}), ...over });
  }
  const mcp = async (p: Person, name: string, args: object = {}, scope: "read" | "write" = "write") => {
    const { handleMcpMessage } = await import("./mcp");
    const reply = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, new Headers({ "MCP-Protocol-Version": "2025-06-18" }), { ...p, scope, clientId: "c" } as never);
    return reply.body as { result?: { isError: boolean; content: { text: string }[]; structuredContent?: Record<string, never> }; error?: { code: number; message: string } };
  };

  beforeAll(async () => {
    db = (await import("@/lib/prisma")).prisma as unknown as typeof db;
    drafts = await import("./plan-draft-db");
    initiatives = await import("@/app/(app)/initiatives/actions");
    review = await import("@/app/(app)/review-edit-actions");
    actions = await import("@/app/(app)/plan/draft/actions");
    const baseline = await import("./plan-baseline");
    for (const p of Object.values(people)) await db.user.create({ data: { ...p, email: `${p.id}@example.test`, appAccess: p === people.noApp ? [] : ["initiatives"] } });
    const plan = await db.planVersion.create({ data: { code, title: "Test plan" } });
    planId = plan.id;
    areaId = (await db.strategicArea.create({ data: { planVersionId: plan.id, kind: "VALUE_DRIVER", code: "ALPHA", name: "Alpha Growth", goal: "Alpha goal", owner: "Owen Owner", order: 1 } })).id;
    for (const [n, name, ownerUserId, teamLead, managed] of [
      [1, "One thing", people.lead.id, "Lee Lead", true],
      [2, "Other thing", people.otherLead.id, "Oli Other", true],
      [3, "Made in the app", people.lead.id, "Lee Lead", false],
      [4, "Led by name", null, "Nina Named", true],
      [5, "Led from outside", people.noApp.id, "Lee Lead", true],
    ] as const) {
      const row = await db.initiative.create({
        data: {
          code: si(n), name, value: 3, lift: 3, quadrant: "QUICK_WIN", planVersionId: plan.id, strategicAreaId: areaId, cimDriver: "ALPHA", sourceManaged: managed, sourceKey: managed ? `alpha:si-${n}` : null,
          ownerUserId, teamLead, secondaryLead: "Sam Sponsor", valueWhenComplete: "An objective.", quantMetric: "A metric", quantTarget: "20", baseline: "10",
          riskLog: { create: [{ risk: "A risk", owner: "Lee Lead", order: 0 }] },
        },
      });
      ids[si(n)] = row.id;
    }
    const dry = baseline.planBaseline(await baseline.loadBaselineState(db as never, code), new Date());
    if (dry.kind !== "create") throw new Error("fixture");
    for (let attempt = 1; ; attempt++) {
      try {
        draftId = ((await db.$transaction((tx) => baseline.writeBaseline(tx as never, code, dry.hash.slice(0, 12), new Date(), "Test"), { isolationLevel: "Serializable", timeout: 60_000 })) as { draftId: string }).draftId;
        break;
      } catch (e) {
        // The other files' serializable publishes can fail it with a false write conflict.
        if (!drafts.isWriteConflict(e) || attempt >= 5) throw e;
      }
    }
  }, 60_000);

  beforeEach(async () => {
    m.flag = "on";
    m.flash.mockClear();
    as(people.admin);
    await db.planChange.deleteMany({ where: { draftId } });
  });

  afterAll(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { userId: { startsWith: code } } });
    await db.user.deleteMany({ where: { id: { startsWith: code } } });
    await db.$disconnect();
  });

  describe("switched off", () => {
    beforeEach(() => void (m.flag = "off"));

    it("saves the charter form live, with its own guards, exactly as before", async () => {
      as(people.editor);
      const before = await live(1);
      expect(await went(initiatives.updateInitiative(await charterForm(1, { baseline: "11", risksJson: JSON.stringify([{ id: before.riskLog[0].id, risk: "A risk, reworded", mitigation: "", owner: "Lee Lead" }]) }, "live")))).toBe(`/initiatives/${ids[si(1)]}`);
      const after = await live(1);
      expect([after.baseline, after.riskLog[0].risk]).toEqual(["11", "A risk, reworded"]);
      expect(await open()).toHaveLength(0);
      expect(m.flash).toHaveBeenCalledWith("Initiative saved");
      // An old form conflicts, and a lead is sent home, as today.
      expect(await went(initiatives.updateInitiative(await charterForm(1, { updatedAt: before.updatedAt.toISOString() }, "live")))).toBe(`/admin/initiatives/${ids[si(1)]}/edit?conflict=1`);
      as(people.lead);
      expect(await went(initiatives.updateInitiative(await charterForm(1, { baseline: "99" }, "live")))).toBe("/");
      expect((await live(1)).baseline).toBe("11");
      await db.initiative.update({ where: { code: si(1) }, data: { baseline: "10" } });
      await db.initiativeRisk.updateMany({ where: { initiativeId: ids[si(1)] }, data: { risk: "A risk" } });
    });

    it("saves the pillar form and MCP charter fields live", async () => {
      as(people.editor);
      expect(await review.editStrategicArea(await areaForm({ goal: "Live goal" }, "live"))).toEqual({ ok: true });
      expect((await db.strategicArea.findUniqueOrThrow({ where: { id: areaId } })).goal).toBe("Live goal");
      const reply = await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "12" });
      expect(reply.result!.content[0].text).toContain(`Saved ${si(1)}.`);
      expect((await live(1)).baseline).toBe("12");
      expect((await mcp(people.lead, "update_initiative", { initiative: si(1), baseline: "13" })).result?.isError ?? true).toBe(true);
      expect((await live(1)).baseline).toBe("12");
      expect(await open()).toHaveLength(0);
      await db.strategicArea.update({ where: { id: areaId }, data: { goal: "Alpha goal" } });
      await db.initiative.update({ where: { code: si(1) }, data: { baseline: "10" } });
    });

    it("never saves a form filled with draft values live", async () => {
      as(people.editor);
      expect(await refusal(initiatives.updateInitiative(await charterForm(1, { baseline: "77" })))).toContain("switched on or off");
      expect(await review.editStrategicArea(await areaForm({ goal: "Draft goal" }))).toMatchObject({ ok: false, error: expect.stringContaining("switched on or off") });
      expect((await live(1)).baseline).toBe("10");
      expect((await db.strategicArea.findUniqueOrThrow({ where: { id: areaId } })).goal).toBe("Alpha goal");
    });

    it("refuses an MCP save that names draft values", async () => {
      const before = await live(1);
      const reply = await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "78", expected: { baseline: "10" } });
      expect(reply.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("The plan draft is off") }] });
      expect(reply.result!.content[0].text).not.toContain("form");
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "78", expected: {} })).result!.isError).toBe(true);
      expect(await live(1)).toEqual(before);
    });

    it("hides the draft: pages, freshness, notices, actions and the MCP read", async () => {
      const page = (await import("@/app/(app)/plan/draft/changes/page")).default;
      await expect(page({ searchParams: Promise.resolve({}) })).rejects.toThrow("NOT FOUND");
      const root = (await import("@/app/(app)/plan/draft/page")).default;
      await expect(root({ searchParams: Promise.resolve({}) })).rejects.toThrow("NOT FOUND");
      const { GET } = await import("@/app/api/plan-draft/revision/route");
      expect((await GET(new Request("http://x/api/plan-draft/revision?seq=1"))).status).toBe(404);
      const edits = await import("./plan-draft-edits");
      expect(await edits.siDraftNotice(ids[si(1)], people.admin)).toBeNull();
      expect(await edits.reviewDraft()).toBeNull();
      // The Changes page is gone with the setting, so the refusal is shown on the home page.
      expect(await went(actions.undoAction(fd({ draftId, change: "x" })))).toBe("/");
      expect((await mcp(people.admin, "get_plan_draft")).error).toBeTruthy();
    });
  });

  describe("the charter form", () => {
    it("writes what the person changed into the draft, audited, and nothing live", async () => {
      as(people.editor);
      const before = await live(1);
      const had = await audits();
      const went1 = await went(initiatives.updateInitiative(await charterForm(1, { baseline: "15", risksJson: JSON.stringify([{ risk: "A new risk", mitigation: "", owner: "" }]) })));
      expect(went1).toBe(`/initiatives/${ids[si(1)]}?draft=saved`);
      expect(await live(1)).toEqual(before);
      const changes = await open();
      expect(changes.map((c) => [c.field, c.source, c.createdBy])).toEqual([["baseline", "MANUAL", "Eli Editor"], ["risks", "MANUAL", "Eli Editor"]]);
      expect(new Set(changes.map((c) => c.batchId)).size).toBe(1);
      expect((await draftSi(1)).fields.baseline).toBe("15");
      expect(await audits()).toBe(had + 1);
      const notice = await (await import("./plan-draft-edits")).siDraftNotice(ids[si(1)], people.editor);
      expect(notice).toEqual({ planCode: code, code: si(1), count: 2, sees: true, edits: true });
      // Saving the same form again changes nothing.
      expect(await went(initiatives.updateInitiative(await charterForm(1)))).toBe(`/initiatives/${ids[si(1)]}`);
      expect(await open()).toHaveLength(2);
    });

    it("opens the edit page to editors, and to the SI's own lead only while the draft holds it", async () => {
      const page = (await import("@/app/(app)/admin/initiatives/[id]/edit/page")).default;
      const opens = async (who: Person, n: number) => {
        as(who);
        return went(page({ params: Promise.resolve({ id: ids[si(n)] }), searchParams: Promise.resolve({}) }));
      };
      for (const [who, to] of [["admin", "returned"], ["editor", "returned"], ["lead", "returned"], ["otherLead", "/"], ["user", "/"], ["noApp", "/no-access"], ["named", "/"]] as const) expect([who, await opens(people[who], 1)]).toEqual([who, to]);
      // A session that says editor or admin opens no draft values without the person's own row saying so too.
      for (const role of ["editor", "admin"]) expect([role, await opens({ ...people.noApp, role }, 1)]).toEqual([role, "/no-access"]);
      await db.user.update({ where: { id: people.editor.id }, data: { appAccess: [] } });
      expect(await opens(people.editor, 1)).toBe("/no-access");
      const { siDraftNotice } = await import("./plan-draft-edits");
      expect(await siDraftNotice(ids[si(1)], people.editor)).toMatchObject({ count: 0, sees: false, edits: false });
      expect(await siDraftNotice(ids[si(1)], { ...people.named, role: "editor" })).toMatchObject({ sees: true, edits: false });
      await db.user.update({ where: { id: people.editor.id }, data: { appAccess: ["initiatives"] } });
      // A name opens nothing, and neither does being the linked account without app access.
      expect([await opens(people.named, 4), await opens(people.noApp, 5)]).toEqual(["/", "/no-access"]);
      expect(await opens(people.lead, 3)).toBe("/");
      m.flag = "off";
      expect(await opens(people.lead, 1)).toBe("/");
      expect(await opens(people.editor, 1)).toBe("returned");
    });

    it("is open to admins, editors and the SI's own lead only", async () => {
      for (const [who, may] of [["admin", true], ["editor", true], ["lead", true], ["otherLead", false], ["user", false], ["noApp", false]] as const) {
        await db.planChange.deleteMany({ where: { draftId } });
        const form = await charterForm(1, { baseline: "16" });
        as(people[who]);
        const to = await went(initiatives.updateInitiative(form));
        expect([who, to.endsWith("draft=saved"), (await open()).length]).toEqual([who, may, may ? 1 : 0]);
        expect((await live(1)).baseline).toBe("10");
      }
    });

    it("gives an SI's lead rights by the linked account only: no name, and no renamed person, gets any", async () => {
      const { mayEditCharter, siTarget } = await import("./plan-draft-edits");
      const { loadDraftAccess, writesAnything } = await import("./plan-draft-access");
      const button = async (p: Person, n: number) => mayEditCharter(p, (await siTarget(ids[si(n)])) as never);
      const tries = async (p: Person, n: number) => {
        const form = await charterForm(n, { baseline: "60" });
        as(p);
        return went(initiatives.updateInitiative(form));
      };
      // Named after the lead, or renamed to it in their own row and session.
      await db.user.update({ where: { id: people.user.id }, data: { name: "Lee Lead" } });
      // Without app access the action stops at its own guard; the others reach the draft, which refuses them.
      for (const [p, n, to] of [[people.named, 4, "returned"], [{ ...people.user, name: "Lee Lead" }, 1, "returned"], [people.noApp, 5, "/no-access"]] as const) {
        expect([p.name, n, await button(p, n), await tries(p, n)]).toEqual([p.name, n, false, to]);
        expect(writesAnything(await loadDraftAccess(db as never, p, planId))).toBe(false);
      }
      expect(await open()).toHaveLength(0);
      // The linked account, whatever its name is now; only while it is linked.
      const renamed = { ...people.lead, name: "New Name" };
      expect([await button(renamed, 1), await tries(renamed, 1)]).toEqual([true, `/initiatives/${ids[si(1)]}?draft=saved`]);
      await db.initiative.update({ where: { code: si(1) }, data: { ownerUserId: people.otherLead.id } });
      expect([await button(people.lead, 1), await button(people.otherLead, 1)]).toEqual([false, true]);
      await db.initiative.update({ where: { code: si(1) }, data: { ownerUserId: people.lead.id } });
      await db.user.update({ where: { id: people.user.id }, data: { name: people.user.name } });
    });

    it("says when live tables differ from the draft's", async () => {
      const { tablesUnlikeLive, siTarget } = await import("./plan-draft-edits");
      const differ = async () => tablesUnlikeLive(ids[si(1)], ((await siTarget(ids[si(1)])) as { si: SnapshotSi }).si);
      const page = (await import("@/app/(app)/admin/initiatives/[id]/edit/page")).default;
      const text = async () => {
        as(people.editor);
        return JSON.stringify(await page({ params: Promise.resolve({ id: ids[si(1)] }), searchParams: Promise.resolve({}) }), (k, v) => (k === "_owner" || k === "_store" ? undefined : v));
      };
      expect(await differ()).toEqual([]);
      expect(await text()).not.toContain("stays live until");
      const m1 = await db.initiativeMilestone.create({ data: { initiativeId: ids[si(1)], title: "Added live", order: 0 } });
      expect(await differ()).toEqual(["milestones"]);
      expect(await text()).toContain("stays live until");
      await db.initiativeMilestone.delete({ where: { id: m1.id } });
    });

    it("refuses a field someone else changed since, and keeps edits to other fields", async () => {
      const mine = await charterForm(1, { baseline: "17" });
      const theirs = await charterForm(1, { baseline: "18" });
      const other = await charterForm(1, { quantTarget: "30" });
      as(people.editor);
      await went(initiatives.updateInitiative(theirs));
      as(people.lead);
      // Back to the form, which keeps the edits, naming the field and what it is now.
      expect(await refusal(initiatives.updateInitiative(mine))).toMatch(/Eli Editor changed Baseline .*now: 18\. /);
      expect(await went(initiatives.updateInitiative(other))).toContain("draft=saved");
      expect((await draftSi(1)).fields).toMatchObject({ baseline: "18", quantTarget: "30" });
    });

    it("refuses values the charter rules refuse, a form with live values, and a retired SI", async () => {
      as(people.editor);
      expect(await refusal(initiatives.updateInitiative(await charterForm(1, { teamLead: "" })))).toBeTruthy();
      expect(await refusal(initiatives.updateInitiative(await charterForm(1, { baseline: "19" }, "live")))).toContain("switched on or off");
      expect(await open()).toHaveLength(0);
      const none = { retiredAt: null, retiredReason: null };
      const r = await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "retire", before: none, after: { retiredAt: "2026-11-24", retiredReason: "Done." }, expectedBefore: none }], { source: "MANUAL" });
      expect(r.ok).toBe(true);
      expect(await refusal(initiatives.updateInitiative(await charterForm(1, { baseline: "19" })))).toContain("is retired in the draft");
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "19" })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("is retired in the draft") }] });
      expect((await open()).map((c) => c.field)).toEqual(["retire"]);
    });

    it("keeps saving live an SI the draft doesn't hold, for editors only", async () => {
      as(people.lead);
      expect(await went(initiatives.updateInitiative(await charterForm(3, { baseline: "20" }, "live")))).toBe("/");
      as(people.editor);
      expect(await went(initiatives.updateInitiative(await charterForm(3, { baseline: "20" }, "live")))).toBe(`/initiatives/${ids[si(3)]}`);
      expect((await live(3)).baseline).toBe("20");
      expect(await open()).toHaveLength(0);
    });
  });

  describe("the pillar form", () => {
    it("writes into the draft for editors and admins, and nothing live", async () => {
      const before = await db.strategicArea.findUniqueOrThrow({ where: { id: areaId } });
      as(people.editor);
      expect(await review.editStrategicArea(await areaForm({ goal: "Draft goal" }))).toEqual({ ok: true, message: `Saved to the ${code} draft. Live after an admin publishes.` });
      expect((await open()).map((c) => [c.entity, c.field, c.after])).toEqual([["AREA", "goal", "Draft goal"]]);
      expect(await db.strategicArea.findUniqueOrThrow({ where: { id: areaId } })).toEqual(before);
      // A form opened before the draft was switched on has live values.
      expect(await review.editStrategicArea(await areaForm({ goal: "Old form" }, "live"))).toMatchObject({ ok: false });
      expect(await (await import("./plan-draft-edits")).reviewDraft()).toMatchObject({ planId, planCode: code, openChanges: 1, areas: { ALPHA: { goal: "Draft goal" } } });
      for (const who of ["lead", "otherLead", "user", "noApp"] as const) {
        as(people[who]);
        expect(await went(review.editStrategicArea(await areaForm({ goal: "Nope" })))).toBe(who === "noApp" ? "/no-access" : "/");
      }
      expect(await open()).toHaveLength(1);
    });

    it("stops an editor without app access at the action's own guard, and the draft refuses them too", async () => {
      const out = { ...people.noApp, role: "editor" };
      const form = await areaForm({ goal: "Nope" });
      as(out);
      expect(await went(review.editStrategicArea(form))).toBe("/no-access");
      // Past the guard (a session that still held the app when it was checked), the draft reads the person's own row under its lock.
      const { areaTarget, saveAreaForm } = await import("./plan-draft-edits");
      const target = await areaTarget(areaId);
      if (target.kind !== "draft") throw new Error("fixture");
      expect(await saveAreaForm(out, target, { shown: form.get("draftShown"), fields: { name: "Alpha", goal: "Nope", owner: "Owen Owner" } })).toMatchObject({ ok: false, status: 403 });
      expect(await open()).toHaveLength(0);
    });
  });

  describe("MCP update_initiative", () => {
    it("writes charter fields into the draft with its own authorization, and nothing live", async () => {
      const before = await live(1);
      const reply = await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "21", quantTarget: "20" });
      expect(reply.result!.content[0].text).toContain(`Saved to the ${code} draft. Live after an admin publishes.`);
      expect((await open()).map((c) => [c.field, c.after, c.source, c.note])).toEqual([["baseline", "21", "MANUAL", "Through Claude (MCP update_initiative)."]]);
      expect(await live(1)).toEqual(before);
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "21" })).result!.content[0].text).toContain("Nothing to change");
      // Editors only, as today: a lead's right to the draft is the form's, not the tool's.
      for (const who of ["lead", "otherLead", "user", "noApp"] as const) expect((await mcp(people[who], "update_initiative", { initiative: si(1), baseline: "22" })).result?.isError ?? true).toBe(true);
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "22" }, "read")).result?.isError ?? true).toBe(true);
      const { updateInitiativeCharter } = await import("./initiative-edits");
      expect(await updateInitiativeCharter(people.lead, ids[si(1)], { quantMetric: "Other" })).toMatchObject({ ok: false });
      expect(await open()).toHaveLength(1);
    });

    it("refuses a save that carries live values, and one that names draft values for an SI the draft doesn't hold", async () => {
      const { updateInitiativeCharter } = await import("./initiative-edits");
      expect(await updateInitiativeCharter(people.editor, ids[si(1)], { baseline: "25" }, (await live(1)).updatedAt.toISOString())).toMatchObject({ ok: false, reason: "conflict", error: expect.stringMatching(/edited in the plan draft now.*get_plan_draft/) });
      expect(await open()).toHaveLength(0);
      const before = await live(3);
      expect((await mcp(people.editor, "update_initiative", { initiative: si(3), baseline: "25", expected: { baseline: before.baseline } })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining(`${si(3)} isn't in the ${code} draft`) }] });
      expect(await live(3)).toEqual(before);
    });

    it("won't replace another person's draft change unseen", async () => {
      await mcp(people.admin, "update_initiative", { initiative: si(1), baseline: "23" });
      const refused = await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "24" });
      expect(refused.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Ada Admin") }] });
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "24", expected: { baseline: "wrong" } })).result!.isError).toBe(true);
      expect((await mcp(people.editor, "update_initiative", { initiative: si(1), baseline: "24", expected: { baseline: "23" } })).result!.isError).toBe(false);
      expect((await draftSi(1)).fields.baseline).toBe("24");
    });

    it("leaves progress live", async () => {
      expect((await mcp(people.editor, "update_initiative_progress", { initiative: si(1), actual: 5, target: 10 })).result!.isError).toBe(false);
      expect(await open()).toHaveLength(0);
    });
  });

  describe("undo, step back and redo", () => {
    const edit = async (p: Person, field: string, after: string, n = 1) => {
      const before = (await draftSi(n)).fields[field as "baseline"];
      const r = await drafts.addDraftChanges(p, draftId, [{ entity: "INITIATIVE", key: si(n), field, before, after, expectedBefore: before }], { source: "MANUAL" });
      if (!r.ok) throw new Error(r.error);
      return (await open()).at(-1)!;
    };
    const list = "/plan/draft/changes";

    it("undoes and redoes a change from its row", async () => {
      const c = await edit(people.admin, "baseline", "31");
      as(people.lead);
      expect(await went(actions.undoAction(fd({ draftId, change: c.id, list: "si=x&evil=1" })))).toBe(`${list}?si=x`);
      expect(await open()).toHaveLength(0);
      expect((await db.planChange.findUniqueOrThrow({ where: { id: c.id } })).undoneBy).toBe("Lee Lead");
      expect(await went(actions.redoAction(fd({ draftId, change: c.id })))).toBe(list);
      expect((await open()).map((x) => [x.field, x.after, x.createdBy])).toEqual([["baseline", "31", "Lee Lead"]]);
      expect((await live(1)).baseline).toBe("10");
    });

    it("asks before undoing later changes too, and undoes exactly what it listed", async () => {
      const a = await edit(people.editor, "baseline", "32");
      const b = await edit(people.editor, "baseline", "33");
      as(people.editor);
      expect(await went(actions.undoAction(fd({ draftId, change: a.id })))).toBe(`${list}?undo=${a.id}`);
      expect(await open()).toHaveLength(2);
      const c = await edit(people.editor, "baseline", "34");
      // The list moved on since the confirmation: refused, nothing undone.
      expect(await went(actions.undoAction(fd({ draftId, change: a.id, id: [a.id, b.id] })))).toContain(list);
      expect(await open()).toHaveLength(3);
      expect(await went(actions.undoAction(fd({ draftId, id: [a.id, b.id, c.id] })))).toBe(list);
      expect(await open()).toHaveLength(0);
    });

    it("steps back to a point, exactly as confirmed", async () => {
      const a = await edit(people.editor, "baseline", "35");
      const b = await edit(people.editor, "quantTarget", "36");
      as(people.editor);
      const c = await edit(people.editor, "quantMetric", "Other metric");
      expect(await went(actions.stepBackAction(fd({ draftId, seq: String(a.seq), id: [b.id] })))).toContain("error=");
      expect(await open()).toHaveLength(3);
      expect(await went(actions.stepBackAction(fd({ draftId, seq: String(a.seq), id: [b.id, c.id] })))).toBe(list);
      expect((await open()).map((x) => x.id)).toEqual([a.id]);
    });

    it("is each person's own: the matrix for undo, step back and redo", async () => {
      for (const [who, may] of [["admin", true], ["editor", true], ["lead", true], ["otherLead", false], ["user", false]] as const) {
        await db.planChange.deleteMany({ where: { draftId } });
        const a = await edit(people.admin, "baseline", "40");
        const b = await edit(people.admin, "quantTarget", "41");
        as(people[who]);
        const undo = await went(actions.undoAction(fd({ draftId, change: b.id })));
        expect([who, "undo", !undo.includes("error=")]).toEqual([who, "undo", may]);
        expect((await open()).length).toBe(may ? 1 : 2);
        if (!may) await drafts.undoDraftChanges(people.admin, draftId, [b.id]);
        const redo = await went(actions.redoAction(fd({ draftId, change: b.id })));
        expect([who, "redo", !redo.includes("error=")]).toEqual([who, "redo", may]);
        const last = (await open()).at(-1)!;
        const back = await went(actions.stepBackAction(fd({ draftId, seq: String(a.seq - 1), id: last.id === a.id ? [a.id] : [a.id, last.id] })));
        expect([who, "back", !back.includes("error=")]).toEqual([who, "back", may]);
        expect((await open()).length).toBe(may ? 0 : 1);
      }
      as(people.noApp);
      expect(await went(actions.undoAction(fd({ draftId, change: "x" })))).toBe("/no-access");
      expect(await went(actions.redoAction(fd({ draftId, change: "x" })))).toBe("/no-access");
      expect(await went(actions.stepBackAction(fd({ draftId, seq: "0" })))).toBe("/no-access");
    });

    it("won't let a lead step back over someone else's SI, or anyone use another draft", async () => {
      const a = await edit(people.admin, "baseline", "42");
      const b = await edit(people.admin, "baseline", "43", 2);
      as(people.lead);
      expect(await went(actions.stepBackAction(fd({ draftId, seq: "0", id: [a.id, b.id] })))).toContain("error=");
      // Another plan's draft, which the admin could otherwise change: the page's draft must be the active plan's.
      const base = await db.planRelease.findFirstOrThrow({ where: { planVersionId: planId } });
      const plan = await db.planVersion.create({ data: { code: `${code}-B`, title: "Other plan" } });
      const release = await db.planRelease.create({ data: { planVersionId: plan.id, number: 1, kind: "BASELINE", snapshot: base.snapshot as object, snapshotHash: base.snapshotHash } });
      const other = await db.planDraft.create({ data: { planVersionId: plan.id, baseReleaseId: release.id } });
      expect(await drafts.addDraftChanges(people.admin, other.id, [{ entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "46", expectedBefore: "10" }], { source: "MANUAL" })).toMatchObject({ ok: true });
      const c = await db.planChange.findFirstOrThrow({ where: { draftId: other.id } });
      as(people.admin);
      expect(await went(actions.undoAction(fd({ draftId: other.id, change: c.id })))).toContain("error=");
      expect((await db.planChange.findUniqueOrThrow({ where: { id: c.id } })).undoneAt).toBeNull();
      expect(await open()).toHaveLength(2);
    });

    it("leaves redoing a restore to admins", async () => {
      await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "45", expectedBefore: "10" }], { source: "RESTORE" });
      const [c] = await open();
      as(people.editor);
      expect(await went(actions.undoAction(fd({ draftId, change: c.id })))).toBe(list);
      expect(await went(actions.redoAction(fd({ draftId, change: c.id })))).toContain("error=");
      expect(await open()).toHaveLength(0);
      as(people.admin);
      expect(await went(actions.redoAction(fd({ draftId, change: c.id })))).toBe(list);
      expect(await open()).toHaveLength(1);
    });

    it("won't redo an edit to an SI retired in the draft since, so the draft stays publishable", async () => {
      const { previewPublish } = await import("./plan-publish-db");
      const { loadChangeList, readFilters } = await import("./plan-draft-list");
      const { loadDraftAccess } = await import("./plan-draft-access");
      const c = await edit(people.lead, "baseline", "47");
      await drafts.undoDraftChanges(people.lead, draftId, [c.id]);
      const none = { retiredAt: null, retiredReason: null };
      const redoes = async (p: Person) => (await loadChangeList(db as never, draftId, code, await loadDraftAccess(db as never, p, planId), readFilters({ state: "undone" })))!.rows.map((r) => r.actions.redo);
      expect(await redoes(people.lead)).toEqual([true]);
      expect(await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "retire", before: none, after: { retiredAt: "2026-11-24", retiredReason: "Done." }, expectedBefore: none }], { source: "MANUAL" })).toMatchObject({ ok: true });
      for (const p of [people.lead, people.editor, people.admin]) {
        expect(await redoes(p)).toEqual([false]);
        expect(await drafts.redoDraftChange(p, draftId, c.id)).toMatchObject({ ok: false, error: expect.stringContaining("is retired in the draft") });
      }
      expect((await open()).map((x) => x.field)).toEqual(["retire"]);
      const p = await previewPublish(people.admin, draftId);
      expect(p.ok ? p.preview.errors.filter((e) => e.includes(si(1))) : p.error).toEqual([]);
    });

    it("won't undo to an edit on an SI retired in the draft, unless it is as last published", async () => {
      const none = { retiredAt: null, retiredReason: null };
      const retire = async () => {
        const r = await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "retire", before: none, after: { retiredAt: "2026-11-24", retiredReason: "Done." }, expectedBefore: none }], { source: "MANUAL" });
        expect(r).toMatchObject({ ok: true });
        return (await open()).at(-1)!;
      };
      const { loadChangeList, readFilters } = await import("./plan-draft-list");
      const { loadDraftAccess } = await import("./plan-draft-access");
      const offered = async (id: string) => (await loadChangeList(db as never, draftId, code, await loadDraftAccess(db as never, people.admin, planId), readFilters({})))!.rows.find((r) => r.row.id === id)!.actions.undo;
      // 10 → 49 → 10, then retired: undoing the second edit would leave 49.
      await edit(people.admin, "baseline", "49");
      const back = await edit(people.admin, "baseline", "10");
      const gone = await retire();
      expect(await offered(back.id)).toBeNull();
      expect(await drafts.undoDraftChanges(people.admin, draftId, [back.id])).toMatchObject({ ok: false, error: expect.stringContaining(`${si(1)} is retired in the draft`) });
      expect(await open()).toHaveLength(3);
      // Undoing the retirement first is fine, and then so is the edit.
      expect(await drafts.undoDraftChanges(people.admin, draftId, [gone.id])).toMatchObject({ ok: true });
      expect(await offered(back.id)).toBe("free");
      expect(await drafts.undoDraftChanges(people.admin, draftId, [back.id])).toMatchObject({ ok: true });
      // With an edit still on it (baseline 49) the SI can't be retired: the edit could never be published.
      const last = (await open())[0];
      const refused = await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "retire", before: none, after: { retiredAt: "2026-11-24", retiredReason: "Done." }, expectedBefore: none }], { source: "MANUAL" });
      expect(refused).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(`${si(1)} has unpublished changes in the draft (baseline)`) });
      expect(await drafts.redoDraftChange(people.admin, draftId, gone.id)).toMatchObject({ ok: false, error: expect.stringContaining("has unpublished changes in the draft") });
      // Once the edit is undone it can, and the draft publishes.
      expect(await drafts.undoDraftChanges(people.admin, draftId, [last.id])).toMatchObject({ ok: true });
      await retire();
      const { previewPublish } = await import("./plan-publish-db");
      const p = await previewPublish(people.admin, draftId);
      expect(p.ok ? p.preview.errors.filter((e) => e.includes(si(1))) : p.error).toEqual([]);
    });

    it("leaves redoing a deck's change to admins, so nobody else overturns a rejection", async () => {
      const deck = await db.deckExtraction.create({ data: { fileName: "261124 Test deck v3.pptx", contentHash: "h", size: 1, parser: "t", planCode: code, content: {}, mapping: {} } });
      for (const [n, key, aiInferred] of [[1, `${si(1)}:baseline`, false], [2, `ai:${si(1)}:baseline`, true]] as const) {
        await db.planChange.deleteMany({ where: { draftId } });
        await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "48", expectedBefore: "10" }], { source: "DECK", deck: { extractionId: deck.id, itemKey: key, slide: 4 }, aiInferred });
        const [c] = await open();
        const item = await db.deckExtractionItem.create({ data: { extractionId: deck.id, key, order: n, subject: si(1), target: si(1), field: "baseline", incoming: "48", status: "DIFF", decision: "REJECT", decidedBy: "Bob Admin", changeId: c.id, origin: aiInferred ? "AI" : "PARSER" } });
        await drafts.undoDraftChanges(people.admin, draftId, [c.id]);
        for (const p of [people.lead, people.editor]) {
          as(p);
          expect(await went(actions.redoAction(fd({ draftId, change: c.id })))).toContain("error=");
        }
        expect(await db.deckExtractionItem.findUniqueOrThrow({ where: { id: item.id } })).toEqual(item);
        as(people.admin);
        expect(await went(actions.redoAction(fd({ draftId, change: c.id })))).toBe(list);
        const [copy] = await open();
        expect(await db.deckExtractionItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ decision: "APPROVE", decidedBy: "Ada Admin", changeId: copy.id });
        expect(await db.auditLog.findFirstOrThrow({ where: { entity: "DeckExtraction", entityId: deck.id, userId: people.admin.id }, orderBy: { createdAt: "desc" } })).toMatchObject({ before: { items: [{ key, decision: "REJECT", decidedBy: "Bob Admin", changeId: c.id }] }, after: { decision: "APPROVE", changes: [copy.id] } });
      }
      await db.deckExtraction.delete({ where: { id: deck.id } });
    });

    it("lets an editor undo a batch only if each member is theirs to undo", async () => {
      const s = (await drafts.loadDraft(db as never, draftId))!.state;
      const r = await drafts.addDraftChanges(people.admin, draftId, [
        { entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "44", expectedBefore: "10" },
        { entity: "AREA", key: "ALPHA", field: "kpiTarget", before: s.areas.ALPHA.kpiTarget, after: "9", expectedBefore: s.areas.ALPHA.kpiTarget },
      ], { source: "MANUAL" });
      expect(r.ok).toBe(true);
      as(people.editor);
      const [first] = await open();
      expect(await went(actions.undoAction(fd({ draftId, change: first.id })))).toContain("error=");
      expect(await open()).toHaveLength(2);
      // Confirming only part of what the undo would take is refused, for an admin too.
      as(people.admin);
      expect(await went(actions.undoAction(fd({ draftId, id: [first.id] })))).toContain("error=");
      expect(await open()).toHaveLength(2);
    });
  });

  describe("reading the draft", () => {
    it("shows the list to everyone with app access, with only their own actions", async () => {
      const { loadChangeList, loadConfirm, readFilters } = await import("./plan-draft-list");
      const { loadDraftAccess } = await import("./plan-draft-access");
      await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "50", expectedBefore: "10" }], { source: "MANUAL" });
      await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(2), field: "baseline", before: "10", after: "51", expectedBefore: "10" }], { source: "MANUAL" });
      const load = async (p: Person, query: Record<string, string> = {}) => (await loadChangeList(db as never, draftId, code, await loadDraftAccess(db as never, p, planId), readFilters(query)))!;
      const can = async (p: Person) => (await load(p)).rows.map((r) => r.actions.undo);
      expect(await can(people.admin)).toEqual(["free", "free"]);
      expect(await can(people.lead)).toEqual([null, "free"]);
      expect(await can(people.user)).toEqual([null, null]);
      expect((await load(people.user, { si: si(2) })).rows.map((r) => r.row.after)).toEqual(["51"]);
      expect((await load(people.user, { q: "one thing" })).rows.map((r) => r.row.after)).toEqual(["50"]);
      expect((await load(people.user, { by: "Nobody" })).total).toBe(0);
      expect((await load(people.user, { pillar: "ALPHA", group: "charter", source: "MANUAL", state: "active" })).total).toBe(2);
      const list = await load(people.lead);
      expect(await loadConfirm(db as never, list.loaded, await loadDraftAccess(db as never, people.lead, planId), { back: 0 })).toMatchObject({ kind: "back", allowed: false });

      const page = (await import("@/app/(app)/plan/draft/changes/page")).default;
      const { renderToStaticMarkup } = await import("react-dom/server");
      const html = async (p: Person, query: Record<string, string> = {}) => {
        as(p);
        return renderToStaticMarkup(await page({ searchParams: Promise.resolve(query) }));
      };
      const forUser = await html(people.user);
      expect(forUser).toContain(`${si(1)}, One thing`);
      for (const button of [">Undo<", "Step back to here", "Review and publish"]) expect(forUser).not.toContain(button);
      expect(await html(people.lead)).toContain(">Undo<");
      expect(await html(people.admin)).toContain("Review and publish");
      expect(await html(people.admin, { back: "0" })).toContain("Confirm stepping back");
      expect(await html(people.lead, { back: "0" })).toContain("yours to undo");
      as(people.noApp);
      expect(await went(page({ searchParams: Promise.resolve({}) }))).toBe("/no-access");
    });

    it("tells an open list what was added since, and by whom", async () => {
      const { GET } = await import("@/app/api/plan-draft/revision/route");
      const get = async (seq: string) => GET(new Request(`http://x/api/plan-draft/revision?seq=${seq}`));
      await drafts.addDraftChanges(people.editor, draftId, [{ entity: "INITIATIVE", key: si(1), field: "baseline", before: "10", after: "52", expectedBefore: "10" }], { source: "MANUAL" });
      const { nextSeq } = await db.planDraft.findUniqueOrThrow({ where: { id: draftId } });
      as(people.user);
      const res = await get(String(nextSeq - 1));
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ added: 1, by: ["Eli Editor"] });
      expect(await (await get(String(nextSeq))).json()).toMatchObject({ added: 0, by: [] });
      // Not a seq: refused before the draft is read.
      const asked = vi.spyOn(await import("./plan-versions"), "draftPlan");
      for (const bad of ["x", "", "0", "-1", "1.5", "1e400"]) expect([bad, (await get(bad)).status]).toEqual([bad, 400]);
      expect(asked).not.toHaveBeenCalled();
      asked.mockRestore();
      as(people.noApp);
      expect(await went(get("1"))).toBe("/no-access");
    });

    it("answers get_plan_draft in bounded pages, read-only, to any token", async () => {
      for (let i = 0; i < 5; i++) {
        const before = (await draftSi(1)).fields.valueWhenComplete;
        await drafts.addDraftChanges(people.admin, draftId, [{ entity: "INITIATIVE", key: si(1), field: "valueWhenComplete", before, after: `${i}${"x".repeat(2000)}`, expectedBefore: before }], { source: "MANUAL", note: "n".repeat(900) });
      }
      const revision = (await db.planDraft.findUniqueOrThrow({ where: { id: draftId } })).revision;
      type Page = { changes: { number: number; after: string; note: string; state: string }[]; nextBefore: number | null; unpublishedChanges: number };
      const read = async (args: object, p = people.user) => (await mcp(p, "get_plan_draft", args, "read")).result!;
      const first = (await read({ limit: 2 })).structuredContent as unknown as Page;
      expect([first.changes.length, first.unpublishedChanges]).toEqual([2, 5]);
      expect(first.changes[0].after.length).toBeLessThanOrEqual(600);
      // Cut, and it says so: a reader must not send it back as the whole value.
      expect(first.changes[0].after).toMatch(/… \[cut: not the whole value\]$/);
      expect(first.changes[0].note.length).toBeLessThanOrEqual(600);
      const second = (await read({ limit: 3, before: first.nextBefore! })).structuredContent as unknown as Page;
      expect(second.changes.map((c) => c.number)).toEqual([...second.changes.map((c) => c.number)].sort((a, b) => b - a));
      expect([second.changes.length, second.nextBefore]).toEqual([3, null]);
      for (const bad of [{ limit: 51 }, { limit: 0 }, { before: 0 }]) expect((await read(bad)).isError).toBe(true);
      const one = (await read({ initiative: si(1).toLowerCase(), limit: 1 })).structuredContent as unknown as { initiative: { charter: { valueWhenComplete: string } } };
      expect(one.initiative.charter.valueWhenComplete.startsWith("4x")).toBe(true);
      expect((await read({ initiative: "NOPE" })).isError).toBe(true);
      expect(((await read({ pillar: "ALPHA", state: "undone" })).structuredContent as unknown as Page).changes).toEqual([]);
      expect((await db.planDraft.findUniqueOrThrow({ where: { id: draftId } })).revision).toBe(revision);
    });
  });
});
