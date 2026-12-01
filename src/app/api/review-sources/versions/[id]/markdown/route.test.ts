import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  requireApp: vi.fn(async () => ({ user: { id: "u1", role: "admin" } })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewSourceVersion: { findUnique: m.findUnique } } }));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/storage", () => ({ contentDisposition: (name: string) => `attachment; filename="${name}"` }));

import { GET } from "./route";

const call = (id: string) => GET(new Request("http://x"), { params: Promise.resolve({ id }) });
const row = { markdown: "# October", fileName: "october.html", version: 2 };

describe("GET /api/review-sources/versions/[id]/markdown", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a signed-in user of the app before reading anything", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    await expect(call("v1")).rejects.toThrow("UNAUTHORIZED");
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it("refuses a viewer before reading anything", async () => {
    m.requireApp.mockResolvedValueOnce({ user: { id: "v1", role: "viewer" } });
    expect((await call("v1")).status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it("sends an editor or an admin the Markdown as a sandboxed, uncached download", async () => {
    for (const role of ["editor", "admin"]) {
      m.requireApp.mockResolvedValueOnce({ user: { id: "u1", role } });
      m.findUnique.mockResolvedValueOnce(row);
      const res = await call("v1");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("# October");
      expect(res.headers.get("content-disposition")).toBe('attachment; filename="october v2.md"');
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("returns 404 when the version has no Markdown", async () => {
    m.findUnique.mockResolvedValueOnce({ ...row, markdown: null });
    expect((await call("v1")).status).toBe(404);
  });
});
