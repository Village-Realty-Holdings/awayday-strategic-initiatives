import { describe, expect, it } from "vitest";
import {
  approvedStatusWords,
  buildReportRows,
  fillComparisonValues,
  fy27CellText,
  goalCellText,
  groupReportRows,
  OPERATING_LINES,
  orderByCatalogue,
  pillarMeasureLabel,
  pillarShortName,
  profitAndLossRows,
  splitTargetColumns,
  type ReportMetric,
  type ReportObservation,
  type ReportTableRow,
} from "@/lib/review-report";

// The three October tables as the reviewed report lays them out. Labels and
// target text are the production definitions' own; values are made up here.

const base = {
  reportingPeriod: "2026-10",
  observedAt: new Date("2026-11-05T12:00:00Z"),
  quality: "VALID",
  publicationState: "APPROVED",
  revision: 1,
  reportingScope: "USER_REVIEWED_REPORTED",
  entityScope: "REPORTED",
  comparisonBasis: "ACTUAL",
  timeBasis: "MONTHLY",
  entityId: null,
};

function metric(id: string, name: string, unit = "USD"): ReportMetric {
  return { id, metricKey: `user_review:${id}`, name, unit, displayFormat: null, target: null, strategicAreaId: null };
}

const obs = (kpiId: string, value: string, extra: Partial<ReportObservation> = {}): ReportObservation => ({ ...base, kpiId, value, ...extra }) as ReportObservation;

const OPERATING_NAMES = [
  ["trev-reported", "TRevPAR (Reported)", "USD"],
  ["trev-ex", "TRevPAR (Ex-OTA)", "USD"],
  ["trev-pms", "TRevPAR (AwayDNA PMS Basis)", "USD"],
  ["trev-growth", "TRevPAR Growth vs PY (Reported)", "%"],
  ["adr", "ADR (User Reviewed Report)", "USD"],
  ["fees", "Other Fees Per Night (Reported)", "USD"],
  ["occ", "Paid Occupancy", "%"],
  ["gbv", "Gross Booking Value", "USD"],
  ["take", "Take Rate", "%"],
  ["avg", "Average Units (Finance)", "units"],
  ["bd", "BD Unit Adds (BD Master)", "units"],
  ["net", "Net Unit Adds (Finance Including Tuck-ins)", "units"],
  ["organic", "Organic Unit Adds (Finance)", "units"],
  ["adds", "Unit Adds (Finance Including Tuck-ins)", "units"],
  ["churn", "Annualized Unit Churn (Finance)", "%"],
  ["cac", "Cash CAC Excluding SMQ and Tuck-ins", "USD"],
  ["ttm", "TTM Unit Churn (Ares Pack)", "%"],
  ["margin-r", "Shop NOI Margin (Reported)", "%"],
  ["margin-x", "Shop NOI Margin (Ex-OTA)", "%"],
  ["margin-vs", "Shop NOI Margin vs PY (Reported, Percentage Points)", "pp"],
  ["support", "Support Cost / Revenue", "%"],
  ["cleaning", "Cleaning Margin", "%"],
] as const;

const operatingMetrics = OPERATING_NAMES.map(([id, name, unit]) => metric(id, name, unit));
const operatingRows = buildReportRows(
  operatingMetrics,
  OPERATING_NAMES.map(([id]) => obs(id, id === "gbv" ? "45100000" : id === "trev-ex" ? "94" : "10")),
);

describe("the KPI table", () => {
  const shown = orderByCatalogue(operatingRows, OPERATING_LINES, { onlyListed: true });

  it("shows only the reviewed report's twelve lines, in its order and words", () => {
    expect(shown.map((row) => row.label)).toEqual(OPERATING_LINES.map((spec) => spec.label));
  });

  it("keeps every line under its family header", () => {
    expect(groupReportRows(shown).map((group) => [group.label, group.rows.map((row) => row.label)])).toEqual([
      ["TRevPAR", ["TRevPAR (reported, incl. OTA pass-through)", "TRevPAR ex-OTA (pass-through removed)"]],
      ["Rate, occupancy and fees", ["ADR", "Occupancy"]],
      ["Booking value and take rate", ["GBV ($M)", "Take rate"]],
      ["Unit adds and inventory", ["Average units", "Unit adds (Finance basis, incl. tuck-ins)", "Organic unit adds (Finance basis)"]],
      ["Owner retention, churn and CAC", ["Annualized churn", "TTM churn", "Cash CAC (excl. SMQ, tuck-ins)"]],
    ]);
  });

  it("states GBV in $M and TRevPAR to one decimal", () => {
    expect(shown.find((row) => row.label === "GBV ($M)")!.monthActual.display).toBe("45.1");
    expect(shown.find((row) => row.label.startsWith("TRevPAR ex-OTA"))!.monthActual.display).toBe("$94.0");
  });

  it("reads budget and PY values from a difference typed beside a typed actual", () => {
    const [ttm] = buildReportRows([metric("ttm", "TTM Unit Churn (Ares Pack)", "%")], [obs("ttm", "13")]);
    const typed = (text: string) => ({ display: text, value: null, typed: { by: "Finance", tone: null, loaded: null } });
    const row: ReportTableRow = { ...ttm, monthActual: typed("13.0%"), monthVsBudget: typed("−0.7 pt"), monthVsPriorYear: typed("−0.4 pt") };
    const filled = fillComparisonValues(row);
    expect(filled.monthBudget.display).toBe("13.7%");
    expect(filled.monthPriorYear.display).toBe("13.4%");
    expect(filled.monthBudget.typed?.by).toContain("Finance");
  });

  it("never reads a value from a relative difference", () => {
    const [rev] = buildReportRows([metric("rev", "Revenue")], [obs("rev", "25200000")]);
    const row: ReportTableRow = { ...rev, monthVsBudget: { display: "+5.7%", value: null, typed: { by: "Finance", tone: null, loaded: null } } };
    expect(fillComparisonValues(row).monthBudget.display).toBeNull();
  });
});

