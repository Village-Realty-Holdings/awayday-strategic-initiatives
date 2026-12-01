import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async () => ({ user: { id: "u1", name: "Ada", role: "admin" } })),
  attach: vi.fn(async () => ({ ok: true, kind: "r2", location: "review-sources/2026-10/x-a.pdf", filename: "a.pdf" })),
  audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-source-attach", () => ({ attachSourceFile: m.attach }));

import { POST } from "./route";

function upload(headers: Record<string, string> = { origin: "http://localhost:3000" }) {
  const fd = new FormData();
  fd.set("period", "2026-10");
  fd.set("key", "S1");
  fd.set("file", new File(["x"], "a.pdf"));
  return new Request("http://localhost:3000/api/review-sources", { method: "POST", body: fd, headers });
}

describe("POST /api/review-sources", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a signed-in app user before reading the body", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    await expect(POST(upload())).rejects.toThrow("UNAUTHORIZED");
    expect(m.attach).not.toHaveBeenCalled();
  });

  it("refuses (and audits) a request from another origin", async () => {
    const res = await POST(upload({ origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(m.attach).not.toHaveBeenCalled();
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "ReviewSource", "upload", expect.anything());
  });

  it("refuses a body over 25 MB from its declared length", async () => {
    const res = await POST(upload({ origin: "http://localhost:3000", "content-length": String(30 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(m.attach).not.toHaveBeenCalled();
  });

  it("passes the session's actor and the form fields to the attach service, which enforces admin-only", async () => {
    const res = await POST(upload());
    expect(res.status).toBe(200);
    expect(m.attach).toHaveBeenCalledWith({ id: "u1", name: "Ada", role: "admin" }, expect.objectContaining({ period: "2026-10", key: "S1" }));
    m.attach.mockResolvedValueOnce({ ok: false, error: "Only admins can attach source files.", status: 403 } as never);
    expect((await POST(upload())).status).toBe(403);
  });
});
