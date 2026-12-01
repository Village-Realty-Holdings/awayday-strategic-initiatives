import { beforeEach, describe, expect, it, vi } from "vitest";

// Retired SIs over MCP: list_initiatives leaves them out unless asked,
// get_initiative still reads their history, and the read tools stay open to
// the same roles as before.

const NOW = new Date("2026-12-05T12:00:00.000Z");
const m = vi.hoisted(() => ({
  initiativeFindMany: vi.fn(),
  initiativeFindFirst: vi.fn(),
  initiativeFindUnique: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/clock", () => ({ appNow: () => NOW }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => ({ id: "fy27" })) }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: vi.fn(), getReviewPeriod: vi.fn(), resolvePeriod: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    strategicArea: { findMany: vi.fn(async () => []) },
    initiative: { findMany: m.initiativeFindMany, findFirst: m.initiativeFindFirst, findUnique: m.initiativeFindUnique },
  },
}));

import { handleMcpMessage } from "@/lib/mcp";
import type { McpActor } from "@/lib/mcp-auth";

const viewer: McpActor = { id: "u1", name: "Val Viewer", role: "user", scope: "read", clientId: "c1" };

type Reply = { status: number; body?: { result?: { isError: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> } } };

const VERSION = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } };
function call(actor: McpActor, name: string, args: Record<string, unknown> = {}) {
  const headers = new Headers({ "MCP-Protocol-Version": VERSION, "Mcp-Method": "tools/call", "Mcp-Name": name });
  return handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta } }, headers, actor) as Promise<Reply>;
}

const row = (over: Record<string, unknown>) => ({
  id: "i1",
  code: "FY27-SI-011",
  name: "Channel unit economics",
  teamLead: "Carter Achilles",
  ownerUserId: null,
  status: "ON_TRACK",
  pctComplete: 0.25,
  retiredAt: null,
  strategicArea: { code: "TREVPAR" },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.initiativeFindMany.mockResolvedValue([row({})]);
});

describe("MCP and retired initiatives", () => {
  it("list_initiatives asks only for SIs not yet retired, for a read-only viewer too", async () => {
    const reply = await call(viewer, "list_initiatives");
    expect(reply.body!.result!.isError).toBe(false);
    expect(m.initiativeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { planVersionId: "fy27", OR: [{ retiredAt: null }, { retiredAt: { gt: NOW } }] } }),
    );
    expect(reply.body!.result!.structuredContent).toMatchObject({ initiatives: [{ code: "FY27-SI-011", retired: false, retiredAt: null }] });
  });

  it("list_initiatives includes retired SIs only when asked, and says which they are", async () => {
    m.initiativeFindMany.mockResolvedValue([row({ retiredAt: new Date("2026-11-24T00:00:00.000Z") })]);
    const reply = await call(viewer, "list_initiatives", { includeRetired: true });
    expect(m.initiativeFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { planVersionId: "fy27" } }));
    expect(reply.body!.result!.structuredContent).toMatchObject({ initiatives: [{ code: "FY27-SI-011", retired: true, retiredAt: "2026-11-24" }] });
  });

  it("get_initiative still reads a retired SI's charter and history", async () => {
    m.initiativeFindFirst.mockResolvedValue({ id: "i1" });
    m.initiativeFindUnique.mockResolvedValue({
      ...row({ retiredAt: new Date("2026-11-24T00:00:00.000Z") }),
      retiredReason: "No successor in the post-board charters",
      valueType: "VALUE",
      progressActual: null,
      progressTarget: null,
      secondaryLead: null,
      valueWhenComplete: null,
      quantMetric: null,
      quantTarget: null,
      baseline: null,
      ebitdaValue: null,
      investmentCost: null,
      updatedAt: new Date("2026-11-24T00:00:00.000Z"),
      milestones: [],
      actionItems: [],
      eltRequests: [],
      measures: [],
      updates: [{ reportingPeriod: "2026-10", status: "ON_TRACK", update: "October", pathForward: null, updatedBy: "Carter", createdAt: new Date("2026-10-30T00:00:00.000Z") }],
    });
    const reply = await call(viewer, "get_initiative", { initiative: "FY27-SI-011" });
    expect(reply.body!.result!.isError).toBe(false);
    expect(reply.body!.result!.structuredContent).toMatchObject({
      code: "FY27-SI-011",
      retired: true,
      retiredAt: "2026-11-24",
      retiredReason: "No successor in the post-board charters",
      recentUpdates: [{ period: "2026-10", update: "October" }],
    });
  });
});
