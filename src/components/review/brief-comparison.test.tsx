import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BriefComparison } from "@/lib/review-brief-compare";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { BriefComparisonView } from "./brief-comparison";
import { SidebarNav } from "@/components/shell/nav";

const comparison: BriefComparison = {
  period: "2026-10",
  rows: [
    { id: "text:SUMMARY", section: "Summary", kind: "text", label: "So-whats", review: "<b>old</b>", brief: "New text.", status: "differs", sources: ["S1"], fixedSource: null, gap: null },
    { id: "figure:x", section: "Pillar MA", kind: "figure", label: "Deals · Oct", review: "1", brief: "2", status: "differs", sources: ["S2"], fixedSource: "October import", gap: "+1" },
  ],
  notes: [{ section: "Pillar MA", source: "October import", status: "differs", text: "From October import: 1 figure differs from the brief." }],
  sections: ["Summary", "Pillar MA"],
  sourceOptions: [
    { value: "S1", label: "S1 Finance pack" },
    { value: "fixed:October import", label: "October import" },
  ],
  counts: { matches: 0, differs: 2, "missing-in-review": 0, "missing-in-brief": 0 },
};

describe("BriefComparisonView", () => {
  it("shows each section with its rows, fixed-source notes, the gap and the filters", () => {
    const html = renderToStaticMarkup(<BriefComparisonView comparison={comparison} />);
    for (const label of ["Filter by section", "Filter by source", "Filter by status"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain("App data: October import");
    expect(html).toContain("From October import: 1 figure differs from the brief.");
    expect(html).toContain("+1 vs the review");
    expect(html).toContain("Stored from October import");
    expect(html).toContain("2 differs");
    // Stored and brief text is shown as text, never as markup.
    expect(html).toContain("&lt;b&gt;old&lt;/b&gt;");
  });
});

describe("navigation", () => {
  it("has no My Sources item; Resources shows to admins only", () => {
    expect(renderToStaticMarkup(<SidebarNav ai />)).not.toContain('href="/my-sources"');
    expect(renderToStaticMarkup(<SidebarNav ai />)).not.toContain('href="/resources"');
    expect(renderToStaticMarkup(<SidebarNav ai admin />)).toContain('href="/resources"');
  });
});
