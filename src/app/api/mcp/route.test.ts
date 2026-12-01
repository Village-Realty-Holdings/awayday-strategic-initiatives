import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

// End to end through POST /api/mcp: an access token signed by the app's own
// authorization server keys (ADR 0001; the personal API tokens of
// src/lib/api-tokens.ts were replaced by these in #18) is verified for real,
// then send_review_brief and send_review_source run as the token's user. Only
// the database, the key lookup and the two storing functions are stubbed.

const m = vi.hoisted(() => ({
  jwks: { keys: [] as unknown[] },
  consent: vi.fn(),
  user: vi.fn(),
  submitReviewBrief: vi.fn(),
  submitReviewSource: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: { api: { getJwks: async () => m.jwks } } }));
vi.mock("@/lib/prisma", () => ({ prisma: { oauthConsent: { findFirst: m.consent }, user: { findUnique: m.user } } }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ allowed: true, retryAfterSec: 0 }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/review-brief-submissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/review-brief-submissions")>()),
  submitReviewBrief: m.submitReviewBrief,
}));
vi.mock("@/lib/review-submitted-sources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/review-submitted-sources")>()),
  submitReviewSource: m.submitReviewSource,
}));

import { POST } from "./route";

const ISSUER = "http://localhost:3000/api/auth";
const AUDIENCE = "http://localhost:3000/api/mcp";
let appKey: CryptoKey;
let otherKey: CryptoKey;
let kid: string;

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  appKey = pair.privateKey;
  otherKey = (await generateKeyPair("EdDSA", { crv: "Ed25519" })).privateKey;
  kid = "app-key-1";
  const pub: JWK = { ...(await exportJWK(pair.publicKey)), kid, alg: "EdDSA", use: "sig" };
  m.jwks = { keys: [pub] };
});

const token = (over: { sub?: string; scope?: string; aud?: string; key?: CryptoKey } = {}) =>
  new SignJWT({ scope: over.scope ?? "openid mcp:read mcp:write offline_access", azp: "claude-client" })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setIssuer(ISSUER)
    .setAudience(over.aud ?? AUDIENCE)
    .setSubject(over.sub ?? "u-admin")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(over.key ?? appKey);

const VERSION = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } };

async function callTool(bearer: string, name: string, args: Record<string, unknown>) {
  const res = await POST(
    new Request(AUDIENCE, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta } }),
    }),
  );
  return { status: res.status, body: (await res.json()) as { result?: { isError: boolean; content: { text: string }[] }; error?: unknown } };
}

const users: Record<string, { id: string; name: string; role: string }> = {
  "u-admin": { id: "u-admin", name: "Ada Admin", role: "admin" },
  "u-editor": { id: "u-editor", name: "Erin Editor", role: "editor" },
};
const BRIEF = "# 2026-10 review brief\n";

beforeEach(() => {
  vi.clearAllMocks();
  m.consent.mockResolvedValue({ scopes: ["openid", "mcp:read", "mcp:write", "offline_access"] });
  m.user.mockImplementation(async ({ where }: { where: { id: string } }) => (users[where.id] ? { ...users[where.id], banned: false, banExpires: null, appAccess: ["initiatives"] } : null));
  m.submitReviewBrief.mockResolvedValue({ ok: true, id: "sub1", period: "2026-10", warnings: 0, diagnostics: [] });
  m.submitReviewSource.mockResolvedValue({ ok: true, sourceId: "src1", versionId: "v1", version: 1, unchanged: false, duplicate: false, period: "2026-10", markdownFrom: "client", diagnostics: [] });
});

describe("POST /api/mcp with the app's own access tokens", () => {
  it("sends a brief as the token's user", async () => {
    const reply = await callTool(await token(), "send_review_brief", { text: BRIEF });
    expect(reply.status).toBe(200);
    expect(reply.body.result?.isError).toBe(false);
    expect(reply.body.result?.content[0].text).toMatch(/Sent the 2026-10 brief/);
    expect(m.submitReviewBrief).toHaveBeenCalledWith(expect.objectContaining({ id: "u-admin", role: "admin", scope: "write", clientId: "claude-client" }), BRIEF, "MCP");
    expect(m.consent).toHaveBeenCalledWith({ where: { userId: "u-admin", clientId: "claude-client" }, select: { scopes: true } });
  });

  it("sends a source with its file as the token's admin", async () => {
    const file = Buffer.from("<h1>October</h1>").toString("base64");
    const reply = await callTool(await token(), "send_review_source", { period: "2026-10", fileName: "October.html", fileBase64: file, markdown: "# October" });
    expect(reply.body.result?.isError).toBe(false);
    expect(reply.body.result?.content[0].text).toMatch(/Saved as version 1/);
    const [actor, input, via] = m.submitReviewSource.mock.calls[0];
    expect(actor).toMatchObject({ id: "u-admin", role: "admin" });
    expect(via).toBe("MCP");
    expect(new TextDecoder().decode(input.file.bytes)).toBe("<h1>October</h1>");
  });

  it("does not offer send_review_source to an editor's token", async () => {
    const reply = await callTool(await token({ sub: "u-editor" }), "send_review_source", { period: "2026-10", markdown: "# October" });
    expect(reply.body.result?.isError ?? true).toBe(true);
    expect(m.submitReviewSource).not.toHaveBeenCalled();
  });

  it("refuses both sends on a read-only token", async () => {
    const t = await token({ scope: "mcp:read" });
    for (const [name, args] of [["send_review_brief", { text: BRIEF }], ["send_review_source", { period: "2026-10", markdown: "# x" }]] as const) {
      const reply = await callTool(t, name, args);
      expect(reply.body.result?.isError ?? true).toBe(true);
    }
    expect(m.submitReviewBrief).not.toHaveBeenCalled();
    expect(m.submitReviewSource).not.toHaveBeenCalled();
  });

  it("rejects a token signed by another key, for another audience, or with its approval revoked", async () => {
    for (const bad of [await token({ key: otherKey }), await token({ aud: "http://localhost:3000/api/other" })]) {
      const res = await callTool(bad, "send_review_brief", { text: BRIEF });
      expect(res.status).toBe(401);
    }
    m.consent.mockResolvedValue(null);
    expect((await callTool(await token(), "send_review_brief", { text: BRIEF })).status).toBe(401);
    expect(m.submitReviewBrief).not.toHaveBeenCalled();
  });
});
