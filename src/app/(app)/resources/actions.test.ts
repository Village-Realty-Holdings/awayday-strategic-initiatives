import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSession = vi.fn();
const decideFields = vi.fn();
const loadResources = vi.fn();
const moveResource = vi.fn();
const findByFileHash = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: (o: unknown) => requireSession(o) }));
vi.mock("@/lib/review-field-decisions", () => ({ decideFields: (...a: unknown[]) => decideFields(...a) }));
vi.mock("@/lib/review-resources", () => ({ loadResources: (p: string) => loadResources(p), loadSourceDetail: vi.fn() }));
vi.mock("@/lib/review-resource-priority", () => ({ moveResource: (...a: unknown[]) => moveResource(...a) }));
vi.mock("@/lib/review-submitted-sources", () => ({ findByFileHash: (h: string) => findByFileHash(h), CHAT_KIND: "chat", SOURCE_LIMITS: { titleChars: 200 } }));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewSubmittedSource: { findUnique: vi.fn(async () => ({ title: "Finance pack" })) } } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { acceptPriorityAction, findFileAction, loadResourcesAction, moveResourceAction, switchToSourceAction } from "./actions";

const admin = { user: { id: "u1", name: "Ada", email: "ada@example.com", role: "admin" } };

beforeEach(() => {
  vi.clearAllMocks();
  requireSession.mockResolvedValue(admin);
});

describe("Resources actions", () => {
  it("require an admin session (the session guard is asked for the admin role)", async () => {
    requireSession.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(loadResourcesAction("2026-10")).rejects.toThrow("NEXT_REDIRECT");
    await expect(switchToSourceAction("2026-10", "v1", ["figure:x"])).rejects.toThrow("NEXT_REDIRECT");
    await expect(moveResourceAction("s1", "up")).rejects.toThrow("NEXT_REDIRECT");
    await expect(findFileAction("a".repeat(64))).rejects.toThrow("NEXT_REDIRECT");
    expect(requireSession).toHaveBeenCalledWith({ role: "admin" });
    expect(loadResources).not.toHaveBeenCalled();
    expect(moveResource).not.toHaveBeenCalled();
    expect(findByFileHash).not.toHaveBeenCalled();
    expect(decideFields).not.toHaveBeenCalled();
  });

  it("refuses an unknown month without loading anything", async () => {
    expect(await loadResourcesAction("../etc")).toEqual({ ok: false, error: "Unknown month." });
    expect(loadResources).not.toHaveBeenCalled();
  });

  it("switches the given fields to one version through the admin decision, and reports refusals", async () => {
    decideFields.mockResolvedValue({ ok: true, decided: 2, written: 2 });
    expect(await switchToSourceAction("2026-10", "v1", ["figure:a", "section:SUMMARY"])).toEqual({ ok: true, decided: 2 });
    expect(decideFields).toHaveBeenCalledWith(expect.objectContaining({ id: "u1", role: "admin" }), {
      period: "2026-10",
      picks: [
        { field: "figure:a", versionId: "v1" },
        { field: "section:SUMMARY", versionId: "v1" },
      ],
    });
    decideFields.mockResolvedValue({ ok: false, error: "2026-10 is published. Unpublish it before choosing values.", status: 409 });
    expect(await switchToSourceAction("2026-10", "v1", ["figure:a"])).toEqual({ ok: false, error: "2026-10 is published. Unpublish it before choosing values." });
    expect(await switchToSourceAction("2026-10", "v1", [42 as unknown as string])).toEqual({ ok: false, error: "Nothing to switch." });
  });

  it("finds an already-stored file by its SHA-256 before upload, and ignores anything that is not one", async () => {
    findByFileHash.mockResolvedValue({ sourceId: "s1", versionId: "v2", version: 2, period: "2026-10", markdownFrom: "converted" });
    expect(await findFileAction("a".repeat(64))).toEqual({ title: "Finance pack", version: 2, period: "2026-10", sourceId: "s1", versionId: "v2" });
    expect(await findFileAction("not-a-hash")).toBeNull();
    expect(findByFileHash).toHaveBeenCalledTimes(1);
  });

  it("accepts what priority proposes (all, or listed fields) through the admin decision", async () => {
    decideFields.mockResolvedValue({ ok: true, decided: 5, written: 5 });
    expect(await acceptPriorityAction("2026-10")).toEqual({ ok: true, decided: 5 });
    expect(decideFields).toHaveBeenLastCalledWith(expect.objectContaining({ role: "admin" }), { period: "2026-10", acceptPriority: true });
    await acceptPriorityAction("2026-10", ["figure:a"]);
    expect(decideFields).toHaveBeenLastCalledWith(expect.anything(), { period: "2026-10", acceptPriority: ["figure:a"] });
    expect(await acceptPriorityAction("2026-10", [1 as unknown as string])).toEqual({ ok: false, error: "Nothing to accept." });
  });
});
