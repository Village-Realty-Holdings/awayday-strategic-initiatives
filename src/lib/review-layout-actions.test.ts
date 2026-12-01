import { beforeEach, describe, expect, it, vi } from "vitest";

// The review-layout setting action: admins only, only listed layouts, stored as
// a Setting row with an audit entry, and the review pages revalidated.

const m = vi.hoisted(() => ({
  role: "admin" as string,
  findUnique: vi.fn(),
  upsert: vi.fn(),
  audit: vi.fn(),
  flash: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: m.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/flash", () => ({ flash: m.flash }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async (options?: { role?: string }) => {
    if (options?.role === "admin" && m.role !== "admin") throw new Error("FORBIDDEN");
    return { user: { id: "u-1", name: "Test User", role: m.role } };
  }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { setting: { findUnique: m.findUnique, upsert: m.upsert } } }));

import { adminSetPillarLayout } from "@/app/(app)/admin/reference/actions";

const form = (layout: string) => {
  const fd = new FormData();
  fd.set("layout", layout);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
  m.role = "admin";
  m.findUnique.mockResolvedValue({ key: "review.pillarLayout", value: '"scorecard"' });
});

describe("adminSetPillarLayout", () => {
  it("stores the layout, audits the change and revalidates the review pages", async () => {
    await expect(adminSetPillarLayout(form("report"))).rejects.toThrow("REDIRECT /admin/reference#layout");
    expect(m.upsert).toHaveBeenCalledWith({
      where: { key: "review.pillarLayout" },
      update: { value: '"report"' },
      create: { key: "review.pillarLayout", value: '"report"' },
    });
    expect(m.audit).toHaveBeenCalledWith("u-1", "UPDATE", "Setting", "review.pillarLayout", { before: "scorecard", after: "report" });
    expect(m.revalidatePath).toHaveBeenCalledWith("/");
    expect(m.revalidatePath).toHaveBeenCalledWith("/review", "layout");
  });

  it("refuses anyone who is not an admin, writing nothing", async () => {
    m.role = "editor";
    await expect(adminSetPillarLayout(form("report"))).rejects.toThrow("FORBIDDEN");
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("rejects a layout that is not listed, writing nothing", async () => {
    await expect(adminSetPillarLayout(form("<script>"))).rejects.toThrow("REDIRECT /admin/reference?error=layout#layout");
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
