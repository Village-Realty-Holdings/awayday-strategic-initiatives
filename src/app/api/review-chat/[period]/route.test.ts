import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async () => ({ user: { id: "u1", name: "Ada", email: "a@x", role: "admin" } })),
  audit: vi.fn(),
  ai: vi.fn(async () => ({ available: true, reason: null as string | null })),
  rate: vi.fn(async () => ({ allowed: true, retryAfterSec: 0 })),
  period: vi.fn(async () => ({ id: "2026-10" })),
  turn: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/ai-features", () => ({ getAiFeatures: m.ai }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: m.rate }));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewPeriod: { findUnique: m.period } } }));
vi.mock("@/lib/review-chat", () => ({ CHAT_LIMITS: { textChars: 8000 }, runChatTurn: m.turn }));

import { POST } from "./route";

const call = (origin = "http://localhost:3000", body: unknown = { text: "hi" }, period = "2026-10") =>
  POST(new Request(`http://localhost:3000/api/review-chat/${period}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ period }) });

describe("POST /api/review-chat/[period]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses (and audits) another origin, and non-admins, before calling Claude", async () => {
    expect((await call("https://evil.example")).status).toBe(403);
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "ReviewChatThread", "turn", expect.anything());
    m.requireApp.mockResolvedValueOnce({ user: { id: "u2", name: "Ed", email: "e@x", role: "editor" } });
    expect((await call()).status).toBe(403);
    expect(m.turn).not.toHaveBeenCalled();
  });

  it("refuses when AI is off, for an unknown month, and over the rate limit", async () => {
    m.ai.mockResolvedValueOnce({ available: false, reason: "AI features are turned off." });
    expect((await call()).status).toBe(503);
    expect((await call(undefined, undefined, "2026-13")).status).toBe(404);
    m.rate.mockResolvedValueOnce({ allowed: false, retryAfterSec: 600 });
    expect((await call()).status).toBe(429);
    expect(m.rate).toHaveBeenCalledWith("ai:u1", 40, 3_600_000);
    expect(m.turn).not.toHaveBeenCalled();
  });

  it("streams the turn's events", async () => {
    m.turn.mockImplementationOnce(async (_a: unknown, _p: string, _b: unknown, emit: (e: unknown) => void) => {
      emit({ type: "text", text: "Hello" });
      emit({ type: "done", messageId: "m1" });
    });
    const res = await call();
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toBe('data: {"type":"text","text":"Hello"}\n\ndata: {"type":"done","messageId":"m1"}\n\n');
    expect(m.turn.mock.calls[0][0]).toMatchObject({ id: "u1", role: "admin" });
  });
});
