import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BriefState } from "./review-brief-plan";

// Applying a review brief with the database mocked: admins only, exactly what
// was previewed, conflicts only when accepted, history kept, every write audited.

const m = vi.hoisted(() => {
  const tx = {
    reviewPeriod: { upsert: vi.fn(), update: vi.fn() },
    reviewSoWhat: { deleteMany: vi.fn(), createMany: vi.fn() },
    reviewCitation: { deleteMany: vi.fn(), createMany: vi.fn() },
    reviewPillarStatus: { upsert: vi.fn(), deleteMany: vi.fn() },
    reviewSource: { deleteMany: vi.fn(), createMany: vi.fn() },
    kpiObservation: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
    kpiObservationRevision: { create: vi.fn() },
    importRun: { create: vi.fn() },
  };
  return { tx, state: null as BriefState | null, audit: vi.fn(), revalidate: vi.fn() };
});

vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(m.tx)) } }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => ({ id: "plan-1" })) }));
vi.mock("@/lib/review-edits", () => ({ revalidateReview: m.revalidate }));
vi.mock("@/lib/review-brief-state", () => ({ loadBriefState: vi.fn(async () => m.state) }));

import { applyReviewBrief, previewReviewBrief } from "./review-brief-apply";

const BRIEF = `---
period: 2026-10
---

# Sources
- [S1] Finance pack
  link: https://example.com/pack

# Pillar MA
status: Behind
sources: S1
figures: Finance reported
| Metric | Key | Oct |
|---|---|---|
| Acquired EBITDA | acquired_ebitda | $0.3M |
- **One close.** A tuck-in.
`;

const admin = { id: "u-admin", name: "Ada Admin", role: "admin" };
const editor = { id: "u-ed", name: "Eddie Editor", role: "editor" };

