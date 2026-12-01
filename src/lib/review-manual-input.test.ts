import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  source: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  version: { findFirst: vi.fn(), create: vi.fn() },
  decision: { upsert: vi.fn() },
  state: vi.fn(),
  plan: vi.fn(),
  rows: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    reviewSubmittedSource: m.source,
    $transaction: async (f: (tx: unknown) => unknown) => f({ reviewSourceVersion: m.version, reviewFieldDecision: m.decision }),
  },
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-brief-state", () => ({ loadBriefState: m.state }));
vi.mock("@/lib/review-brief-plan", () => ({ planReviewBrief: m.plan }));
vi.mock("@/lib/review-fields", () => ({ buildFieldRows: m.rows }));
vi.mock("@/lib/review-resource-priority", () => ({ getSiAppPriority: vi.fn(async () => 0) }));

import { lintReviewBrief } from "./review-brief";
import { manualBrief, recordManualInput } from "./review-manual-input";

const ada = { id: "u1", name: "Ada Lovelace" };

describe("manualBrief", () => {
  it("states only what was typed, in a brief that lints", () => {
    const text = manualBrief("2026-10", {
      details: { dataAsOf: "2026-10-31", preparedBy: "Strategy" },
      sections: [
        { heading: "Summary", items: [{ headline: "Shop NOI missed budget.", body: "The hurricane took most of it.", tone: "WARNING" }] },
        { heading: "Pillar GROW", status: "Ahead" },
      ],
      figures: [{ heading: "Pillar GROW", metric: "BD unit adds | net", key: "bd_unit_adds", value: "3,340" }],
    });
    expect(text).toContain("data_as_of: 2026-10-31");
    expect(text).not.toContain("meeting_date");
    expect(text).toContain("- **Shop NOI missed budget.** The hurricane took most of it. {tone: warning}");
    expect(text).toContain("| BD unit adds / net | bd_unit_adds | 3,340 |");
    expect(text.match(/# Pillar GROW/g)).toHaveLength(1);
    const lint = lintReviewBrief(text);
    expect(lint.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("a details-only save lints but for having no sections (allowed: the brief is stored, never applied)", () => {
    const lint = lintReviewBrief(manualBrief("2026-10", { details: { meetingDate: "2026-11-18" } }));
    expect(lint.diagnostics.filter((d) => d.severity === "error").map((d) => d.rule)).toEqual(["no-sections"]);
  });
});

describe("recordManualInput", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.state.mockResolvedValue({ period: "2026-10" });
    m.plan.mockReturnValue({ diagnostics: [] });
    m.rows.mockReturnValue([{ key: "detail:dataAsOf", candidates: [{ display: "2026-10-31" }] }, { key: "detail:meetingDate", candidates: [] }]);
    m.source.findUnique.mockResolvedValue(null);
    m.source.findFirst.mockResolvedValue({ priority: 1 });
    m.source.create.mockResolvedValue({ id: "src1" });
    m.version.findFirst.mockResolvedValue({ version: 2 });
    m.version.create.mockResolvedValue({ id: "v3" });
  });

  it("allows the no-sections rule", async () => {
    m.plan.mockReturnValueOnce({ diagnostics: [{ severity: "error", rule: "no-sections" }] });
    expect(await recordManualInput(ada, "2026-10", { details: { dataAsOf: "2026-10-31" } })).not.toBeNull();
  });

  it("adds a version to the person's manual resource (created above every resource and SI App) and records the decision as theirs", async () => {
    expect(await recordManualInput(ada, "2026-10", { details: { dataAsOf: "2026-10-31" } })).toEqual({ versionId: "v3", fields: ["detail:dataAsOf"] });
    expect(m.source.create.mock.calls[0][0].data).toMatchObject({ title: "Manual · Ada Lovelace", kind: "manual", ownerUserId: "u1", priority: -1 });
    expect(m.version.create.mock.calls[0][0].data).toMatchObject({ sourceId: "src1", version: 3, periodId: "2026-10", via: "MANUAL", submittedById: "u1", submittedBy: "Ada Lovelace" });
    expect(m.decision.upsert).toHaveBeenCalledTimes(1);
    expect(m.decision.upsert.mock.calls[0][0].create).toMatchObject({ periodId: "2026-10", field: "detail:dataAsOf", versionId: "v3", value: "2026-10-31", decidedById: "u1", decidedBy: "Ada Lovelace" });
    expect(m.audit).toHaveBeenCalledWith("u1", "CREATE", "ReviewSourceVersion", "v3", expect.anything());
  });

  it("reuses the person's resource", async () => {
    m.source.findUnique.mockResolvedValue({ id: "mine" });
    await recordManualInput(ada, "2026-10", { details: { dataAsOf: "2026-10-31" } });
    expect(m.source.create).not.toHaveBeenCalled();
    expect(m.version.create.mock.calls[0][0].data.sourceId).toBe("mine");
  });

  it("records nothing for a brief that doesn't lint, and never throws", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    m.plan.mockReturnValueOnce({ diagnostics: [{ severity: "error", rule: "item-tone" }] });
    expect(await recordManualInput(ada, "2026-10", { details: { dataAsOf: "x" } })).toBeNull();
    m.version.create.mockRejectedValueOnce(new Error("db down"));
    expect(await recordManualInput(ada, "2026-10", { details: { dataAsOf: "2026-10-31" } })).toBeNull();
    expect(await recordManualInput(ada, "../x", {})).toBeNull();
    expect(m.decision.upsert).not.toHaveBeenCalled();
    err.mockRestore();
  });
});
