import { beforeEach, describe, expect, it, vi } from "vitest";

// Edit Mode's server actions with Prisma, the session and Next mocked: only
// admins and editors may save, a published month's own content is locked, so-
// whats are replaced for one scope only, areas must belong to the active plan,
// and an SI update keeps the month's next-milestone fields.

const m = vi.hoisted(() => ({
  session: { user: { id: "u-ed", name: "Erin Editor", role: "editor" } },
  activePlan: { id: "fy27", code: "FY27", title: "FY27" } as { id: string; code: string; title: string } | null,
  planFindUnique: vi.fn(),
  planUpdate: vi.fn(),
  periodFindUnique: vi.fn(),
  periodUpsert: vi.fn((args: unknown) => ({ op: "upsert", args })),
  soWhatDeleteMany: vi.fn((args: unknown) => ({ op: "deleteMany", args })),
  soWhatCreateMany: vi.fn((args: unknown) => ({ op: "createMany", args })),
  areaFindUnique: vi.fn(),
  areaUpdate: vi.fn(),
  initiativeFindUnique: vi.fn(),
  recordSiUpdate: vi.fn(),
  obsFindFirst: vi.fn(),
  obsUpdate: vi.fn(),
  obsCreate: vi.fn(),
  revisionCreate: vi.fn(),
  statusFindUnique: vi.fn(),
  statusUpsert: vi.fn(),
  statusDelete: vi.fn(),
  tx: null as unknown,
  // Batches resolve to their ops; interactive transactions run against the mock client.
  transaction: vi.fn(async (arg: unknown) => (typeof arg === "function" ? arg(m.tx) : arg)),
  getReviewPlan: vi.fn(),
  audit: vi.fn(),
  areaTarget: vi.fn(),
  saveAreaForm: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn(async () => m.activePlan) }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: m.getReviewPlan }));
vi.mock("@/lib/si-updates", () => ({ recordSiUpdate: m.recordSiUpdate }));
// Live unless a test puts the pillar in the plan draft.
vi.mock("@/lib/plan-draft-edits", async (original) => ({ ...(await original<object>()), areaTarget: m.areaTarget, saveAreaForm: m.saveAreaForm }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/session", () => ({
  requireApp: vi.fn(async () => m.session),
  canEdit: (role?: string | null) => role === "admin" || role === "editor",
}));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    // The plan draft is off: forms save live (plan-draft-edits.pg.test.ts covers it on).
    setting: { findUnique: async () => null },
    planVersion: { findUnique: m.planFindUnique, update: m.planUpdate },
    reviewPeriod: { findUnique: m.periodFindUnique, upsert: m.periodUpsert },
    reviewSoWhat: { deleteMany: m.soWhatDeleteMany, createMany: m.soWhatCreateMany },
    strategicArea: { findUnique: m.areaFindUnique, update: m.areaUpdate },
    initiative: { findUnique: m.initiativeFindUnique },
    kpiObservation: { findFirst: m.obsFindFirst, update: m.obsUpdate, create: m.obsCreate },
    kpiObservationRevision: { create: m.revisionCreate },
    reviewPillarStatus: { findUnique: m.statusFindUnique, upsert: m.statusUpsert, delete: m.statusDelete },
    $transaction: m.transaction,
  };
  m.tx = prisma;
  return { prisma };
});

import { editMeasureValue, editPlanHeader, editReviewDetails, editSiUpdate, editSoWhats, editStrategicArea } from "@/app/(app)/review-edit-actions";

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.session.user = { id: "u-ed", name: "Erin Editor", role: "editor" };
  m.activePlan = { id: "fy27", code: "FY27", title: "FY27" };
  m.areaTarget.mockResolvedValue({ kind: "live" });
  m.periodFindUnique.mockResolvedValue(null);
  m.getReviewPlan.mockResolvedValue({ areas: [{ code: "GROW" }, { code: "MARGIN" }] });
});

describe("access", () => {
  it("sends viewers home without writing", async () => {
    m.session.user.role = "user";
    await expect(editReviewDetails(form({ periodId: "2026-10" }))).rejects.toThrow("REDIRECT /");
    expect(m.periodUpsert).not.toHaveBeenCalled();
  });
});

