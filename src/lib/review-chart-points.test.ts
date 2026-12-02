import { beforeEach, describe, expect, it, vi } from "vitest";

// Chart points typed in on the review: stored per review month, locked with it,
// and drawn over the loaded series without changing it.

const m = vi.hoisted(() => ({
  rows: [] as { key: string; value: string }[],
  periodFindUnique: vi.fn(),
  periodFindFirst: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn() }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: vi.fn() }));
vi.mock("@/lib/si-updates", () => ({ recordSiUpdate: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const setting = {
    findMany: async () => structuredClone(m.rows),
    upsert: async ({ where, create }: { where: { key: string }; create: { key: string; value: string } }) => {
      m.rows = [...m.rows.filter((r) => r.key !== where.key), create];
    },
  };
  return {
    prisma: {
      setting,
      reviewPeriod: { findUnique: m.periodFindUnique, findFirst: m.periodFindFirst },
      $transaction: async (f: (tx: unknown) => unknown) => f({ setting }),
    },
  };
});

import { chartPointsFor, chartPointsKey, parseChartPoints } from "@/lib/review-chart-points";
import { setChartPoints } from "@/lib/review-edits";
import { buildTrendChart, TREND_CHART_SPECS, type ReportMetric, type ReportObservation } from "@/lib/review-report";

const editor = { id: "u-e", name: "Erin", role: "editor" };
const OCT = "2026-10";
const point = (period: string, value: string, was: number | null = null, series = "lender") => ({ series, period, value, was });
const save = (points: unknown, periodId = OCT, actor: typeof editor = editor) => setChartPoints(actor, { periodId, chartId: "ltm-ebitda", points });
const at = (period: string, month: string, series = "lender") => chartPointsFor(period, m.rows)["ltm-ebitda"]?.[series]?.[month]?.value;

beforeEach(() => {
  vi.clearAllMocks();
  m.rows = [];
  m.periodFindUnique.mockResolvedValue({ status: "DRAFT" });
  m.periodFindFirst.mockResolvedValue(null);
});

describe("setChartPoints", () => {
  it("stores the typed points with who typed them, and audits the change", async () => {
    expect(await save([point("2026-09", "$12.5M"), point("2026-08", "(3)", null, "base-business")])).toEqual({ ok: true });
    expect(at(OCT, "2026-09")).toBe(12_500_000);
    expect(at(OCT, "2026-08", "base-business")).toBe(-3);
    expect(parseChartPoints(m.rows[0].value)["ltm-ebitda"].lender["2026-09"].by).toBe("Erin");
    expect(m.audit).toHaveBeenCalledWith("u-e", "UPDATE", "Setting", chartPointsKey(OCT), {
      before: { chart: "ltm-ebitda", points: { "lender 2026-09": null, "base-business 2026-08": null } },
      after: { chart: "ltm-ebitda", points: { "lender 2026-09": 12_500_000, "base-business 2026-08": -3 } },
    });
  });

  it("refuses viewers, published months, and months before a published one, without writing", async () => {
    expect((await save([point("2026-09", "1")], OCT, { ...editor, role: "user" })).ok).toBe(false);
    m.periodFindUnique.mockResolvedValue({ status: "PUBLISHED" });
    expect(await save([point("2026-09", "1")])).toEqual({ ok: false, error: expect.stringMatching(/published/) });
    m.periodFindUnique.mockResolvedValue({ status: "DRAFT" });
    m.periodFindFirst.mockResolvedValue({ id: "2026-11" });
    expect(await save([point("2026-09", "1")])).toEqual({ ok: false, error: expect.stringMatching(/later month is published/) });
    expect(m.rows).toEqual([]);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("refuses text that isn't a number, and a chart, series or month it doesn't have", async () => {
    expect(await save([point("2026-09", "about 12")])).toEqual({ ok: false, error: expect.stringMatching(/not a number/) });
    expect((await save([point("2026-09", "1", null, "other")])).ok).toBe(false);
    expect((await save([point("2026-11", "1")])).ok).toBe(false);
    expect((await save([point("2023-01", "1")])).ok).toBe(false);
    expect((await save("nope")).ok).toBe(false);
    expect((await setChartPoints(editor, { periodId: OCT, chartId: "x", points: [point("2026-09", "1")] })).ok).toBe(false);
    expect(m.rows).toEqual([]);
  });

  it("refuses a save made from an older copy of the chart", async () => {
    await save([point("2026-09", "5")]);
    expect(await save([point("2026-09", "6", null)])).toEqual({ ok: false, error: expect.stringMatching(/Someone else/) });
    expect(at(OCT, "2026-09")).toBe(5);
  });

  it("takes a typed point off with a blank, and carries points to later months only", async () => {
    await save([point("2026-09", "5"), point("2026-08", "4")]);
    await save([point("2026-09", "", 5)]);
    expect(at(OCT, "2026-09")).toBeUndefined();
    expect(at("2026-11", "2026-08")).toBe(4);
    expect(at("2026-09", "2026-08")).toBeUndefined();

    // November takes October's point off for itself; October keeps it.
    expect(await save([point("2026-08", "", 4)], "2026-11")).toEqual({ ok: true });
    expect(at("2026-11", "2026-08")).toBeNull();
    expect(at(OCT, "2026-08")).toBe(4);
  });

  it("reads an unreadable stored set as empty", () => {
    expect(parseChartPoints("{oops")).toEqual({});
    expect(parseChartPoints('{"a":1}')).toEqual({});
  });
});

describe("typed points on a chart", () => {
  const metric: ReportMetric = { id: "ad", metricKey: "user_review:ad", name: "TRevPAR AwayDNA PMS", unit: "USD", displayFormat: null, target: null, strategicAreaId: null, areaCode: null };
  const row = (reportingPeriod: string, value: string): ReportObservation => ({
    kpiId: "ad", value, reportingPeriod, observedAt: new Date("2026-11-01"), refreshedAt: new Date("2026-11-01"), quality: "VALID", publicationState: "APPROVED", revision: 1,
    reportingScope: "USER_REVIEWED_REPORTED", comparisonBasis: "ACTUAL", timeBasis: "MONTHLY", entityScope: "REPORTED", entityId: null, authorityRank: 1,
  });
  const months = ["2026-10", "2026-09", "2026-08"];

  it("replace or add to the loaded series, keeping the loaded value for the editor", () => {
    const manual = { awaydna: { "2026-10": { value: 8, by: "Erin" }, "2026-09": { value: 7, by: "Erin" }, "2026-08": { value: null, by: "Erin" }, "2020-01": { value: 1, by: "Erin" } } };
    const chart = buildTrendChart(TREND_CHART_SPECS[1], [metric], [row("2026-10", "9")], { manual, months });
    expect(chart.series[0].points).toEqual([
      { period: "2026-09", value: 7, restated: false, edited: { by: "Erin" } },
      { period: "2026-10", value: 8, restated: false, edited: { by: "Erin" } },
    ]);
    expect(chart.edit?.series[0]).toMatchObject({ loaded: { "2026-10": 9 }, manual: { "2026-10": 8, "2026-09": 7 } });
  });

  it("draw a series with nothing loaded, without giving it a basis", () => {
    const chart = buildTrendChart(TREND_CHART_SPECS[0], [], [], { manual: { "base-business": { "2026-10": { value: 5, by: "Erin" } } }, months });
    expect(chart.series.map((s) => s.key)).toEqual(["base-business"]);
    expect(chart.basisLabels).toEqual([]);
    expect(chart.notes).toEqual([expect.stringMatching(/LTM Pro Forma Lender EBITDA/), expect.stringMatching(/entered by hand/)]);
  });
});
