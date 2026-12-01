import { describe, expect, it } from "vitest";
import { DEFAULT_PILLAR_LAYOUT, parsePillarLayout, resolvePillarLayout } from "./review-layout";

describe("pillar layout", () => {
  it("parses the bare word and the stored JSON form", () => {
    expect(parsePillarLayout("report")).toBe("report");
    expect(parsePillarLayout('"scorecard"')).toBe("scorecard");
    expect(parsePillarLayout(" report ")).toBe("report");
  });

  it("rejects anything else", () => {
    for (const value of ["", "Report", "table", '"nope"', "{bad", null, undefined, 3, ["report"]]) expect(parsePillarLayout(value)).toBeNull();
  });

  it("defaults to the current scorecard layout", () => {
    expect(DEFAULT_PILLAR_LAYOUT).toBe("scorecard");
    expect(resolvePillarLayout(null)).toBe("scorecard");
    expect(resolvePillarLayout('"garbage"')).toBe("scorecard");
  });

  it("uses the stored setting, and a valid URL override over it", () => {
    expect(resolvePillarLayout('"report"')).toBe("report");
    expect(resolvePillarLayout('"report"', "scorecard")).toBe("scorecard");
    expect(resolvePillarLayout('"scorecard"', ["report", "scorecard"])).toBe("report");
    // An invalid override is ignored rather than breaking the page.
    expect(resolvePillarLayout('"report"', "<script>")).toBe("report");
  });
});