function baseState(overrides: Partial<BriefState> = {}): BriefState {
  return {
    period: "2026-10",
    published: false,
    details: { preparedBy: null, dataAsOf: null, meetingDate: null },
    areas: [{ id: "a-ma", code: "MA", kind: "VALUE_DRIVER" }],
    soWhats: {},
    citations: {},
    statuses: {},
    sources: [],
    metrics: [{ id: "k1", metricKey: "acquired_ebitda", name: "Acquired EBITDA closed", unit: "USD", displayFormat: "currency" }],
    populations: [{ reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED", label: "Finance reported" }],
    observations: [],
    sourceFiles: [],
    appRefs: [],
    ...overrides,
  };
}

const conflictState = () =>
  baseState({
    observations: [
      {
        id: "other-1",
        kpiId: "k1",
        value: "500000",
        timeBasis: "MONTHLY",
        comparisonBasis: "ACTUAL",
        reportingScope: "USER_REVIEWED_REPORTED",
        entityScope: "REPORTED",
        entityId: null,
        publicationState: "APPROVED",
        sourceRef: "adi:doc",
        sourceCategory: "USER_REVIEWED_REPORT",
        sourceDocumentName: "Finance pack",
        revision: 1,
      },
    ],
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.state = baseState();
  m.tx.kpiObservation.findFirst.mockResolvedValue(null);
  m.tx.kpiObservation.create.mockResolvedValue({ id: "new-1", revision: 1 });
  m.tx.kpiObservation.update.mockResolvedValue({ id: "own-1", revision: 2 });
});

async function previewHash() {
  const result = await previewReviewBrief(admin, BRIEF);
  if (!result.ok) throw new Error(result.error);
  return result.plan.planHash;
}

describe("review brief preview and apply", () => {
  it("lets only admins preview or apply", async () => {
    expect(await previewReviewBrief(editor, BRIEF)).toEqual({ ok: false, error: "Only admins can preview or apply a review brief." });
    const hash = await previewHash();
    expect((await applyReviewBrief(editor, { text: BRIEF, planHash: hash })).ok).toBe(false);
    expect(m.tx.reviewSoWhat.createMany).not.toHaveBeenCalled();
  });

  it("applies exactly the previewed changes, with provenance and an audit trail", async () => {
    const hash = await previewHash();
    const result = await applyReviewBrief(admin, { text: BRIEF, planHash: hash });
    expect(result.ok).toBe(true);
    expect(m.tx.reviewSoWhat.createMany).toHaveBeenCalledWith({ data: [{ periodId: "2026-10", scope: "MA", order: 0, headline: "One close.", body: "A tuck-in.", tone: null }] });
    expect(m.tx.reviewCitation.createMany).toHaveBeenCalledWith({ data: [{ periodId: "2026-10", scope: "MA", sourceKey: "S1", order: 0 }] });
    expect(m.tx.reviewPillarStatus.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ status: "Behind" }) }));
    expect(m.tx.reviewSource.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ key: "S1", kind: "link", location: "https://example.com/pack" })] });
    const created = m.tx.kpiObservation.create.mock.calls[0][0].data;
    expect(created).toMatchObject({
      kpiId: "k1",
      reportingPeriod: "2026-10",
      value: "300000",
      timeBasis: "MONTHLY",
      comparisonBasis: "ACTUAL",
      reportingScope: "USER_REVIEWED_REPORTED",
      entityScope: "REPORTED",
      sourceRef: "review-brief:2026-10",
      sourceCategory: "REVIEW_BRIEF",
      publicationState: "APPROVED",
    });
    expect(created.evidence).toContain("Cited sources: S1 Finance pack");
    expect(m.tx.kpiObservationRevision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ observationId: "new-1", revision: 1, value: "300000" }) });
    expect(m.tx.importRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ planVersionId: "plan-1", status: "CONFIRMED" }) });
    const audited = m.audit.mock.calls.map((c) => c[2]);
    expect(audited).toEqual(expect.arrayContaining(["ReviewBrief", "ReviewSoWhat", "ReviewPillarStatus", "ReviewSource", "KpiObservation"]));
    expect(m.revalidate).toHaveBeenCalled();
  });

  it("refuses when anything changed since the preview", async () => {
    const hash = await previewHash();
    m.state = baseState({ statuses: { "a-ma": "Ahead" } });
    const result = await applyReviewBrief(admin, { text: BRIEF, planHash: hash });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("changed since the preview") });
    expect(m.tx.reviewSoWhat.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses a conflict that was not accepted, and supersedes the other figure when it is", async () => {
    m.state = conflictState();
    const hash = await previewHash();
    const refused = await applyReviewBrief(admin, { text: BRIEF, planHash: hash });
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("acquired_ebitda|MONTHLY|ACTUAL|USER_REVIEWED_REPORTED|REPORTED") });
    expect(m.tx.kpiObservation.update).not.toHaveBeenCalled();

    const accepted = await applyReviewBrief(admin, { text: BRIEF, planHash: hash, accept: ["acquired_ebitda|MONTHLY|ACTUAL|USER_REVIEWED_REPORTED|REPORTED"] });
    expect(accepted.ok).toBe(true);
    expect(m.tx.kpiObservation.update).toHaveBeenCalledWith({ where: { id: "other-1" }, data: expect.objectContaining({ publicationState: "SUPERSEDED" }) });
    expect(m.tx.kpiObservation.create).toHaveBeenCalled();
  });

  it("refuses a brief with errors and a published month", async () => {
    const broken = BRIEF.replace("status: Behind", "status: Great");
    const hash = (await previewReviewBrief(admin, broken)).ok ? "x".repeat(64) : "x".repeat(64);
    expect((await applyReviewBrief(admin, { text: broken, planHash: hash })).ok).toBe(false);
    m.state = baseState({ published: true });
    const result = await previewReviewBrief(admin, BRIEF);
    expect(result.ok && result.plan.diagnostics.some((d) => d.rule === "month-published")).toBe(true);
    expect((await applyReviewBrief(admin, { text: BRIEF, planHash: result.ok ? result.plan.planHash : "" })).ok).toBe(false);
    expect(m.tx.reviewSoWhat.createMany).not.toHaveBeenCalled();
  });
});