describe("editPlanHeader", () => {
  it("saves the active plan's roof", async () => {
    m.planFindUnique.mockResolvedValue({ mission: null, goal: null, values: [] });
    const result = await editPlanHeader(form({ planVersionId: "fy27", mission: "Be the best", goal: "", values: "Care\nCare\nGrit" }));
    expect(result).toEqual({ ok: true });
    expect(m.planUpdate).toHaveBeenCalledWith({ where: { id: "fy27" }, data: { mission: "Be the best", goal: null, values: ["Care", "Grit"] } });
    expect(m.audit).toHaveBeenCalledOnce();
  });

  it("refuses a plan that is no longer active", async () => {
    const result = await editPlanHeader(form({ planVersionId: "fy26", mission: "x" }));
    expect(result.ok).toBe(false);
    expect(m.planUpdate).not.toHaveBeenCalled();
  });
});

describe("editReviewDetails", () => {
  it("creates the month as a draft with its details", async () => {
    const result = await editReviewDetails(form({ periodId: "2026-10", preparedBy: "Alex", meetingDate: "2026-11-05", dataAsOf: "nope" }));
    expect(result).toEqual({ ok: true });
    const call = m.periodUpsert.mock.calls[0][0] as { create: Record<string, unknown> };
    expect(call.create).toMatchObject({ id: "2026-10", preparedBy: "Alex", meetingDate: new Date("2026-11-05T00:00:00Z"), dataAsOf: null });
  });

  it("is locked once the month is published", async () => {
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    const result = await editReviewDetails(form({ periodId: "2026-10", preparedBy: "Alex" }));
    expect(result.ok).toBe(false);
    expect(m.periodUpsert).not.toHaveBeenCalled();
  });
});

