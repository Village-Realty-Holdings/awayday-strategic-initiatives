import { beforeEach, describe, expect, it, vi } from "vitest";

// A measure keeps the slide's wording for its baseline, target and stretch
// beside the numbers progress is worked out from. Wording is free text; the
// numbers must still read as numbers. Prisma is mocked.

const m = vi.hoisted(() => ({
  initiativeFindUnique: vi.fn(),
  initiativeUpdate: vi.fn(),
  measureCreate: vi.fn(),
  measureUpdate: vi.fn(),
  measureFindUnique: vi.fn(),
  measureAggregate: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn() }));
vi.mock("@/lib/plan-draft-edits", () => ({ saveCharterFields: vi.fn(), siTarget: vi.fn(), wrongSide: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    initiative: { findUnique: m.initiativeFindUnique, update: m.initiativeUpdate },
    initiativeMeasure: { create: m.measureCreate, update: m.measureUpdate, findUnique: m.measureFindUnique, aggregate: m.measureAggregate },
  },
}));

import { addMeasure, updateMeasure } from "@/lib/initiative-edits";

const editor = { id: "u1", name: "Erin Editor", role: "editor" };

beforeEach(() => {
  vi.clearAllMocks();
  m.initiativeFindUnique.mockResolvedValue({ id: "i1", ownerUserId: null, teamLead: null, valueType: "NON_VALUE", measures: [] });
  m.measureAggregate.mockResolvedValue({ _max: { order: null } });
  m.measureCreate.mockResolvedValue({ id: "me1" });
});

describe("measure wording", () => {
  it("saves the slide's wording beside the numbers", async () => {
    const result = await addMeasure(editor, "i1", {
      name: "Analysis to close (days)",
      unit: "DAYS",
      baseline: "75",
      baselineText: " 70–120 days ",
      target: "30",
      targetText: "30 days",
      stretchText: "",
    });
    expect(result).toEqual({ ok: true, id: "me1" });
    expect(m.measureCreate.mock.calls[0][0].data).toMatchObject({
      baseline: 75,
      baselineText: "70–120 days",
      target: 30,
      targetText: "30 days",
      stretch: null,
      stretchText: null,
    });
  });

  it("saves wording with no number, which shows but leaves progress untracked", async () => {
    await addMeasure(editor, "i1", { name: "Ecosystem live", targetText: "Live end of Q1 2027" });
    expect(m.measureCreate.mock.calls[0][0].data).toMatchObject({ target: null, targetText: "Live end of Q1 2027" });
  });

  it("refuses a stretch that is not a number and saves nothing", async () => {
    const result = await addMeasure(editor, "i1", { name: "Tuck-in EBITDA closed", stretch: "about 13" });
    expect(result.ok).toBe(false);
    expect(m.measureCreate).not.toHaveBeenCalled();
  });

  it("keeps saved wording and stretch on an edit that leaves them out", async () => {
    m.measureFindUnique.mockResolvedValue({
      id: "me1", initiativeId: "i1", name: "Tuck-in EBITDA closed", kind: "KPI", unit: "DOLLARS",
      baseline: 0, target: 11_000_000, stretch: 13_000_000, baselineText: null, targetText: "$11M (~30 × ~$370K avg)", stretchText: "$13M",
    });
    await updateMeasure(editor, "me1", { name: "Tuck-in EBITDA closed (TTM)" });
    expect(m.measureUpdate.mock.calls[0][0].data).toMatchObject({
      name: "Tuck-in EBITDA closed (TTM)",
      stretch: 13_000_000,
      targetText: "$11M (~30 × ~$370K avg)",
      stretchText: "$13M",
    });
  });

  it("clears wording set to null", async () => {
    m.measureFindUnique.mockResolvedValue({
      id: "me1", initiativeId: "i1", name: "eNPS", kind: "KPI", unit: "NUMBER",
      baseline: 33, target: null, stretch: null, baselineText: "33", targetText: null, stretchText: null,
    });
    await updateMeasure(editor, "me1", { baselineText: null });
    expect(m.measureUpdate.mock.calls[0][0].data).toMatchObject({ baseline: 33, baselineText: null });
  });
});
