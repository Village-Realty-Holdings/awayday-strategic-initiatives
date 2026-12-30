import { beforeEach, describe, expect, it, vi } from "vitest";

// The review's server actions with Prisma, the session and Next mocked: an SI
// lead's update goes through recordSiUpdate, only the lead (or an editor) may
// write, a published month takes no updates, and every write is audited. Review authoring (period, so-whats,
// publish) is admin-only.

const m = vi.hoisted(() => ({
  session: { user: { id: "u-kyle", name: "Kyle Sullivan", role: "viewer" } },
  initiativeFindUnique: vi.fn(),
  initiativeUpdate: vi.fn(),
  recordSiUpdate: vi.fn(),
  measureFindMany: vi.fn(),
  addMeasureReading: vi.fn(),
  milestoneFindUnique: vi.fn(),
  milestoneUpdate: vi.fn(),
  periodFindUnique: vi.fn(),
  periodCreate: vi.fn(),
  periodUpsert: vi.fn((args: { update: Record<string, unknown> }) => ({ op: "upsert", args })),
  periodUpdate: vi.fn(),
  soWhatDeleteMany: vi.fn((args: unknown) => ({ op: "deleteMany", args })),
  soWhatCreateMany: vi.fn((args: unknown) => ({ op: "createMany", args })),
  transaction: vi.fn(async (ops: unknown[]) => ops),
  getReviewPlan: vi.fn(),
  flash: vi.fn(),
  audit: vi.fn(),
  snapshot: vi.fn(async () => "snap1"),
  withdraw: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/flash", () => ({ flash: m.flash }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: m.getReviewPlan }));
vi.mock("@/lib/review-snapshots", () => ({ snapshotPublishedReview: m.snapshot, withdrawReviewSnapshots: m.withdraw }));
vi.mock("@/lib/si-updates", () => ({ recordSiUpdate: m.recordSiUpdate }));
vi.mock("@/lib/initiative-edits", async (original) => ({ ...(await original<object>()), addMeasureReading: m.addMeasureReading }));
vi.mock("@/lib/session", () => ({
  requireApp: vi.fn(async () => m.session),
  requireAdmin: vi.fn(async () => {
    if (m.session.user.role !== "admin") m.redirect("/");
    return m.session;
  }),
  canEdit: (role?: string | null) => role === "admin" || role === "editor",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    initiative: { findUnique: m.initiativeFindUnique, update: m.initiativeUpdate },
    initiativeMeasure: { findMany: m.measureFindMany },
    initiativeMilestone: { findUnique: m.milestoneFindUnique, update: m.milestoneUpdate },
    reviewPeriod: { findUnique: m.periodFindUnique, create: m.periodCreate, upsert: m.periodUpsert, update: m.periodUpdate },
    reviewSoWhat: { deleteMany: m.soWhatDeleteMany, createMany: m.soWhatCreateMany },
    $transaction: m.transaction,
  },
}));

import { createReviewPeriod, saveInitiativeUpdate, saveReview, toggleMilestone, unpublishReview } from "@/app/(app)/review-actions";

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.session.user = { id: "u-kyle", name: "Kyle Sullivan", role: "viewer" };
  m.periodFindUnique.mockResolvedValue(null);
  m.measureFindMany.mockResolvedValue([]);
  m.addMeasureReading.mockResolvedValue({ ok: true, id: "r1" });
});