describe("editSoWhats", () => {
  it("replaces only the given scope and drops rows for other scopes", async () => {
    const soWhats = JSON.stringify([
      { scope: "GROW", headline: "Units up", body: "" },
      { scope: "MARGIN", headline: "Smuggled", body: "" },
    ]);
    const result = await editSoWhats(form({ periodId: "2026-10", scope: "GROW", soWhats }));
    expect(result).toEqual({ ok: true });
    expect(m.soWhatDeleteMany).toHaveBeenCalledWith({ where: { periodId: "2026-10", scope: "GROW" } });
    expect(m.soWhatCreateMany).toHaveBeenCalledWith({ data: [{ periodId: "2026-10", scope: "GROW", order: 0, headline: "Units up", body: null, tone: null }] });
  });

  it("stores a tone when the editor sends one, and leaves it null when it does not", async () => {
    const soWhats = JSON.stringify([
      { scope: "GROW", headline: "Volume ahead", body: "", tone: "POSITIVE" },
      { scope: "GROW", headline: "CAC off track", body: "", tone: "WARNING" },
      { scope: "GROW", headline: "No tone", body: "" },
    ]);
    expect(await editSoWhats(form({ periodId: "2026-10", scope: "GROW", soWhats }))).toEqual({ ok: true });
    const lastCall = m.soWhatCreateMany.mock.calls.at(-1)?.[0] as { data: { tone: string | null }[] };
    expect(lastCall.data.map((row) => row.tone)).toEqual(["POSITIVE", "WARNING", null]);
  });

  it("accepts the financial bridge scope and refuses an unknown one", async () => {
    expect(await editSoWhats(form({ periodId: "2026-10", scope: "FINANCIALS", soWhats: JSON.stringify([{ scope: "FINANCIALS", headline: "Bridge", body: "" }]) }))).toEqual({ ok: true });
    expect(m.soWhatDeleteMany).toHaveBeenLastCalledWith({ where: { periodId: "2026-10", scope: "FINANCIALS" } });
  });

  it("accepts the reading notes scope", async () => {
    expect(await editSoWhats(form({ periodId: "2026-10", scope: "READING", soWhats: JSON.stringify([{ scope: "READING", headline: "Storm", body: "hit the coast." }]) }))).toEqual({ ok: true });
    expect(m.soWhatDeleteMany).toHaveBeenLastCalledWith({ where: { periodId: "2026-10", scope: "READING" } });
  });

  it("refuses a scope outside the active plan", async () => {
    const result = await editSoWhats(form({ periodId: "2026-10", scope: "OTHER", soWhats: "[]" }));
    expect(result.ok).toBe(false);
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it("is locked once the month is published", async () => {
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED", soWhats: [] });
    const result = await editSoWhats(form({ periodId: "2026-10", scope: "SUMMARY", soWhats: "[]" }));
    expect(result.ok).toBe(false);
    expect(m.transaction).not.toHaveBeenCalled();
  });
});

describe("editStrategicArea", () => {
  it("saves an area of the active plan", async () => {
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy27", name: "Grow", goal: null, owner: null });
    const result = await editStrategicArea(form({ areaId: "a1", name: "Grow units", owner: "Kyle", goal: "" }));
    expect(result).toEqual({ ok: true });
    expect(m.areaUpdate).toHaveBeenCalledWith({ where: { id: "a1" }, data: { name: "Grow units", owner: "Kyle", goal: null } });
  });

  it("refuses an area of another plan, and a blank name", async () => {
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy26", name: "Grow", goal: null, owner: null });
    expect((await editStrategicArea(form({ areaId: "a1", name: "x" }))).ok).toBe(false);
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy27", name: "Grow", goal: null, owner: null });
    expect((await editStrategicArea(form({ areaId: "a1", name: " " }))).ok).toBe(false);
    expect(m.areaUpdate).not.toHaveBeenCalled();
  });

  it("saves the month's measure value and status with the pillar", async () => {
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy27", name: "Grow", goal: null, owner: null, kind: "VALUE_DRIVER", kpis: [{ id: "k1", name: "Unit adds", measureMapping: { active: true } }] });
    m.obsFindFirst.mockResolvedValue(null);
    m.obsCreate.mockResolvedValue({ id: "o-new", revision: 1 });
    m.statusFindUnique.mockResolvedValue(null);
    m.statusUpsert.mockResolvedValue({ id: "s1" });
    const result = await editStrategicArea(form({ areaId: "a1", periodId: "2026-10", name: "Grow", value: "3,009", pillarStatus: "AHEAD" }));
    expect(result).toEqual({ ok: true });
    expect(m.obsCreate.mock.calls[0][0].data).toMatchObject({ kpiId: "k1", reportingPeriod: "2026-10", value: "3,009" });
    expect(m.statusUpsert.mock.calls[0][0]).toMatchObject({ create: { status: "AHEAD" } });
    expect(m.areaUpdate).toHaveBeenCalled();
  });

  it("saves nothing when the month is published and the form sends a value", async () => {
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy27", name: "Grow", goal: null, owner: null, kind: "VALUE_DRIVER", kpis: [{ id: "k1", name: "Unit adds", measureMapping: { active: true } }] });
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    expect((await editStrategicArea(form({ areaId: "a1", periodId: "2026-10", name: "Grow", value: "1" }))).ok).toBe(false);
    expect(m.areaUpdate).not.toHaveBeenCalled();
    expect(m.obsCreate).not.toHaveBeenCalled();
  });
});

describe("editStrategicArea into the plan draft", () => {
  const toDraft = "Saved to the FY27 draft. Live after an admin publishes.";
  const save = (stored: string | null, added: number) => {
    m.areaTarget.mockResolvedValue({ kind: "draft", plan: { code: "FY27" }, code: "GROW", fields: {} });
    m.areaFindUnique.mockResolvedValue({ planVersionId: "fy27", name: "Grow", goal: null, owner: null, kind: "VALUE_DRIVER", code: "GROW", kpis: [{ id: "k1", name: "Unit adds", measureMapping: { active: true } }] });
    m.obsFindFirst.mockResolvedValue(stored === null ? null : { id: "o1", value: stored, sourceRef: "review:edit-mode", sourceDocumentName: null });
    m.obsCreate.mockResolvedValue({ id: "o-new", revision: 1 });
    m.obsUpdate.mockResolvedValue({ id: "o1", revision: 2 });
    m.statusFindUnique.mockResolvedValue({ id: "s1", status: "AHEAD" });
    m.saveAreaForm.mockResolvedValue({ ok: true, added });
    return editStrategicArea(form({ areaId: "a1", periodId: "2026-10", name: "Grow", draftShown: "{}", value: "9%", pillarStatus: "AHEAD" }));
  };

  it("says which part is live and which went to the draft", async () => {
    expect(await save("8%", 1)).toEqual({ ok: true, message: `The month's measure is live now. The pillar: ${toDraft}` });
    expect(await save("8%", 0)).toEqual({ ok: true, message: "The month's measure is live now. Nothing else changed." });
    expect(await save("9%", 1)).toEqual({ ok: true, message: toDraft });
    expect(m.areaUpdate).not.toHaveBeenCalled();
  });

  it("says a changed status is live, too", async () => {
    await save("9%", 0);
    m.statusFindUnique.mockResolvedValue({ id: "s1", status: "BEHIND" });
    m.statusUpsert.mockResolvedValue({ id: "s1" });
    expect(await editStrategicArea(form({ areaId: "a1", periodId: "2026-10", name: "Grow", draftShown: "{}", pillarStatus: "AHEAD" }))).toEqual({ ok: true, message: "The month's measure is live now. Nothing else changed." });
  });

  it("doesn't say Saved when nothing changed, and says what was saved before a refusal", async () => {
    expect(await save("9%", 0)).toEqual({ ok: true, message: "Nothing changed." });
    const refused = async (stored: string) => {
      await save(stored, 0);
      m.saveAreaForm.mockResolvedValue({ ok: false, error: "No.", status: 409 });
      return editStrategicArea(form({ areaId: "a1", periodId: "2026-10", name: "Grow", draftShown: "{}", value: "9%" }));
    };
    expect(await refused("8%")).toEqual({ ok: false, error: "The month's measure was saved and is live, but not the pillar: No." });
    expect(await refused("9%")).toEqual({ ok: false, error: "No." });
  });
});

describe("editSiUpdate", () => {
  it("stores a new update for the month through the one write path", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd1" });
    const result = await editSiUpdate(form({ periodId: "2026-10", initiativeId: "i1", status: "AT_RISK", update: "Slipped", pathForward: "Recover" }));
    expect(result).toEqual({ ok: true });
    expect(m.recordSiUpdate).toHaveBeenCalledWith({ initiativeId: "i1", status: "AT_RISK", update: "Slipped", pathForward: "Recover", reportingPeriod: "2026-10", updatedBy: "Erin Editor" });
  });

  it("ignores an unknown status and is locked once published", async () => {
    m.initiativeFindUnique.mockResolvedValue({ id: "i1" });
    m.recordSiUpdate.mockResolvedValue({ id: "upd2" });
    await editSiUpdate(form({ periodId: "2026-10", initiativeId: "i1", status: "GREAT" }));
    expect(m.recordSiUpdate.mock.calls[0][0].status).toBeNull();
    m.recordSiUpdate.mockClear();
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    expect((await editSiUpdate(form({ periodId: "2026-10", initiativeId: "i1" }))).ok).toBe(false);
    expect(m.recordSiUpdate).not.toHaveBeenCalled();
  });
});

describe("editMeasureValue: pillar status", () => {
  const pillar = { planVersionId: "fy27", kind: "VALUE_DRIVER", kpis: [{ id: "k1" }] };
  const where = { periodId_strategicAreaId: { periodId: "2026-10", strategicAreaId: "a1" } };

  beforeEach(() => {
    m.areaFindUnique.mockResolvedValue(pillar);
    m.statusFindUnique.mockResolvedValue(null);
    m.statusUpsert.mockResolvedValue({ id: "s1" });
  });

  it("saves a status without touching the value when the form has no value field", async () => {
    await expect(editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "AHEAD" }))).resolves.toEqual({ ok: true });
    expect(m.statusUpsert.mock.calls[0][0]).toMatchObject({ where, create: { status: "AHEAD", updatedBy: "Erin Editor" }, update: { status: "AHEAD" } });
    expect(m.periodUpsert).toHaveBeenCalled();
    expect(m.audit).toHaveBeenCalledWith("u-ed", "CREATE", "ReviewPillarStatus", "s1", expect.anything());
    expect(m.obsFindFirst).not.toHaveBeenCalled();
  });

  it("goes back to the calculated status by removing the row", async () => {
    m.statusFindUnique.mockResolvedValue({ id: "s1", status: "BEHIND" });
    await expect(editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "calculated" }))).resolves.toEqual({ ok: true });
    expect(m.statusDelete).toHaveBeenCalledWith({ where });
    expect(m.statusUpsert).not.toHaveBeenCalled();
  });

  it("writes nothing when the status hasn't changed", async () => {
    m.statusFindUnique.mockResolvedValue({ id: "s1", status: "AHEAD" });
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "AHEAD" }));
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a2", pillarStatus: "calculated" }));
    m.statusFindUnique.mockResolvedValue(null);
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a3", pillarStatus: "calculated" }));
    expect(m.statusUpsert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalledWith("u-ed", "CREATE", "ReviewPillarStatus", expect.anything(), expect.anything());
  });

  it("refuses enablers, unknown statuses and published months", async () => {
    m.areaFindUnique.mockResolvedValue({ ...pillar, kind: "ENABLER" });
    expect(await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "AHEAD" }))).toEqual({ ok: false, error: "Only pillars can have a status set by hand." });
    m.areaFindUnique.mockResolvedValue(pillar);
    expect(await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "WATCH" }))).toEqual({ ok: false, error: "Unknown status." });
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    expect((await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "AHEAD" }))).ok).toBe(false);
    expect(m.statusUpsert).not.toHaveBeenCalled();
  });
});

