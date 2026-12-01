import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async () => ({ user: { id: "u1", name: "Ada", email: "a@x", role: "admin" } })),
  audit: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-source-extract", () => ({ readSourceValues: m.read }));

import { POST } from "./route";

const call = (origin = "http://localhost:3000") =>
  POST(new Request("http://localhost:3000/api/review-sources/versions/v1/values", { method: "POST", headers: { origin } }), { params: Promise.resolve({ id: "v1" }) });

describe("POST /api/review-sources/versions/[id]/values", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.read.mockResolvedValue({ ok: true, versionId: "v1", period: "2026-10", figures: 3, sections: 1, warnings: 0 });
  });

  it("refuses (and audits) another origin, and non-admins, before calling Claude", async () => {
    expect((await call("https://evil.example")).status).toBe(403);
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "ReviewSourceVersion", "values", expect.anything());
    m.requireApp.mockResolvedValueOnce({ user: { id: "u2", name: "Ed", email: "e@x", role: "editor" } });
    expect((await call()).status).toBe(403);
    expect(m.read).not.toHaveBeenCalled();
  });

  it("returns what Claude read and changes nothing on the review", async () => {
    expect(await (await call()).json()).toMatchObject({ ok: true, figures: 3, sections: 1 });
    expect(m.read).toHaveBeenCalledWith(expect.objectContaining({ id: "u1", role: "admin" }), "v1");
  });

  it("passes the extractor's refusal through with its status", async () => {
    m.read.mockResolvedValueOnce({ ok: false, error: "AI features are turned off.", status: 409 });
    const res = await call();
    expect(res.status).toBe(409);
  });
});
