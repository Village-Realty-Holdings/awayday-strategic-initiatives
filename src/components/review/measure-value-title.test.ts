import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/review-edit-actions", () => ({}));

import { measureValueTitle } from "./review-view";
import type { ReviewMeasure } from "@/lib/review-model";

const measure = (over: Partial<ReviewMeasure> = {}) =>
  ({
    kpiId: "k1",
    name: "Acquired EBITDA closed",
    value: "34800000",
    target: null,
    rag: "GREEN",
    source: "import",
    origin: { value: { summary: "Published directly on this measure", details: ["October Strategy Review", "Observed 13 Oct 2026"] }, calculated: { value: null, note: null }, status: { label: "Ahead", basis: "YTD vs the 2026 goal" } },
    ...over,
  }) as unknown as ReviewMeasure;

describe("measureValueTitle", () => {
  it("shows editors and admins where the value came from on hover", () => {
    expect(measureValueTitle(measure(), true)).toBe("YTD vs the 2026 goal\nSource: Published directly on this measure · October Strategy Review · Observed 13 Oct 2026");
  });

  it("keeps the source from everyone else", () => {
    expect(measureValueTitle(measure(), false)).toBe("YTD vs the 2026 goal");
  });

  it("names no source when there is no value", () => {
    expect(measureValueTitle(measure({ value: null }), true)).toBe("YTD vs the 2026 goal");
    expect(measureValueTitle(null, true)).toBeUndefined();
  });
});