describe("saveInitiativeUpdate", () => {
  it("saves the status and text through the one write path, and audits", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd1", reportingPeriod: "2026-09" });

    await saveInitiativeUpdate(form({ initiativeId: "i1", status: "AT_RISK", update: " Waves 2 and 3 live ", pathForward: "All shops by April", reportingPeriod: "2026-09" }));
    expect(m.redirect).not.toHaveBeenCalled();

    expect(m.recordSiUpdate).toHaveBeenCalledWith({ initiativeId: "i1", status: "AT_RISK", update: "Waves 2 and 3 live", pathForward: "All shops by April", reportingPeriod: "2026-09", updatedBy: "Kyle Sullivan" });
    expect(m.audit).toHaveBeenCalledWith("u-kyle", "CREATE", "InitiativeUpdate", "upd1", expect.anything());
  });

  it("drops an unknown status, bounds the texts, and refuses an update with no month or a free-text one", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd2", reportingPeriod: "2026-09" });
    await saveInitiativeUpdate(form({ initiativeId: "i1", status: "GREAT", reportingPeriod: "2026-09", update: "x".repeat(12_000) }));
    expect(m.recordSiUpdate.mock.calls[0][0]).toMatchObject({ status: null, reportingPeriod: "2026-09" });
    expect(m.recordSiUpdate.mock.calls[0][0].update).toHaveLength(10_000);
    // No month would skip the published-month lock and count as the SI's newest update.
    for (const reportingPeriod of ["October 2026", ""]) await expect(saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", reportingPeriod }))).rejects.toThrow("REDIRECT /inbox");
    await expect(saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", returnTo: "initiative" }))).rejects.toThrow("REDIRECT /initiatives/i1");
    expect(m.recordSiUpdate).toHaveBeenCalledTimes(1);
  });

  it("goes back to the SI page when saved from there", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd3", reportingPeriod: "2026-09" });
    await expect(saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", reportingPeriod: "2026-09", returnTo: "initiative" }))).rejects.toThrow("REDIRECT /initiatives/i1");
  });

  it("refuses an update for a month whose review is published, even from an editor", async () => {
    m.session.user.role = "editor";
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    await expect(saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", reportingPeriod: "2026-09" }))).rejects.toThrow("REDIRECT /inbox?period=2026-09");
    expect(m.periodFindUnique).toHaveBeenCalledWith({ where: { id: "2026-09" }, select: { status: true } });
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
  });

  it("refuses a month that hasn't started unless an admin started its review: one such update would become everyone's home month", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    for (const role of ["user", "editor"]) {
      m.session.user.role = role;
      m.periodFindUnique.mockResolvedValue(null);
      await expect(saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", reportingPeriod: "2099-12" }))).rejects.toThrow("REDIRECT /inbox?period=2099-12");
    }
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
    // Started by an admin, it takes the update.
    m.periodFindUnique.mockResolvedValue({ status: "DRAFT" });
    await saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", reportingPeriod: "2099-12" }));
    expect(m.recordSiUpdate).toHaveBeenCalledTimes(1);
  });

  it("refuses someone who isn't the lead and can't edit", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i2", ownerUserId: null, teamLead: "Curt Stark" });
    await expect(saveInitiativeUpdate(form({ initiativeId: "i2", status: "ON_TRACK" }))).rejects.toThrow("REDIRECT /inbox");
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
  });
});

describe("saveInitiativeUpdate's figures", () => {
  const row = (over: Record<string, unknown>) => ({ id: "m1", name: "Employees trained", kind: "KPI", baseline: 0, target: 100, stretch: null, order: 0, createdAt: new Date("2026-01-01"), readings: [], ...over });
  const own = (over: Record<string, unknown> = {}) => row({ id: "own", name: "% complete", kind: "OWN_PCT", ...over });
  const update = (fields: Record<string, string> = {}) => saveInitiativeUpdate(form({ initiativeId: "i1", status: "ON_TRACK", update: "Moved", pathForward: "Next", reportingPeriod: "2026-09", ...fields }));

  beforeEach(() => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: "Kyle Sullivan" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd1", reportingPeriod: "2026-09" });
  });

  it("saves the lead's percent and each filled-in value with the update, as of the month's last day", async () => {
    m.measureFindMany.mockResolvedValue([own(), row({}), row({ id: "m2", name: "Audits" })]);
    await expect(update({ pct: "80", "value:m1": "70%", "value:m2": "" })).resolves.toBeUndefined();
    expect(m.recordSiUpdate).toHaveBeenCalledOnce();
    expect(m.addMeasureReading.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["own", { value: 80, asOf: "2026-09-30" }],
      ["m1", { value: 70, asOf: "2026-09-30" }],
    ]);
  });

  it.each([
    ["a missing percent", { pct: "" }],
    ["a percent over 100", { pct: "101" }],
    ["a fraction", { pct: "0.8" }],
    ["an unreadable value", { pct: "80", "value:m1": "about 70" }],
    ["a metric of another SI", { pct: "80", "value:other": "5" }],
    ["a metric that isn't tracked with numbers", { pct: "80", "value:words": "5" }],
    ["the percent's own row posted as a metric", { pct: "80", "value:own": "5" }],
  ])("saves nothing for %s", async (_label, fields) => {
    m.measureFindMany.mockResolvedValue([own(), row({}), row({ id: "words", baseline: null, target: null })]);
    await expect(update(fields)).resolves.toEqual({ error: expect.any(String) });
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
    expect(m.addMeasureReading).not.toHaveBeenCalled();
  });

  it("asks for no percent when a metric sets it, and refuses one", async () => {
    m.measureFindMany.mockResolvedValue([own({ target: null }), row({})]);
    await update();
    expect(m.recordSiUpdate).toHaveBeenCalledOnce();
    await expect(update({ pct: "80" })).resolves.toEqual({ error: expect.stringContaining("calculated") });
    expect(m.recordSiUpdate).toHaveBeenCalledOnce();
  });

  it("doesn't log the same percent twice for one month", async () => {
    const at = new Date("2026-09-30T00:00:00Z");
    m.measureFindMany.mockResolvedValue([own({ readings: [{ value: 80, asOf: at, createdAt: at }] })]);
    await update({ pct: "80" });
    expect(m.addMeasureReading).not.toHaveBeenCalled();
    await update({ pct: "85" });
    expect(m.addMeasureReading).toHaveBeenCalledOnce();
  });
});

