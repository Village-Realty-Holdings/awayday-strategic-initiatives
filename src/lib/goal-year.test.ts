import { describe, expect, it } from "vitest";
import { goalYearFor, goalYearLabel, parseTargetMarkers, primaryGoalMarker } from "@/lib/review-format";
import { judgeAgainstTarget } from "@/lib/review-report";

// From January 2027 a pillar is judged against FY27, not the 2026 goal. The
// target texts here are the ones the October review states.

const CHURN = "2026 goal <12% · FY27 12% · 11% stretch";
const MA = "2026 goal $23M · FY27 ~$33M (1/3 tuck-ins) · $47M stretch";
const TREVPAR_REPORTED = "2026 goal +3.3% reported";

describe("goalYearFor", () => {
  it("judges 2026 months by the 2026 goal and 2027 months by FY27", () => {
    expect(goalYearFor("2026-12")).toBe("2026");
    expect(goalYearFor("2027-01")).toBe("FY27");
    expect(goalYearFor("2027-12")).toBe("FY27");
    expect(goalYearFor(null)).toBe("2026");
  });
  it("gives a later year no goal rather than borrowing FY27's", () => {
    expect(goalYearFor("2028-01")).toBeNull();
    expect(primaryGoalMarker(parseTargetMarkers(CHURN), "percent", goalYearFor("2028-01"))).toBeNull();
  });
  it("names the figure judged against", () => {
    expect(goalYearLabel("2026")).toBe("2026 goal");
    expect(goalYearLabel("FY27")).toBe("FY27 budget");
  });
});

describe("primaryGoalMarker by year", () => {
  it("keeps the 2026 goal for 2026 months", () => {
    const goal = primaryGoalMarker(parseTargetMarkers(CHURN), "percent", "2026");
    expect(goal).toMatchObject({ reference: "2026", style: "goal", lowerIsBetter: true });
  });

  it("takes the FY27 budget in 2027, with the direction the text states once", () => {
    const markers = parseTargetMarkers(CHURN);
    const goal2026 = primaryGoalMarker(markers, "percent", "2026")!;
    const fy27 = primaryGoalMarker(markers, "percent", "FY27");
    expect(fy27).toMatchObject({ reference: "FY27", style: "budget", lowerIsBetter: true, value: goal2026.value });
  });

  it("never takes the stretch", () => {
    const fy27 = primaryGoalMarker(parseTargetMarkers(MA), "currency", "FY27");
    expect(fy27).toMatchObject({ reference: "FY27", style: "budget", value: 33_000_000 });
  });

  it("has no FY27 figure to judge by when the text states none", () => {
    expect(primaryGoalMarker(parseTargetMarkers(TREVPAR_REPORTED), "percent", "FY27")).toBeNull();
  });
});

describe("judgeAgainstTarget by year", () => {
  it("judges 2027 churn against the FY27 budget, lower being better", () => {
    expect(judgeAgainstTarget("11.5%", CHURN, "percent", "YTD", "FY27")).toEqual({ status: "on_track", reason: "calculated" });
    expect(judgeAgainstTarget("12.4%", CHURN, "percent", "YTD", "FY27")).toEqual({ status: "behind", reason: "calculated" });
  });

  it("judges 2027 acquired EBITDA against ~$33M, not the $23M 2026 goal", () => {
    // $30M beats the 2026 goal but misses the FY27 budget.
    expect(judgeAgainstTarget("$30M", MA, "currency", "YTD", "2026").status).toBe("ahead");
    expect(judgeAgainstTarget("$30M", MA, "currency", "YTD", "FY27").status).toBe("behind");
  });

  it("claims no 2027 status when the text states no FY27 figure", () => {
    expect(judgeAgainstTarget("+2%", TREVPAR_REPORTED, "percent", "YTD", "FY27")).toEqual({ status: "no_data", reason: "goal-not-comparable" });
  });
});
