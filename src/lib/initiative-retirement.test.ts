import { beforeEach, describe, expect, it, vi } from "vitest";

// Retiring and restoring an SI from the app (lib/initiative-edits.ts): admins
// only, a real effective day, plain-text reason, audited, nothing else touched.

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
  audit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => ({ id: "fy27" })) }));
vi.mock("@/lib/prisma", () => ({ prisma: { initiative: { findUnique: m.findUnique, update: m.update } } }));

import { setInitiativeRetirement } from "@/lib/initiative-edits";

const admin = { id: "u-a", name: "Ada Admin", role: "admin" };
const editor = { id: "u-e", name: "Erin Editor", role: "editor" };
const lead = { id: "u-l", name: "Lee Lead", role: "user" };

beforeEach(() => {
  vi.clearAllMocks();
  m.findUnique.mockResolvedValue({ retiredAt: null, retiredReason: null });
});

describe("setInitiativeRetirement", () => {
  it("refuses everyone but admins without reading or writing", async () => {
    for (const actor of [editor, lead]) {
      expect(await setInitiativeRetirement(actor, "i1", { retiredOn: "2026-11-24" })).toEqual({ ok: false, error: "Only admins can retire or restore initiatives." });
    }
    expect(m.update).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("retires from the given day with a plain-text reason, writing only the two retirement fields", async () => {
    expect(await setInitiativeRetirement(admin, "i1", { retiredOn: "2026-11-24", reason: "  Merged into FY27-SI-016  " })).toEqual({ ok: true, id: "i1" });
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { retiredAt: new Date("2026-11-24T00:00:00.000Z"), retiredReason: "Merged into FY27-SI-016" },
      select: { retiredAt: true, retiredReason: true },
    });
    expect(m.audit).toHaveBeenCalledWith("u-a", "UPDATE", "Initiative", "i1", {
      before: { retiredAt: null, retiredReason: null },
      after: { retiredAt: new Date("2026-11-24T00:00:00.000Z"), retiredReason: "Merged into FY27-SI-016" },
    });
  });

  it("restores an SI and clears the reason", async () => {
    m.findUnique.mockResolvedValue({ retiredAt: new Date("2026-11-24T00:00:00.000Z"), retiredReason: "Merged" });
    expect(await setInitiativeRetirement(admin, "i1", { retiredOn: null, reason: "ignored" })).toEqual({ ok: true, id: "i1" });
    expect(m.update).toHaveBeenCalledWith(expect.objectContaining({ data: { retiredAt: null, retiredReason: null } }));
  });

  it("rejects a missing, malformed or impossible day", async () => {
    for (const retiredOn of ["", "24/11/2026", "2026-02-30"]) {
      expect((await setInitiativeRetirement(admin, "i1", { retiredOn })).ok).toBe(false);
    }
    expect(m.update).not.toHaveBeenCalled();
  });

  it("says when the SI no longer exists", async () => {
    m.findUnique.mockResolvedValue(null);
    expect(await setInitiativeRetirement(admin, "gone", { retiredOn: "2026-11-24" })).toEqual({ ok: false, error: "That initiative no longer exists." });
  });
});
