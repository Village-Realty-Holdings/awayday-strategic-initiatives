import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async (): Promise<{ user: object }> => ({ user: { id: "u1", name: "Lee", email: "l@x", role: "user" } })),
  audit: vi.fn(),
  open: vi.fn(async (): Promise<object> => ({ ok: true, draft: { draftId: "d1" } })),
  rate: vi.fn(async () => ({ allowed: true, retryAfterSec: 0 })),
  turn: vi.fn(),
  running: vi.fn(async () => false),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: m.rate }));
vi.mock("@/lib/assistant-reads", () => ({ CHAT_LIMITS: { textChars: 8000 } }));
vi.mock("@/lib/assistant-draft-chat", () => ({ openDraftAssistant: m.open, runDraftChatTurn: m.turn, draftTurnRunning: m.running, TURN_RUNNING: "Still working." }));

import { POST } from "./route";

const call = (body: unknown = { text: "hi" }, origin = "http://localhost:3000") =>
  POST(new Request("http://localhost:3000/api/assistant/draft", { method: "POST", headers: { origin, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));

describe("POST /api/assistant/draft", () => {
  beforeEach(() => vi.clearAllMocks());

  it("needs the app, refuses (and audits) another origin, before anything else", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("REDIRECT /no-access"));
    await expect(call()).rejects.toThrow("no-access");
    expect(m.requireApp).toHaveBeenCalledWith("initiatives");
    expect((await call(undefined, "https://evil.example")).status).toBe(403);
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "ReviewChatThread", "draft-turn", expect.anything());
    expect([m.open, m.rate, m.turn].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("refuses when the assistant isn't theirs to open, or is off, without charging", async () => {
    for (const [status, error] of [[403, "You can't use the assistant on the plan draft."], [503, "AI features are turned off."]] as const) {
      m.open.mockResolvedValueOnce({ ok: false, status, error });
      const res = await call();
      expect([res.status, await res.json()]).toEqual([status, { ok: false, error }]);
    }
    expect([m.rate, m.turn].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });

  it("refuses bad bodies without charging, and over the rate limit", async () => {
    expect([(await call("{")).status, (await call("null")).status, (await call({ text: "x".repeat(50_000) })).status]).toEqual([400, 400, 413]);
    expect(m.rate).not.toHaveBeenCalled();
    m.rate.mockResolvedValueOnce({ allowed: false, retryAfterSec: 600 });
    expect((await call()).status).toBe(429);
    expect(m.rate).toHaveBeenCalledWith("ai:u1", 40, 3_600_000);
    expect(m.turn).not.toHaveBeenCalled();
  });

  it("refuses a second turn while one runs, without charging", async () => {
    m.running.mockResolvedValueOnce(true);
    const res = await call();
    expect([res.status, await res.json()]).toEqual([409, { ok: false, error: "Still working." }]);
    expect(m.running).toHaveBeenCalledWith({ id: "u1", name: "Lee", role: "user" }, "d1");
    expect([m.rate, m.turn].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  });

  it("streams the turn's events, as the signed-in person, whatever the body says", async () => {
    m.turn.mockImplementationOnce(async (_a: unknown, _b: unknown, emit: (e: unknown) => void) => emit({ type: "done", messageId: "m1" }));
    const res = await call({ text: "hi", userId: "u9", role: "admin", surface: "month" });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toBe('data: {"type":"done","messageId":"m1"}\n\n');
    expect(m.turn.mock.calls[0].slice(0, 2)).toEqual([{ id: "u1", name: "Lee", role: "user" }, { text: "hi", attachments: undefined }]);
  });
});
