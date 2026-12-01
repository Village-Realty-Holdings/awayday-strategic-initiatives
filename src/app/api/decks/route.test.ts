import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireApp: vi.fn(async () => ({ user: { id: "u1", name: "Ada", role: "admin" } })),
  create: vi.fn(async () => ({ ok: true, id: "d1" })),
  audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireApp: m.requireApp }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/deck-extraction", () => ({ createDeckExtraction: m.create, DECK_MAX_BYTES: 25 * 1024 * 1024 }));

import { POST } from "./route";

function upload(headers: Record<string, string> = { origin: "http://localhost:3000" }) {
  const fd = new FormData();
  fd.set("file", new File(["x"], "deck.pptx"));
  return new Request("http://localhost:3000/api/decks", { method: "POST", body: fd, headers });
}

describe("POST /api/decks", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires a signed-in app user before reading the body", async () => {
    m.requireApp.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    await expect(POST(upload())).rejects.toThrow("UNAUTHORIZED");
    expect(m.create).not.toHaveBeenCalled();
  });

  it("refuses (and audits) a request from another origin", async () => {
    const res = await POST(upload({ origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(m.create).not.toHaveBeenCalled();
    expect(m.audit).toHaveBeenCalledWith("u1", "DENIED", "DeckExtraction", "upload", expect.anything());
  });

  it("refuses non-admins before reading the file", async () => {
    m.requireApp.mockResolvedValueOnce({ user: { id: "u2", name: "Ed", role: "editor" } });
    expect((await POST(upload())).status).toBe(403);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("refuses a body over 25 MB from its declared length", async () => {
    expect((await POST(upload({ origin: "http://localhost:3000", "content-length": String(30 * 1024 * 1024) }))).status).toBe(413);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("hands the admin and the file to the service and returns the review id", async () => {
    const res = await POST(upload());
    expect(await res.json()).toEqual({ ok: true, id: "d1" });
    expect(m.create).toHaveBeenCalledWith({ id: "u1", name: "Ada", role: "admin" }, expect.objectContaining({ file: expect.any(File) }));
  });
});