describe("toggleMilestone", () => {
  it("completes a milestone on the lead's SI and audits it", async () => {
    m.milestoneFindUnique.mockResolvedValue({ id: "ms1", completedAt: null, owner: "Someone", initiative: { ownerUserId: null, teamLead: "Kyle Sullivan" } });
    await toggleMilestone(form({ id: "ms1" }));
    expect(m.milestoneUpdate).toHaveBeenCalledWith({ where: { id: "ms1" }, data: { completedAt: expect.any(Date) } });
    expect(m.audit).toHaveBeenCalledWith("u-kyle", "UPDATE", "InitiativeMilestone", "ms1", expect.anything());
  });

  it("ignores a milestone the user doesn't own", async () => {
    m.milestoneFindUnique.mockResolvedValue({ id: "ms2", completedAt: null, owner: "Curt Stark", initiative: { ownerUserId: null, teamLead: "Curt Stark" } });
    await toggleMilestone(form({ id: "ms2" }));
    expect(m.milestoneUpdate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Review authoring
// ---------------------------------------------------------------------------

const PLAN = {
  areas: [
    { code: "M&A", name: "M&A", kind: "VALUE_DRIVER" },
    { code: "TECH", name: "Tech & AI", kind: "ENABLER" },
  ],
};

function asAlex() {
  m.session.user = { id: "u-alex", name: "Alex Bevington", role: "admin" };
}

describe("createReviewPeriod", () => {
  it("starts a draft month prepared by the admin and opens the editor", async () => {
    asAlex();
    await expect(createReviewPeriod(form({ period: "2026-09" }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.periodCreate).toHaveBeenCalledWith({ data: { id: "2026-09", preparedBy: "Alex Bevington" } });
    expect(m.audit).toHaveBeenCalledWith("u-alex", "CREATE", "ReviewPeriod", "2026-09", expect.anything());
  });

  it("opens an existing month without writing", async () => {
    asAlex();
    m.periodFindUnique.mockResolvedValue({ id: "2026-09" });
    await expect(createReviewPeriod(form({ period: "2026-09" }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.periodCreate).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("refuses a non-admin, even an editor, and a malformed month", async () => {
    m.session.user.role = "editor";
    await expect(createReviewPeriod(form({ period: "2026-09" }))).rejects.toThrow("REDIRECT /");
    asAlex();
    await expect(createReviewPeriod(form({ period: "September" }))).rejects.toThrow("REDIRECT /");
    expect(m.periodCreate).not.toHaveBeenCalled();
  });
});

describe("saveReview", () => {
  beforeEach(() => {
    asAlex();
    m.getReviewPlan.mockResolvedValue(PLAN);
  });

  const soWhats = JSON.stringify([
    { scope: "SUMMARY", headline: " Shops beat, centre spent it. ", body: "Shop NOI $1.0M over budget." },
    { scope: "SUMMARY", headline: "M&A is the year's engine.", body: "" },
    { scope: "M&A", headline: "Four closes in September", body: "942 units, $6.8M." },
    { scope: "NOT-AN-AREA", headline: "Dropped", body: "" },
    { scope: "TECH", headline: "", body: "" },
  ]);

  it("creates the month, replaces the so-whats for the plan's scopes, and audits", async () => {
    await expect(
      saveReview(form({ periodId: "2026-09", preparedBy: "Alex Bevington", meetingDate: "2026-10-15", updatesDueDate: "2026-10-13", dataAsOf: "", soWhats, intent: "save" })),
    ).rejects.toThrow("REDIRECT /review/2026-09/edit");

    const fields = { preparedBy: "Alex Bevington", meetingDate: new Date("2026-10-15T00:00:00Z"), updatesDueDate: new Date("2026-10-13T00:00:00Z"), dataAsOf: null };
    expect(m.periodUpsert).toHaveBeenCalledWith({ where: { id: "2026-09" }, create: { id: "2026-09", ...fields }, update: fields });
    // The reading notes, the summary, the financial bridge and one scope per area of the plan.
    expect(m.soWhatDeleteMany).toHaveBeenCalledWith({ where: { periodId: "2026-09", scope: { in: ["READING", "SUMMARY", "FINANCIALS", "M&A", "TECH"] } } });
    expect(m.soWhatCreateMany).toHaveBeenCalledWith({
      data: [
        { periodId: "2026-09", scope: "SUMMARY", order: 0, headline: "Shops beat, centre spent it.", body: "Shop NOI $1.0M over budget.", tone: null },
        { periodId: "2026-09", scope: "SUMMARY", order: 1, headline: "M&A is the year's engine.", body: null, tone: null },
        { periodId: "2026-09", scope: "M&A", order: 0, headline: "Four closes in September", body: "942 units, $6.8M.", tone: null },
      ],
    });
    // One transaction: the period row and its so-whats change together.
    expect(m.transaction).toHaveBeenCalledTimes(1);
    expect(m.transaction.mock.calls[0][0]).toHaveLength(3);
    expect(m.audit).toHaveBeenCalledWith("u-alex", "CREATE", "ReviewPeriod", "2026-09", {
      before: undefined,
      after: expect.objectContaining({ status: "DRAFT", meetingDate: "2026-10-15", soWhats: expect.arrayContaining([{ scope: "M&A", headline: "Four closes in September", tone: null }]) }),
    });
    expect(m.flash).toHaveBeenCalledWith("Review saved");
  });

  it("publishes with intent=publish and goes to the review", async () => {
    m.periodFindUnique.mockResolvedValue({ id: "2026-09", status: "DRAFT", preparedBy: "Alex Bevington", meetingDate: null, updatesDueDate: null, dataAsOf: null, soWhats: [] });
    await expect(saveReview(form({ periodId: "2026-09", preparedBy: "Alex Bevington", soWhats, intent: "publish" }))).rejects.toThrow("REDIRECT /review/2026-09");
    expect(m.periodUpsert.mock.calls[0][0].update).toMatchObject({ status: "PUBLISHED", publishedAt: expect.any(Date), publishedBy: "Alex Bevington" });
    expect(m.audit).toHaveBeenCalledWith("u-alex", "UPDATE", "ReviewPeriod", "2026-09", expect.objectContaining({ after: expect.objectContaining({ status: "PUBLISHED" }) }));
    // The published review's Markdown is saved for Ask.
    expect(m.snapshot).toHaveBeenCalledWith("2026-09", { id: "u-alex", name: "Alex Bevington" });
  });

  it("does not snapshot a plain save, and a failed snapshot never undoes the publish", async () => {
    m.periodFindUnique.mockResolvedValue({ id: "2026-09", status: "DRAFT", preparedBy: null, meetingDate: null, updatesDueDate: null, dataAsOf: null, soWhats: [] });
    await expect(saveReview(form({ periodId: "2026-09", soWhats }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.snapshot).not.toHaveBeenCalled();
    m.snapshot.mockRejectedValueOnce(new Error("db down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(saveReview(form({ periodId: "2026-09", soWhats, intent: "publish" }))).rejects.toThrow("REDIRECT /review/2026-09");
    expect(m.flash).toHaveBeenLastCalledWith("September 2026 review published");
    err.mockRestore();
  });

  it("leaves a published month alone", async () => {
    m.periodFindUnique.mockResolvedValue({ id: "2026-09", status: "PUBLISHED", soWhats: [] });
    await expect(saveReview(form({ periodId: "2026-09", soWhats }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.transaction).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("refuses an editor", async () => {
    m.session.user.role = "editor";
    await expect(saveReview(form({ periodId: "2026-09", soWhats }))).rejects.toThrow("REDIRECT /");
    expect(m.transaction).not.toHaveBeenCalled();
  });
});

describe("unpublishReview", () => {
  beforeEach(asAlex);

  it("returns a published month to draft and audits", async () => {
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED", publishedAt: new Date(), publishedBy: "Alex Bevington" });
    await expect(unpublishReview(form({ periodId: "2026-09" }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.periodUpdate).toHaveBeenCalledWith({ where: { id: "2026-09" }, data: { status: "DRAFT", publishedAt: null, publishedBy: null } });
    expect(m.withdraw).toHaveBeenCalledWith("2026-09");
    expect(m.audit).toHaveBeenCalledWith("u-alex", "UPDATE", "ReviewPeriod", "2026-09", expect.objectContaining({ after: { status: "DRAFT" } }));
  });

  it("does nothing to a draft", async () => {
    m.periodFindUnique.mockResolvedValue({ status: "DRAFT", publishedAt: null, publishedBy: null });
    await expect(unpublishReview(form({ periodId: "2026-09" }))).rejects.toThrow("REDIRECT /review/2026-09/edit");
    expect(m.periodUpdate).not.toHaveBeenCalled();
    expect(m.withdraw).not.toHaveBeenCalled();
  });
});
