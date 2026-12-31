import { beforeEach, describe, expect, it, vi } from "vitest";

// Saving the initiative form with Prisma, the session and Next mocked: fields
// no longer on the form must keep their saved values, and a new SI starts with
// neutral scoring and no status.

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  areaFindFirst: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/flash", () => ({ flash: vi.fn() }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => ({ id: "plan1" })) }));
vi.mock("@/lib/storage", () => ({ deleteAttachment: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireApp: vi.fn(async () => ({ user: { id: "u-ed", name: "Erin Editor", role: "editor" } })),
  requireAdmin: vi.fn(async () => ({ user: { id: "u-ad", name: "Ada Admin", role: "admin" } })),
  canEdit: () => true,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    // The plan draft is off: forms save live (plan-draft-edits.pg.test.ts covers it on).
    setting: { findUnique: vi.fn(async () => null) },
    initiative: { findUnique: m.findUnique, update: m.update, create: m.create },
    strategicArea: { findFirst: m.areaFindFirst },
    initiativeRisk: { findMany: vi.fn(async () => []) },
    initiativeActionItem: { findMany: vi.fn(async () => []) },
    initiativeMilestone: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(),
  },
}));

import { createInitiative, updateInitiative } from "@/app/(app)/initiatives/actions";

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("updateInitiative", () => {
  it("writes only the charter fields on the form", async () => {
    const updatedAt = new Date("2026-11-01T00:00:00Z");
    m.findUnique.mockResolvedValue({ id: "i1", updatedAt });
    m.update.mockResolvedValue({ id: "i1" });
    await expect(updateInitiative(form({ id: "i1", updatedAt: updatedAt.toISOString(), name: "Renamed", teamLead: "Kyle Sullivan" }))).rejects.toThrow("REDIRECT /initiatives/i1");
    const { data } = m.update.mock.calls[0][0];
    expect(data).toMatchObject({ name: "Renamed", teamLead: "Kyle Sullivan" });
    for (const removed of [
      "status", "cimDriver", "cimItemCode", "strategicAreaId", "startDate", "endDate", "supports", "workRequired",
      "valueType", "value", "lift", "quadrant", "pctComplete", "progressTarget", "progressActual",
    ]) {
      expect(data).not.toHaveProperty(removed);
    }
  });
});

describe("the working team on the form", () => {
  const updatedAt = new Date("2026-11-01T00:00:00Z");
  const post = (teamJson: string) => updateInitiative(form({ id: "i1", updatedAt: updatedAt.toISOString(), name: "SI", teamJson }));
  beforeEach(() => {
    m.findUnique.mockResolvedValue({ id: "i1", updatedAt });
    m.update.mockResolvedValue({ id: "i1" });
  });

  it("saves the names, and clears the team when the last one is removed", async () => {
    await expect(post('["Sam Roe","Pat Lee"," sam  roe "]')).rejects.toThrow("REDIRECT /initiatives/i1");
    expect(m.update.mock.calls[0][0].data.supports).toBe('["Sam Roe","Pat Lee"]');
    await expect(post("[]")).rejects.toThrow("REDIRECT /initiatives/i1");
    expect(m.update.mock.calls[1][0].data.supports).toBeNull();
  });

  it("refuses a team it can't read, before anything is saved", async () => {
    for (const bad of ["", "Sam Roe", '{"a":1}', "[1]", JSON.stringify(Array(51).fill("x")), JSON.stringify(["x".repeat(201)])]) {
      expect(await post(bad)).toEqual({ error: expect.stringMatching(/working team couldn't be read/) });
    }
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("the charter's tables on the form", () => {
  const updatedAt = new Date("2026-11-01T00:00:00Z");
  const stored = [
    { id: "riskrow0001", risk: "Kept", mitigation: null, owner: null, order: 0 },
    { id: "riskrow0002", risk: "Old risk", mitigation: "Watch it", owner: null, order: 1 },
  ];
  const setup = async () => {
    const { prisma } = await import("@/lib/prisma");
    m.findUnique.mockResolvedValue({ id: "i1", updatedAt });
    m.update.mockResolvedValue({ id: "i1" });
    vi.mocked(prisma.initiativeRisk.findMany).mockResolvedValueOnce(stored as never);
    const risks = { findMany: prisma.initiativeRisk.findMany, deleteMany: vi.fn(), update: vi.fn(), createMany: vi.fn() };
    Object.assign(prisma.initiativeRisk, risks);
    const auditLog = { create: vi.fn((x: unknown) => x) };
    Object.assign(prisma, { auditLog });
    return { prisma, risks, auditLog };
  };
  const post = (risksJson: string) => form({ id: "i1", updatedAt: updatedAt.toISOString(), name: "Renamed", risksJson });

  it("audits what each table gained and lost, in the same transaction as the rows, and leaves an unchanged row alone", async () => {
    const { prisma, risks, auditLog } = await setup();
    await expect(updateInitiative(post(JSON.stringify([{ id: "riskrow0001", risk: "Kept", mitigation: "", owner: "" }, { risk: "New", mitigation: "", owner: "" }])))).rejects.toThrow("REDIRECT /initiatives/i1");
    expect(risks.deleteMany).toHaveBeenCalledWith({ where: { initiativeId: "i1", id: { in: ["riskrow0002"] } } });
    expect(risks.update).not.toHaveBeenCalled();
    const row = { data: { userId: "u-ed", action: "UPDATE", entity: "Initiative", entityId: "i1", after: { charterTables: { risks: { created: 1, updated: [], removed: [{ id: "riskrow0002", text: "Old risk" }] } } } } };
    expect(auditLog.create).toHaveBeenCalledWith(row);
    expect(vi.mocked(prisma.$transaction).mock.calls[0][0]).toContainEqual(row);
  });

  it("refuses a table it can't read, or one longer than a charter holds, before anything is saved: the rows it left out would be deleted", async () => {
    const { prisma, risks } = await setup();
    const tooMany = JSON.stringify(Array.from({ length: 51 }, (_, i) => ({ risk: `Risk ${i}` })));
    for (const [json, message] of [["", /risks couldn't be read/], ["{not json", /risks couldn't be read/], ['{"risk":"x"}', /risks couldn't be read/], [tooMany, /At most 50 rows in risks/]] as const) {
      expect(await updateInitiative(post(json))).toEqual({ error: expect.stringMatching(message) });
    }
    expect(m.update).not.toHaveBeenCalled();
    expect(risks.deleteMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("createInitiative", () => {
  it("files a new SI under its driver and area, with neutral scoring and no status", async () => {
    m.findUnique.mockResolvedValue(null);
    m.areaFindFirst.mockResolvedValue({ id: "area1" });
    m.create.mockResolvedValue({ id: "new1" });
    await expect(createInitiative(form({ code: "grw-01", name: "New SI", cimDriver: "Grow new units", strategicAreaId: "area1", teamJson: '["Sam Roe"]' }))).rejects.toThrow("REDIRECT /initiatives/new1");
    const { data } = m.create.mock.calls[0][0];
    expect(data).toMatchObject({ code: "GRW-01", name: "New SI", cimDriver: "Grow new units", strategicAreaId: "area1", planVersionId: "plan1", value: 3, lift: 3, supports: '["Sam Roe"]' });
    expect(data).not.toHaveProperty("status");
  });
});
