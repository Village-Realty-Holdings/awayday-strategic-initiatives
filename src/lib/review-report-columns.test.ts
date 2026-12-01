import { describe, expect, it } from "vitest";
import type { KpiObservationRecord } from "@/lib/kpi";
import { buildPillarScorecard, splitTargetColumns, type ReportMetric, type ReportObservation } from "./review-report";

// The report layout's per-period columns and goal columns. Synthetic figures only.

const PERIOD = "2026-10";

function metric(overrides: Partial<ReportMetric> & Pick<ReportMetric, "id" | "name">): ReportMetric {
  return { metricKey: `user_review:${overrides.id}`, unit: "USD", displayFormat: "currency", target: null, strategicAreaId: null, areaCode: null, ...overrides };
}

function observation(overrides: Partial<KpiObservationRecord> & Pick<KpiObservationRecord, "value"> & { kpiId: string }): ReportObservation {
  return {
    reportingPeriod: PERIOD,
    observedAt: new Date("2026-11-05T12:00:00Z"),
    quality: "VALID",
    publicationState: "APPROVED",
    revision: 1,
    reportingScope: "BASE_BUSINESS",
    entityScope: "BASE_BUSINESS",
    comparisonBasis: "ACTUAL",
    timeBasis: "MONTHLY",
    entityId: null,
    ...overrides,
  } as ReportObservation;
}

describe("splitTargetColumns", () => {
  it("assigns the 2026 goal and FY27 segments, with the stretch that follows FY27", () => {
    expect(splitTargetColumns("2026 goal $23M · FY27 ~$33M (1/3 tuck-ins) · $47M stretch")).toEqual({
      goal2026: "$23M",
      fy27: "~$33M (1/3 tuck-ins) · $47M stretch",
      otherTarget: null,
    });
  });

  it("keeps text that names neither year as written instead of guessing a year", () => {
    expect(splitTargetColumns("YTD budget 2,608 (+28%) · full-year budget 3,152 already passed · FY27 22% gross adds (30% stretch)")).toEqual({
      goal2026: null,
      fy27: "22% gross adds (30% stretch)",
      otherTarget: "YTD budget 2,608 (+28%) · full-year budget 3,152 already passed",
    });
    // Semicolon-separated budget/stretch text names no year either.
    expect(splitTargetColumns("1% budget; 5% stretch")).toEqual({ goal2026: null, fy27: null, otherTarget: "1% budget · 5% stretch" });
  });

  it("strips only the lead the column header repeats", () => {
    expect(splitTargetColumns("2026 goal <12%").goal2026).toBe("<12%");
    expect(splitTargetColumns("2026 goal +0.7 pt ex-OTA").goal2026).toBe("+0.7 pt ex-OTA");
    expect(splitTargetColumns("Hold 2026 at 4.65").goal2026).toBe("Hold 2026 at 4.65");
  });

  it("is empty for no target", () => {
    expect(splitTargetColumns(null)).toEqual({ goal2026: null, fy27: null, otherTarget: null });
    expect(splitTargetColumns("  ")).toEqual({ goal2026: null, fy27: null, otherTarget: null });
  });
});

describe("scorecard columns", () => {
  const area = { id: "area-t", code: "TREVPAR", name: "TRevPAR Expansion" };

  it("fills month, YTD, budget, prior-year and TTM cells from the value's own population", () => {
    const trevpar = { ...metric({ id: "t", name: "TRevPAR", target: "2026 goal +3.3% · FY27 +1%" }), strategicAreaId: "area-t" };
    const rows = [
      observation({ kpiId: "t", value: "99", timeBasis: "MONTHLY" }),
      observation({ kpiId: "t", value: "105", timeBasis: "MONTHLY", comparisonBasis: "BUDGET" }),
      observation({ kpiId: "t", value: "100", timeBasis: "MONTHLY", comparisonBasis: "PRIOR_YEAR" }),
      observation({ kpiId: "t", value: "178", timeBasis: "YTD" }),
      observation({ kpiId: "t", value: "177", timeBasis: "YTD", comparisonBasis: "BUDGET" }),
      observation({ kpiId: "t", value: "171", timeBasis: "YTD", comparisonBasis: "PRIOR_YEAR" }),
      observation({ kpiId: "t", value: "160", timeBasis: "LTM" }),
      // Another population's budget must never fill this row's budget cell.
      observation({ kpiId: "t", value: "1", timeBasis: "YTD", comparisonBasis: "BUDGET", reportingScope: "OTHER", entityScope: "OTHER" }),
    ];
    const columns = buildPillarScorecard(area, [trevpar], rows, PERIOD).rows[0].columns!;
    expect(columns.month.value).toBe(99);
    expect(columns.monthBudget.value).toBe(105);
    expect(columns.monthPriorYear.value).toBe(100);
    expect(columns.ytd.value).toBe(178);
    expect(columns.ytdBudget.value).toBe(177);
    expect(columns.ytdPriorYear.value).toBe(171);
    expect(columns.ltm.value).toBe(160);
    expect(columns.goal2026).toBe("+3.3%");
    expect(columns.fy27).toBe("+1%");
  });

  it("reads the population the definition's name states", () => {
    const exOta = { ...metric({ id: "x", name: "TRevPAR Growth vs PY (Ex-OTA)", unit: "percent", displayFormat: "percent" }), strategicAreaId: "area-t" };
    const rows = [
      observation({ kpiId: "x", value: "-0.9", timeBasis: "MONTHLY", reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED" }),
      observation({ kpiId: "x", value: "-3.9", timeBasis: "MONTHLY", reportingScope: "USER_REVIEWED_EX_OTA", entityScope: "EX_OTA" }),
    ];
    const columns = buildPillarScorecard(area, [exOta], rows, PERIOD).rows[0].columns!;
    expect(columns.month.value).toBe(-3.9);
  });

  it("puts a stock measure's point-in-time figure in the month column", () => {
    const units = { ...metric({ id: "u", name: "Ending units", unit: "count", displayFormat: "number" }), strategicAreaId: "area-t" };
    const columns = buildPillarScorecard(area, [units], [observation({ kpiId: "u", value: "14760", timeBasis: "POINT_IN_TIME" })], PERIOD).rows[0].columns!;
    expect(columns.month.value).toBe(14760);
    expect(columns.ytd.display).toBeNull();
  });

  it("gives expected-only lines no columns", () => {
    const scorecard = buildPillarScorecard(area, [], [], PERIOD);
    expect(scorecard.rows.length).toBeGreaterThan(0);
    expect(scorecard.rows.every((row) => row.expectedOnly && row.columns === undefined)).toBe(true);
  });
});
