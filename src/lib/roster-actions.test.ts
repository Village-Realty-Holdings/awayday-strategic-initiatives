import { beforeEach, describe, expect, it, vi } from "vitest";

// Saving a person on the People page, with Prisma, the session and Next mocked:
// the login takes the same name (the Inbox goes by it), and a rename carries the
// person's SIs, milestones and action items with it.

const m = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  rosterFindUnique: vi.fn(),
  rosterFindFirst: vi.fn(),
  rosterUpdate: vi.fn(),
  rosterCreate: vi.fn(),
  userFindMany: vi.fn(),
  userUpdate: vi.fn(),
  initiativeFindMany: vi.fn(),
  initiativeUpdate: vi.fn(),
  initiativeUpdateMany: vi.fn(),
  milestoneUpdateMany: vi.fn(),
  actionUpdateMany: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/flash", () => ({ flash: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireAdmin: m.requireAdmin }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    rosterMember: { findUnique: m.rosterFindUnique, findFirst: m.rosterFindFirst, update: m.rosterUpdate, create: m.rosterCreate },
    user: { findMany: m.userFindMany, update: m.userUpdate },
    initiative: { findMany: m.initiativeFindMany, update: m.initiativeUpdate, updateMany: m.initiativeUpdateMany },
    initiativeMilestone: { updateMany: m.milestoneUpdateMany },
    initiativeActionItem: { updateMany: m.actionUpdateMany },
  },
}));

import { updateRosterMember, upsertPersonDetails } from "@/app/(app)/admin/people/roster/actions";

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const roster = (name: string) => ({ id: "r1", name, email: "pat_lee@example.com", position: "VP", department: "HR" });
const login = (name: string, email = "Pat_Lee@example.com", id = "u1") => ({ id, name, email });
const save = (name: string, rosterId = "r1") => upsertPersonDetails(form({ rosterId, name, email: "pat_lee@example.com", position: "VP", department: "HR" }));

beforeEach(() => {
  vi.resetAllMocks();
  m.requireAdmin.mockResolvedValue({ user: { id: "admin1" } });
  m.rosterFindUnique.mockResolvedValue(roster("Patrick Lee"));
  m.rosterFindFirst.mockResolvedValue(null);
  m.rosterUpdate.mockImplementation(async ({ data }) => ({ ...roster("Patrick Lee"), ...data }));
  m.rosterCreate.mockImplementation(async ({ data }) => ({ id: "r2", ...data }));
  m.userFindMany.mockResolvedValue([login("Patrick Lee")]);
  m.initiativeFindMany.mockResolvedValue([{ id: "si1", teamLead: "Patrick Lee / Sam Roe" }]);
});

describe("saving a person in People", () => {
  it("renames the login, SIs, milestones and action items together", async () => {
    await expect(save("Pat Lee")).rejects.toThrow("REDIRECT /admin/people");
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { id: "u1" }, data: { name: "Pat Lee" } });
    expect(m.audit).toHaveBeenCalledWith("admin1", "UPDATE", "User", "u1", { before: { name: "Patrick Lee" }, after: { name: "Pat Lee" } });
    expect(m.initiativeUpdate).toHaveBeenCalledWith({ where: { id: "si1" }, data: { teamLead: "Pat Lee / Sam Roe" } });
    for (const items of [m.milestoneUpdateMany, m.actionUpdateMany]) {
      expect(items).toHaveBeenCalledWith({ where: { owner: "Patrick Lee" }, data: { owner: "Pat Lee" } });
    }
  });

  it("renames them in working teams, in either stored form, and not in someone else's longer name", async () => {
    m.initiativeFindMany.mockImplementation(async ({ where }) =>
      where.supports ? [{ id: "si2", supports: '["Sam Roe","Patrick Lee"]' }, { id: "si3", supports: "patrick lee, Sam Roe" }, { id: "si4", supports: '["Patrick Leeson"]' }] : [],
    );
    await expect(save("Pat Lee")).rejects.toThrow("REDIRECT /admin/people");
    expect(m.initiativeUpdate.mock.calls.map(([c]) => c)).toEqual([
      { where: { id: "si2" }, data: { supports: '["Sam Roe","Pat Lee"]' } },
      { where: { id: "si3" }, data: { supports: '["Pat Lee","Sam Roe"]' } },
    ]);
  });

  it("corrects a login that already differs, without a rename", async () => {
    m.userFindMany.mockResolvedValue([login("P. Lee")]);
    await expect(save("Patrick Lee")).rejects.toThrow("REDIRECT");
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { id: "u1" }, data: { name: "Patrick Lee" } });
    expect(m.initiativeFindMany).not.toHaveBeenCalled();
    expect(m.milestoneUpdateMany).not.toHaveBeenCalled();
  });

  it("leaves the login alone when it matches, or when there is none", async () => {
    await expect(save("Patrick Lee")).rejects.toThrow("REDIRECT");
    m.userFindMany.mockResolvedValue([]);
    await expect(save("Pat Lee")).rejects.toThrow("REDIRECT");
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("never renames a different login whose email only resembles this one", async () => {
    m.userFindMany.mockResolvedValue([login("Someone Else", "patxlee@example.com", "u9")]);
    await expect(save("Pat Lee")).rejects.toThrow("REDIRECT");
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("does not blank or rename a login when the name is left empty", async () => {
    await expect(updateRosterMember(form({ id: "r1", name: "", email: "pat_lee@example.com" }))).rejects.toThrow("REDIRECT");
    await expect(save("")).rejects.toThrow("REDIRECT");
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("carries the SIs along when a login gets its first roster record", async () => {
    m.rosterFindUnique.mockResolvedValue(null);
    await expect(save("Pat Lee", "")).rejects.toThrow("REDIRECT");
    expect(m.rosterCreate).toHaveBeenCalled();
    expect(m.initiativeUpdate).toHaveBeenCalledWith({ where: { id: "si1" }, data: { teamLead: "Pat Lee / Sam Roe" } });
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { id: "u1" }, data: { name: "Pat Lee" } });
  });

  it("changes nothing for someone who is not an admin", async () => {
    m.requireAdmin.mockRejectedValue(new Error("REDIRECT /"));
    await expect(save("Pat Lee")).rejects.toThrow("REDIRECT /");
    expect(m.rosterUpdate).not.toHaveBeenCalled();
    expect(m.userUpdate).not.toHaveBeenCalled();
  });
});
