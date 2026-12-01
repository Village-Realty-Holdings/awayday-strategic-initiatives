import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  period: { findUnique: vi.fn(), findMany: vi.fn() },
  snap: { create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  doc: vi.fn(async () => ({})),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewPeriod: m.period, reviewSnapshot: m.snap } }));
vi.mock("@/lib/review-doc", () => ({ loadReviewDoc: m.doc }));
vi.mock("@/lib/review-markdown", () => ({ reviewMarkdown: () => "# October review" }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: vi.fn(async () => ({ mission: "Perfect it", goal: null, areas: [{ number: 1, name: "M&A", kind: "VALUE_DRIVER", goal: null, ownerLine: "Ryan", measure: { name: "Acquired EBITDA", value: null, target: "$23M", rag: "GREY", approvedStatus: null }, sis: [{ code: "SI-001", name: "Tuck-in machine", lead: "Ryan", status: "ON_TRACK", kpi: null, latestProgress: "Two LOIs", whatNext: null }] }] })) }));

import { getPublishedReview, latestPublishedReview, snapshotPublishedReview, withdrawReviewSnapshots } from "./review-snapshots";

describe("review snapshots", () => {
  beforeEach(() => vi.clearAllMocks());

  it("saves the review's Markdown with its hash and who published it", async () => {
    m.snap.create.mockResolvedValue({ id: "s1" });
    await snapshotPublishedReview("2026-10", { id: "u1", name: "Ada" });
    expect(m.snap.create.mock.calls[0][0].data).toMatchObject({ periodId: "2026-10", markdown: expect.stringContaining("# October review"), contentHash: expect.stringMatching(/^[0-9a-f]{64}$/), publishedById: "u1", publishedBy: "Ada" });
  });

  it("never returns a draft month", async () => {
    m.period.findUnique.mockResolvedValue({ status: "DRAFT", publishedAt: null, publishedBy: null });
    expect(await getPublishedReview("2026-11")).toBeNull();
    expect(await getPublishedReview("../etc")).toBeNull();
    expect(m.snap.findFirst).not.toHaveBeenCalled();
    expect(m.doc).not.toHaveBeenCalled();
  });

  it("uses the snapshot that is not withdrawn, else renders a month published before snapshots", async () => {
    m.period.findUnique.mockResolvedValue({ status: "PUBLISHED", publishedAt: new Date("2026-11-10"), publishedBy: "Ada" });
    m.snap.findFirst.mockResolvedValueOnce({ markdown: "# saved", publishedAt: new Date("2026-11-10"), publishedBy: "Ada" });
    expect(await getPublishedReview("2026-10")).toMatchObject({ markdown: "# saved", snapshot: true });
    expect(m.snap.findFirst.mock.calls[0][0].where).toEqual({ periodId: "2026-10", withdrawnAt: null });
    m.snap.findFirst.mockResolvedValueOnce(null);
    const rendered = await getPublishedReview("2026-10");
    expect(rendered).toMatchObject({ snapshot: false });
    // The pillars and SIs the page shows are part of the text.
    expect(rendered!.markdown).toContain("Measure: Acquired EBITDA: no value (target $23M); status GREY");
    expect(rendered!.markdown).toContain("- SI-001 Tuck-in machine (lead Ryan; status ON_TRACK; progress: Two LOIs)");
  });

  it("withdraws on unpublish, and finds the newest published month", async () => {
    await withdrawReviewSnapshots("2026-10");
    expect(m.snap.updateMany).toHaveBeenCalledWith({ where: { periodId: "2026-10", withdrawnAt: null }, data: { withdrawnAt: expect.any(Date) } });
    m.period.findMany.mockResolvedValue([]);
    expect(await latestPublishedReview()).toBeNull();
    expect(m.period.findMany.mock.calls[0][0].where).toEqual({ status: "PUBLISHED" });
  });
});
