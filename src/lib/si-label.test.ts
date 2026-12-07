import { describe, expect, it } from "vitest";
import { areaShortLabel, labelledSi, siLabel } from "@/lib/si-label";

describe("SI labels", () => {
  it("puts the pillar's short name before the SI's name", () => {
    expect(siLabel({ name: "BDM coaching and enablement" }, { code: "GROW", name: "Grow New Units" })).toBe("New Units - BDM coaching and enablement");
    expect(siLabel({ name: "Build the tuck-in M&A machine" }, { code: "M&A", name: "M&A" })).toBe("M&A - Build the tuck-in M&A machine");
    expect(siLabel({ name: "Integrated talent ecosystem" }, { code: "TALENT", name: "Talent" })).toBe("Talent - Integrated talent ecosystem");
  });

  it("falls back to the area's own name for an area it has no short name for", () => {
    expect(areaShortLabel({ code: "OPS", name: "Operations" })).toBe("Operations");
    expect(areaShortLabel({ code: "GROW" })).toBe("New Units");
  });

  it("is the name alone inside its own pillar's section, or with no pillar", () => {
    expect(siLabel({ name: "BDM coaching and enablement" }, { code: "GROW", name: "Grow New Units" }, { inArea: true })).toBe("BDM coaching and enablement");
    expect(siLabel({ name: "Unfiled SI" }, null)).toBe("Unfiled SI");
  });

  it("never shows the stored code, but keeps it for search", () => {
    const entry = labelledSi({ id: "x", code: "FY27-SI-003", name: "BDM coaching and enablement", strategicArea: { code: "GROW", name: "Grow New Units" } });
    expect(entry).toEqual({ id: "x", code: "FY27-SI-003", name: "New Units - BDM coaching and enablement" });
  });
});