describe("the P&L", () => {
  const scope = { reportingScope: "BASE_BUSINESS", entityScope: "BASE_BUSINESS" } as const;
  const pnlMetrics = [metric("rev", "Revenue"), metric("cos", "Cost of Sales"), metric("ebitda", "Adjusted EBITDA"), metric("churned", "Units Churned (Finance Base Business)", "units")];
  const pnl = buildReportRows(pnlMetrics, [obs("rev", "25200000", scope), obs("cos", "-17000000", scope), obs("ebitda", "-1200000", scope), obs("churned", "149", scope)]);
  const rows = profitAndLossRows(pnl, [{ id: "reported", rows: operatingRows }]);

  it("lists the P&L lines only, and takes the margin and support ratios from the reported population", () => {
    expect(rows.map((row) => [row.label, row.borrowedFrom ?? null])).toEqual([
      ["Revenue", null],
      ["Cost of sales", null],
      ["Adj. EBITDA", null],
      ["Shop NOI margin (reported basis)", "reported"],
      ["Shop NOI margin (ex-OTA basis)", "reported"],
      ["Support % of revenue", "reported"],
    ]);
  });

  it("states amounts in $M with brackets for a negative", () => {
    expect(rows.map((row) => row.monthActual.display).slice(0, 3)).toEqual(["25.2", "(17.0)", "(1.2)"]);
  });
});

describe("the pillars table", () => {
  it("takes the 2026 goal's figure and the FY27 budget / stretch from the target text", () => {
    const cases: [string, string | null, string | null][] = [
      ["2026 goal $23M · FY27 ~$33M (1/3 tuck-ins) · $47M stretch", "$23M", "$33M / $47M"],
      ["YTD budget 2,608 (+28%) · full-year budget 3,152 already passed · FY27 22% gross adds (30% stretch)", null, "22% / 30%"],
      ["2026 goal <12% · FY27 12% · 11% stretch", "<12%", "12% / 11%"],
      ["2026 goal +3.3% reported · FY27 +1% · +3% stretch", "+3.3%", "+1% / +3%"],
      ["2026 goal +0.7 pt ex-OTA · FY27 +0.25 pt · +1 pt stretch", "+0.7 pt", "+0.25 pt / +1 pt"],
      ["2026 goal 4.65 · FY27 4.65 · 4.70 stretch", "4.65", "4.65 / 4.70"],
    ];
    for (const [target, goal, fy27] of cases) {
      const split = splitTargetColumns(target);
      expect([goalCellText(split.goal2026), fy27CellText(split.fy27)], target).toEqual([goal, fy27]);
    }
  });

  it("reads each basis's status word from the approved wording", () => {
    expect(approvedStatusWords("Ahead · CAC off track")).toEqual({ primary: "ahead", secondary: null });
    expect(approvedStatusWords("Behind · October beat budget")).toEqual({ primary: "behind", secondary: null });
    expect(approvedStatusWords("On track reported · October under budget and PY")).toEqual({ primary: "on_track", secondary: "under_budget" });
    expect(approvedStatusWords("On goal ex-OTA · behind on reported basis")).toEqual({ primary: "on_goal", secondary: "behind" });
    expect(approvedStatusWords(null)).toEqual({ primary: null, secondary: null });
  });

  it("names pillars and measures as the reviewed report does", () => {
    expect(pillarShortName("TRevPAR Expansion")).toBe("TRevPAR");
    expect(pillarShortName("Owner Retention")).toBe("Owner Retention");
    expect(
      [
        "Acquired EBITDA closed",
        "BD Unit Adds (BD Master)",
        "Annualized Unit Churn (Finance)",
        "TRevPAR Growth vs PY (Reported)",
        "TRevPAR Growth vs PY (Ex-OTA)",
        "Shop NOI Margin vs PY (Ex-OTA, Percentage Points)",
        "Shop NOI Margin vs PY (Reported, Percentage Points)",
        "Average Guest Review Score (DOMO)",
        "Something new",
      ].map(pillarMeasureLabel),
    ).toEqual([
      "Acquired EBITDA",
      "BD unit adds (BD Master)",
      "Unit churn, annualized",
      "TRevPAR growth vs PY, reported",
      "TRevPAR growth vs PY, ex-OTA",
      "Shop NOI margin vs PY, ex-OTA",
      "Shop NOI margin vs PY, reported",
      "Review score (DOMO)",
      "Something new",
    ]);
  });
});
