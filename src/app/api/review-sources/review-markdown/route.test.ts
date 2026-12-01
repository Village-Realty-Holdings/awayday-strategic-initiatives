import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ requireApp: vi.fn(async () => ({ user: { id: "u1", role: "editor" } })), load: vi.fn(async () => ({ period: "2026-10", details: { preparedBy: null, dataAsOf: null, meetingDate: null }, sections: [], figures: [] })) }));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/review-doc", () => ({ loadReviewDoc: m.load }));

import { GET } from "./route";

describe("GET /api/review-sources/review-markdown", () => {
  it("is for editors and admins, as a nosniff .md download", async () => {
    const res = await GET(new Request("http://x/api/review-sources/review-markdown?period=2026-10"));
    expect(res.headers.get("content-type")).toMatch(/text\/markdown/);
    expect(res.headers.get("content-disposition")).toMatch(/attachment/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    m.requireApp.mockResolvedValueOnce({ user: { id: "u2", role: "member" } });
    expect((await GET(new Request("http://x/api/review-sources/review-markdown?period=2026-10"))).status).toBe(403);
    expect((await GET(new Request("http://x/api/review-sources/review-markdown?period=x"))).status).toBe(400);
  });
});
