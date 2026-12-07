import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReviewSi } from "@/lib/review-model";
import { SiCard } from "./si-charter-dialog";

// A review card for an SI that retired during the month keeps its update and
// says it retired; a live SI's card says nothing about retirement.

function si(over: Partial<ReviewSi> = {}): ReviewSi {
  return {
    id: "i1",
    code: "FY27-SI-011",
    shortCode: "SI-011",
    name: "Channel unit economics",
    areaCode: "TREVPAR",
    areaName: "TRevPAR Expansion",
    lead: "Carter Achilles",
    sponsor: "Danny Bradford",
    ownerUserId: null,
    objective: null,
    kpi: null,
    goingFor: null,
    status: "ON_TRACK",
    value: null,
    latestProgress: "Final November update",
    whatNext: null,
    updatedThisPeriod: true,
    updatedBy: "Carter Achilles",
    retiredOn: null,
    retiredReason: null,
    milestones: [],
    actions: [],
    asks: [],
    ...over,
  };
}

describe("SiCard and retirement", () => {
  it("marks an SI retired in the month, with the reason as its tooltip, and keeps the update", () => {
    const html = renderToStaticMarkup(<SiCard si={si({ retiredOn: "2026-11-24", retiredReason: "No successor in the post-board charters" })} />);
    expect(html).toContain('data-retired="2026-11-24"');
    expect(html).toContain("Retired 24 Nov 2026");
    expect(html).toContain('title="No successor in the post-board charters"');
    expect(html).toContain("Final November update");
  });

  it("says nothing about retirement for a live SI", () => {
    const html = renderToStaticMarkup(<SiCard si={si()} />);
    expect(html).not.toContain("data-retired");
    expect(html).not.toContain("Retired");
  });

  it("names the SI without its code: the card sits under its pillar already", () => {
    const html = renderToStaticMarkup(<SiCard si={si()} />);
    expect(html).toContain("Channel unit economics");
    expect(html).not.toContain("SI-011");
  });
});