describe("editMeasureValue", () => {
  // The primary measure is the KPI with an active mapping; the review and this
  // write path use the same rule.
  const area = { planVersionId: "fy27", kpis: [{ id: "k1", name: "Unit adds", measureMapping: { active: true } }] };
  const manual = { id: "o1", value: "9%", sourceRef: "review:edit-mode", sourceDocumentName: null };

  beforeEach(() => {
    m.areaFindUnique.mockResolvedValue(area);
    m.obsFindFirst.mockResolvedValue(null);
    m.obsCreate.mockResolvedValue({ id: "o-new", revision: 1 });
    m.obsUpdate.mockResolvedValue({ id: "o1", revision: 2 });
  });

  it("creates an approved manual observation and its first revision", async () => {
    const result = await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: " 9.8% " }));
    expect(result).toEqual({ ok: true });
    expect(m.obsCreate.mock.calls[0][0].data).toMatchObject({
      kpiId: "k1",
      reportingPeriod: "2026-10",
      value: "9.8%",
      sourceRef: "review:edit-mode",
      sourceCategory: "MANUAL",
      comparisonBasis: "ACTUAL",
      timeBasis: "POINT_IN_TIME",
      reportingScope: "AWAYDAY_CONSOLIDATED",
      publicationState: "APPROVED",
    });
    expect(m.revisionCreate.mock.calls[0][0].data).toMatchObject({ observationId: "o-new", revision: 1, value: "9.8%" });
    expect(m.audit).toHaveBeenCalledOnce();
  });

  it("revises the month's manual value in place", async () => {
    m.obsFindFirst.mockResolvedValueOnce(manual);
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "10%" }));
    expect(m.obsUpdate.mock.calls[0][0]).toMatchObject({ where: { id: "o1" }, data: { value: "10%", revision: { increment: 1 } } });
    expect(m.revisionCreate.mock.calls[0][0].data).toMatchObject({ observationId: "o1", revision: 2, value: "10%" });
    expect(m.obsCreate).not.toHaveBeenCalled();
  });

  it("supersedes the manual value when cleared", async () => {
    m.obsFindFirst.mockResolvedValueOnce(manual);
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "" }));
    expect(m.obsUpdate.mock.calls[0][0]).toMatchObject({ where: { id: "o1" }, data: { publicationState: "SUPERSEDED" } });
    expect(m.revisionCreate).not.toHaveBeenCalled();
  });

  it("never overwrites a value loaded from a document", async () => {
    m.obsFindFirst.mockResolvedValueOnce({ ...manual, sourceRef: "sheet!B4", sourceDocumentName: "Financials.xlsx" });
    const result = await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "10%" }));
    expect(result).toEqual({ ok: false, error: "This month's value was loaded from Financials.xlsx. Change it at the source." });
    expect(m.obsUpdate).not.toHaveBeenCalled();
    expect(m.obsCreate).not.toHaveBeenCalled();
  });

  it("writes to the KPI with the active mapping, not the alphabetically first one", async () => {
    m.areaFindUnique.mockResolvedValueOnce({
      planVersionId: "fy27",
      kpis: [
        { id: "k-a", name: "AAA supporting metric", measureMapping: null },
        { id: "k-z", name: "Zzz primary measure", measureMapping: { active: true } },
      ],
    });
    await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "9%" }));
    expect(m.obsCreate.mock.calls[0][0].data).toMatchObject({ kpiId: "k-z" });
  });

  it("refuses a value write when no primary measure is selected", async () => {
    m.areaFindUnique.mockResolvedValueOnce({
      planVersionId: "fy27",
      kpis: [{ id: "k1", name: "Owner churn", measureMapping: null }],
    });
    expect(await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "9%" }))).toEqual({
      ok: false,
      error: "This pillar has no primary measure. Choose one on Admin > Measure mappings.",
    });
    expect(m.obsCreate).not.toHaveBeenCalled();
  });

  it("refuses a value write when two measures claim to be primary", async () => {
    m.areaFindUnique.mockResolvedValueOnce({
      planVersionId: "fy27",
      kpis: [
        { id: "k1", name: "Owner churn", measureMapping: { active: true } },
        { id: "k2", name: "Annualised churn", measureMapping: { active: true } },
      ],
    });
    expect(await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "9%" }))).toEqual({
      ok: false,
      error: "This pillar has more than one primary measure. Leave exactly one mapping active on Admin > Measure mappings.",
    });
    expect(m.obsCreate).not.toHaveBeenCalled();
  });

  it("still lets a pillar status be saved when no primary measure is selected", async () => {
    m.areaFindUnique.mockResolvedValueOnce({ planVersionId: "fy27", kind: "VALUE_DRIVER", kpis: [{ id: "k1", name: "Owner churn", measureMapping: null }] });
    m.statusFindUnique.mockResolvedValue(null);
    m.statusUpsert.mockResolvedValue({ id: "s1" });
    expect(await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", pillarStatus: "AHEAD" }))).toEqual({ ok: true });
    expect(m.statusUpsert).toHaveBeenCalled();
    expect(m.obsCreate).not.toHaveBeenCalled();
  });

  it("refuses a month that hasn't started from an editor, so a value or status there can't open it for everyone", async () => {
    m.session.user.role = "editor";
    m.periodFindUnique.mockResolvedValue(null);
    for (const fields of [{ value: "1" }, { pillarStatus: "AHEAD" }] as Record<string, string>[]) expect(await editMeasureValue(form({ periodId: "2099-12", areaId: "a1", ...fields }))).toMatchObject({ ok: false, error: expect.stringMatching(/December 2099 hasn't started/) });
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it("refuses a published month, another plan's area, and an area without a KPI", async () => {
    m.periodFindUnique.mockResolvedValueOnce({ status: "PUBLISHED" });
    expect((await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "1" }))).ok).toBe(false);
    m.areaFindUnique.mockResolvedValueOnce({ ...area, planVersionId: "fy26" });
    expect((await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "1" }))).ok).toBe(false);
    m.areaFindUnique.mockResolvedValueOnce({ ...area, kpis: [] });
    expect((await editMeasureValue(form({ periodId: "2026-10", areaId: "a1", value: "1" }))).ok).toBe(false);
    expect(m.transaction).not.toHaveBeenCalled();
  });
});
