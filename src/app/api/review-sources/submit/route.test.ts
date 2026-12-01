import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async () => ({ user: { id: "u1", name: "Ada", role: "admin" } })),
  submit: vi.fn(async () => ({ ok: true, sourceId: "s1", versionId: "v1", version: 1 })),
  audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-submitted-sources", () => ({ submitReviewSource: m.submit, SOURCE_LIMITS: { fileBytes: 25 << 20, markdownChars: 2 << 20 } }));

import { POST } from "./route";

function upload(headers: Record<string, string> = { origin: "http://localhost:3000" }) {
  const fd = new FormData();
  fd.set("period", "2026-10");
  fd.set("file", new File(["<h1>x</h1>"], "a.html"));
  fd.set("markdown", new File(["# x"], "a.md"));
  return new Request("http://localhost:3000/api/review-sources/submit", { method: "POST", body: fd, headers });
}

describe("POST /api/review-sources/submit", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a signed-in app user", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    await expect(POST(upload())).rejects.toThrow("UNAUTHORIZED");
  });

  it("refuses (and audits) another origin, and non-admins, before reading the body", async () => {
    expect((await POST(upload({ origin: "https://evil.example" }))).status).toBe(403);
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "ReviewSubmittedSource", "upload", expect.anything());
    m.requireApp.mockResolvedValueOnce({ user: { id: "u2", name: "Ed", role: "editor" } });
    expect((await POST(upload())).status).toBe(403);
    expect(m.submit).not.toHaveBeenCalled();
  });

  it("passes the file bytes and an uploaded .md file's text to the service as an APP submission", async () => {
    const res = await POST(upload());
    expect(res.status).toBe(200);
    const [actor, input, via] = m.submit.mock.calls[0] as unknown as [unknown, { file: { name: string; bytes: Uint8Array }; markdown: string; period: string }, string];
    expect(actor).toEqual({ id: "u1", name: "Ada", role: "admin" });
    expect(via).toBe("APP");
    expect(input).toMatchObject({ period: "2026-10", markdown: "# x", file: { name: "a.html" } });
    expect(new TextDecoder().decode(input.file.bytes)).toBe("<h1>x</h1>");
  });
});
