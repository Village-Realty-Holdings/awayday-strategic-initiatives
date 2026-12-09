import { beforeEach, describe, expect, it, vi } from "vitest";

// Permission checks inside the shared review edits, which the MCP endpoint
// relies on (Edit Mode also checks first with requireEditor). Behaviour of the
// edits themselves is covered through the actions in review-edit-actions.test.ts.

const m = vi.hoisted(() => ({
  periodFindUnique: vi.fn(),
  periodUpsert: vi.fn(),
  initiativeFindUnique: vi.fn(),
  updateFindFirst: vi.fn(async (): Promise<{ status: string | null; update: string | null; pathForward: string | null } | null> => null),
  recordSiUpdate: vi.fn(async () => ({ id: "upd1" })),
  audit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => ({ id: "fy27" })) }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: vi.fn() }));
vi.mock("@/lib/si-updates", () => ({ recordSiUpdate: m.recordSiUpdate }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    reviewPeriod: { findUnique: m.periodFindUnique, upsert: m.periodUpsert },
    initiative: { findUnique: m.initiativeFindUnique },
    initiativeUpdate: { findFirst: m.updateFindFirst },
  },
}));

import { addSiUpdate, setPillarMeasure, setSoWhats, updateReviewDetails } from "@/lib/review-edits";

const viewer = { id: "u-v", name: "Val Viewer", role: "user" };

beforeEach(() => {
  vi.clearAllMocks();
  m.periodFindUnique.mockResolvedValue(null);
});

describe("review edits", () => {
  it("refuse viewers on the editor-only edits without writing", async () => {
    for (const result of [
      await updateReviewDetails(viewer, { periodId: "2026-10", preparedBy: "x" }),
      await setSoWhats(viewer, { periodId: "2026-10", scope: "SUMMARY", items: [] }),
      await setPillarMeasure(viewer, { periodId: "2026-10", areaId: "a1", status: "AHEAD" }),
    ]) {
      expect(result).toEqual({ ok: false, error: "Only admins and editors can change the review." });
    }
    expect(m.periodUpsert).not.toHaveBeenCalled();
  });

  it("let an SI's lead add its update, and nobody else without edit rights", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: "u-v", teamLead: null });
    expect(await addSiUpdate(viewer, { periodId: "2026-10", initiativeId: "i1", status: "ON_TRACK" })).toEqual({ ok: true });
    expect(m.recordSiUpdate).toHaveBeenCalledWith(expect.objectContaining({ initiativeId: "i1", status: "ON_TRACK", updatedBy: "Val Viewer" }));

    m.recordSiUpdate.mockClear();
    m.initiativeFindUnique.mockResolvedValue({ id: "i2", ownerUserId: "u-other", teamLead: "Val Viewer" });
    expect((await addSiUpdate(viewer, { periodId: "2026-10", initiativeId: "i2" })).ok).toBe(false);
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
  });

  it("keep the month's progress and next steps when an update leaves them out, and clear them only when asked", async () => {
    const editor = { id: "u-e", name: "Erin", role: "editor" };
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: null, retiredAt: null });
    m.updateFindFirst.mockResolvedValue({ status: "AT_RISK", update: "Draft scorecard sent to RVPs.", pathForward: "Finalize the churn definition with BI." });

    // "Set it to On track": the status changes, the words stay.
    expect(await addSiUpdate(editor, { periodId: "2026-11", initiativeId: "i1", status: "ON_TRACK" })).toEqual({ ok: true });
    expect(m.updateFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { initiativeId: "i1", reportingPeriod: "2026-11" }, orderBy: { createdAt: "desc" } }));
    expect(m.recordSiUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ON_TRACK", update: "Draft scorecard sent to RVPs.", pathForward: "Finalize the churn definition with BI." }));

    // New words with no status keep the month's status.
    await addSiUpdate(editor, { periodId: "2026-11", initiativeId: "i1", update: "Scorecard live." });
    expect(m.recordSiUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: "AT_RISK", update: "Scorecard live.", pathForward: "Finalize the churn definition with BI." }));

    // Null or blank clears; a full update (as Edit Mode sends) reads nothing back.
    m.updateFindFirst.mockClear();
    await addSiUpdate(editor, { periodId: "2026-11", initiativeId: "i1", status: "ON_TRACK", update: null, pathForward: "  " });
    expect(m.recordSiUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ON_TRACK", update: null, pathForward: null }));
    expect(m.updateFindFirst).not.toHaveBeenCalled();

    // The month's first update has nothing to keep.
    m.updateFindFirst.mockResolvedValue(null);
    await addSiUpdate(editor, { periodId: "2026-12", initiativeId: "i1", status: "ON_TRACK" });
    expect(m.recordSiUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ON_TRACK", update: null, pathForward: null, reportingPeriod: "2026-12" }));
  });

  it("refuse an update for a month that began after the SI retired, and keep earlier months open", async () => {
    const editor = { id: "u-e", name: "Erin", role: "editor" };
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: null, retiredAt: new Date("2026-11-24T00:00:00.000Z") });
    const later = await addSiUpdate(editor, { periodId: "2026-12", initiativeId: "i1", status: "ON_TRACK" });
    expect(later).toEqual({ ok: false, error: expect.stringMatching(/retired on 24 Nov 2026/) });
    expect(m.recordSiUpdate).not.toHaveBeenCalled();

    expect(await addSiUpdate(editor, { periodId: "2026-11", initiativeId: "i1", status: "COMPLETE" })).toEqual({ ok: true });
    expect(await addSiUpdate(editor, { periodId: "2026-10", initiativeId: "i1", status: "ON_TRACK" })).toEqual({ ok: true });
    expect(m.recordSiUpdate).toHaveBeenCalledTimes(2);
  });

  it("check the lead permission before saying anything about retirement", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: "u-other", teamLead: null, retiredAt: new Date("2026-11-24T00:00:00.000Z") });
    expect(await addSiUpdate(viewer, { periodId: "2026-12", initiativeId: "i1" })).toEqual({ ok: false, error: "Only admins, editors and the SI's lead can update it." });
  });

  it("only change the details fields that are sent", async () => {
    const editor = { id: "u-e", name: "Erin", role: "editor" };
    m.periodFindUnique.mockResolvedValue({ status: "DRAFT", preparedBy: "Alex", meetingDate: new Date("2026-11-05"), updatesDueDate: null, dataAsOf: null });
    await updateReviewDetails(editor, { periodId: "2026-10", dataAsOf: "2026-10-31" });
    expect(m.periodUpsert.mock.calls[0][0].update).toEqual({ preparedBy: "Alex", meetingDate: new Date("2026-11-05"), updatesDueDate: null, dataAsOf: new Date("2026-10-31T00:00:00Z") });
  });
});
