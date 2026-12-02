import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeckExtraction, DeckExtractionItem } from "@/generated/prisma/client";
import type { DeckCharter, DeckContent } from "@/lib/deck-charters";
import { DraftDeckReview } from "./draft-review";

vi.mock("../actions", () => Object.fromEntries(["acceptAction", "compareAction", "decideAction", "discardAction", "fillGapsAction", "setMappingAction", "undoAction"].map((n) => [n, async () => {}])));
vi.mock("@/lib/deck-draft-db", () => ({}));

// Test fixtures only: neutral names, not business data.
const charter = { slide: 4, section: "Alpha", title: "t", name: "Widget coaching", baseline: null, notes: null, siLead: "L", eltSponsor: "S", aopObjective: "a", objective: "o", metric: "m", target: "t", ebitdaValue: "e", investmentCost: "i" } as unknown as DeckCharter;
const content = { parser: "t", slideCount: 4, pillars: [], problems: [], charters: [charter] } as DeckContent;
const item = (key: string, over: Partial<DeckExtractionItem> = {}): DeckExtractionItem => ({ id: key, extractionId: "d", key, order: 0, slide: 4, subject: "SI-1 Widget coaching", target: `Alpha › ${key}`, field: "x", current: "a", incoming: "b", status: "DIFF", decision: null, decidedBy: null, decidedAt: null, changeId: null, origin: "PARSER", evidence: { draftValue: "h" }, ...over });
const ai = (key: string, over: Partial<DeckExtractionItem> = {}) => item(key, { origin: "AI", incoming: "AI value", evidence: { draftValue: "h", slide: 4, field: "metric", value: "AI value", quote: "the slide says AI value", model: "m", at: "x" }, ...over });
const render = (items: DeckExtractionItem[], on: boolean, deck: Partial<DeckExtraction> = {}) =>
  renderToStaticMarkup(
    <DraftDeckReview
      deck={{ id: "d", fileName: "f.pptx", planCode: "P", status: "IN_DRAFT", createdAt: new Date(0), createdBy: "A", storageKey: "k", contentHash: "0123456789abcdef", parser: "t", aiRunAt: null, aiRunBy: null, ...deck, items } as DeckExtraction & { items: DeckExtractionItem[] }}
      content={content}
      mapping={{ 4: "SI-1" }}
      view={{ draftId: "x", sis: [], areas: [], changes: { c1: "active" } }}
      show={undefined}
      ai={on}
    />,
  );

describe("the deck review's AI fill", () => {
  const parsed = [item("SI-1:name"), item("SI-1:quantTarget")];

  it("shows the button, the chip, the quote and the slide, and leaves AI values out of Accept all", () => {
    const html = render([...parsed, ai("ai:SI-1:quantMetric"), ai("ai:SI-1:ebitdaValue")], true);
    expect(html).toContain("Fill gaps with AI");
    expect(html.match(/AI-inferred · slide 4/g)).toHaveLength(2);
    expect(html).toContain("“the slide says AI value”");
    expect(html).toContain("Accept all 2 here");
    const start = html.indexOf('class="px-3 pb-2"');
    const all = html.slice(start, html.indexOf("</form>", start));
    expect(all).toContain("SI-1:quantTarget");
    expect(all).not.toContain("ai:");
    // AI values only: no accept-all at all.
    expect(render([ai("ai:SI-1:quantMetric"), ai("ai:SI-1:ebitdaValue")], true)).not.toContain("Accept all");
  });

  it("with AI off, is the review as it is without AI items; one already in the draft stays listed, to undo", () => {
    const items = [...parsed, ai("ai:SI-1:quantMetric"), ai("ai:SI-1:ebitdaValue", { decision: "REJECT" })];
    expect(render(items, false, { aiRunAt: new Date(0) })).toBe(render(parsed, false));
    expect(render(items, false)).not.toMatch(/Fill gaps|AI-inferred/);
    expect(render([...parsed, ai("ai:SI-1:quantMetric", { decision: "APPROVE", changeId: "c1" })], false)).toContain("AI-inferred · slide 4");
  });

  it("offers no fill without the deck's own file, or once every gap has a value", () => {
    expect(render(parsed, true, { storageKey: null })).not.toMatch(/<button[^>]*>Fill gaps/);
    expect(render([...parsed, ai("ai:SI-1:baseline", { evidence: { draftValue: "h", slide: 4, field: "baseline", value: "v", quote: "quote" } })], true)).not.toContain("Fill gaps with AI");
  });
});
