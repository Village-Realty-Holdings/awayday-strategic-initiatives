import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  getAttachment: vi.fn(),
  audit: vi.fn(),
  requireApp: vi.fn(async () => ({ user: { id: "u1", role: "admin" } })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewSourceFile: { findUnique: m.findUnique } } }));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/storage", () => ({ getAttachment: m.getAttachment, contentDisposition: (name: string) => `attachment; filename="${name}"` }));

import { GET } from "./route";

const call = (id: string) => GET(new Request("http://x"), { params: Promise.resolve({ id }) });

describe("GET /api/review-sources/[id]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a signed-in user of the app before reading anything", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    await expect(call("f1")).rejects.toThrow("UNAUTHORIZED");
    expect(m.findUnique).not.toHaveBeenCalled();
  });

  it("refuses a viewer before reading anything, and lets an editor or an admin download", async () => {
    m.requireApp.mockResolvedValueOnce({ user: { id: "v1", role: "viewer" } });
    expect((await call("f1")).status).toBe(403);
    expect(m.findUnique).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
    for (const role of ["editor", "admin"]) {
      m.requireApp.mockResolvedValueOnce({ user: { id: "u1", role } });
      m.findUnique.mockResolvedValueOnce({ id: "f1", storageKey: "review-sources/2026-10/a.pdf", filename: "a.pdf", contentType: "application/pdf" });
      m.getAttachment.mockResolvedValueOnce({ body: "data", size: 4 });
      expect((await call("f1")).status).toBe(200);
    }
  });

  it("returns 404 for unknown rows and missing objects, without auditing", async () => {
    m.findUnique.mockResolvedValueOnce(null);
    expect((await call("nope")).status).toBe(404);
    m.findUnique.mockResolvedValueOnce({ id: "f1", storageKey: "review-sources/2026-10/a.pdf", filename: "a.pdf", contentType: "application/pdf" });
    m.getAttachment.mockResolvedValueOnce(null);
    expect((await call("f1")).status).toBe(404);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("always sends the file as a download with nosniff and no caching, and audits it", async () => {
    m.findUnique.mockResolvedValueOnce({ id: "f1", storageKey: "review-sources/2026-10/a.pdf", filename: "a.pdf", contentType: null });
    m.getAttachment.mockResolvedValueOnce({ body: "data", size: 4 });
    const res = await call("f1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(m.audit).toHaveBeenCalledWith("u1", "DOWNLOAD", "ReviewSourceFile", "f1");
  });
});
