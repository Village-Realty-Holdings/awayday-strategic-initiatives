import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: vi.fn(async () => [
    { id: "fin", priority: 1 },
    { id: "alex", priority: 2 },
  ]),
  setting: vi.fn(async () => null as null | { value: string }),
  upsert: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/prisma", () => {
  const tx = { setting: { upsert: m.upsert }, reviewSubmittedSource: { update: m.update } };
  return { prisma: { reviewSubmittedSource: { findMany: m.rows }, setting: { findUnique: m.setting }, $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
});
vi.mock("@/lib/audit", () => ({ audit: m.audit }));

import { moveResource, rankedSources, reorder, SI_APP_PRIORITY_KEY } from "./review-resource-priority";

const admin = { id: "u1", name: "Ada", role: "admin" };

describe("Resource priority", () => {
  beforeEach(() => vi.clearAllMocks());

  it("puts SI App first until it is moved, then at its rank", async () => {
    expect((await rankedSources()).map((r) => r.id)).toEqual(["si-app", "fin", "alex"]);
    m.setting.mockResolvedValueOnce({ value: "2" });
    expect((await rankedSources()).map((r) => r.id)).toEqual(["fin", "si-app", "alex"]);
  });

  it("moves one place, and not past either end", () => {
    const list = [{ id: "a", priority: 1 }, { id: "b", priority: 2 }, { id: "c", priority: 3 }];
    expect(reorder(list, "c", "up")).toEqual(["a", "c", "b"]);
    expect(reorder(list, "a", "up")).toBeNull();
    expect(reorder(list, "c", "down")).toBeNull();
    expect(reorder(list, "zz", "down")).toBeNull();
  });

  it("renumbers everything 1..n (SI App in its setting), audited; admins only", async () => {
    expect(await moveResource({ ...admin, role: "editor" }, "fin", "up")).toMatchObject({ ok: false, status: 403 });
    expect(await moveResource(admin, "fin", "sideways")).toMatchObject({ ok: false, status: 400 });
    expect(await moveResource(admin, "fin", "up")).toEqual({ ok: true, order: ["fin", "si-app", "alex"] });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "fin" }, data: { priority: 1 } });
    expect(m.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: SI_APP_PRIORITY_KEY }, update: { value: "2" } }));
    expect(m.update).toHaveBeenCalledWith({ where: { id: "alex" }, data: { priority: 3 } });
    expect(m.audit).toHaveBeenCalledTimes(1);
  });
});
