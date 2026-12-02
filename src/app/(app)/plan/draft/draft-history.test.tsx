import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ draftPlan: vi.fn(), undo: vi.fn(), flash: vi.fn(), revalidate: vi.fn(), redirect: vi.fn((to: string): never => { throw new Error(`redirect ${to}`); }), draft: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));
vi.mock("next/navigation", () => ({ redirect: m.redirect, useRouter: () => ({}) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/flash", () => ({ flash: m.flash }));
vi.mock("@/lib/plan-versions", () => ({ draftPlan: m.draftPlan, loadPlanVersions: vi.fn() }));
vi.mock("@/lib/plan-publish-db", () => ({}));
vi.mock("@/lib/plan-draft-db", () => ({ activeDraft: m.draft, planDraftEnabled: async () => true, undoDraftChanges: m.undo, undoExactly: vi.fn(), redoDraftChange: vi.fn(), stepBackExactly: vi.fn() }));
vi.mock("@/lib/ai-features", () => ({ getAiFeatures: async () => ({ available: true }) }));
vi.mock("@/lib/session", () => ({ requireApp: async () => ({ user: { id: "u1", name: "Ada", role: "editor" } }), requireSession: vi.fn(), canEdit: (r: string) => r === "admin" || r === "editor" }));

import { undoAction } from "./actions";
import { draftHistory } from "./draft-history";

const form = (over: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ draftId: "d1", list: "", change: "c1", ...over })) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  vi.clearAllMocks();
  m.draft.mockResolvedValue({ draftId: "d1" });
  m.undo.mockResolvedValue({ ok: true, ids: ["c1"] });
});

describe("Edit Mode's History and changes", () => {
  it("is there only while the plan draft is on, for those with Edit Mode", async () => {
    m.draftPlan.mockResolvedValue({ id: "p1", code: "FY27", title: "FY27" });
    expect(await draftHistory("admin")).not.toBeNull();
    expect(await draftHistory("editor")).not.toBeNull();
    for (const role of ["viewer", null, undefined]) expect(await draftHistory(role)).toBeNull();
    m.draftPlan.mockResolvedValue(null);
    expect(await draftHistory("admin")).toBeNull();
  });

  it("stays on the review after an undo or a refusal; the Changes tab goes back to its list as before", async () => {
    await undoAction(form({ stay: "1" }));
    expect(m.redirect).not.toHaveBeenCalled();
    expect(m.revalidate).toHaveBeenCalledWith("/", "layout");
    m.undo.mockResolvedValue({ ok: false, error: "Not yours." });
    await undoAction(form({ stay: "1" }));
    expect(m.flash).toHaveBeenLastCalledWith("Not yours.", "error");
    await expect(undoAction(form())).rejects.toThrow("redirect /plan/draft/changes?error=Not+yours.");
  });

  it("still asks on the Changes tab when later changes depend on it", async () => {
    m.undo.mockResolvedValue({ ok: false, error: "Later changes.", conflict: { cascade: ["c2"] } });
    await expect(undoAction(form({ stay: "1" }))).rejects.toThrow("redirect /plan/draft/changes?undo=c1");
  });
});
