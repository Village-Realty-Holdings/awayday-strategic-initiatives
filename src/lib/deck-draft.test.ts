import { describe, expect, it } from "vitest";
import type { ImportSnapshot } from "./charter-import-plan";
import type { DeckCharter, DeckContent, DeckMapping } from "./deck-charters";
import { askableGaps, draftValueHash, effectiveMapping, fillsOf, isAiKey, isProposal, isWaiting, itemToken, mergeItems, planDeckDraft, proposalState, retirementSentences, sameProposal, targetOf, type AiFill, type ItemChange, type ItemRow, type Proposal } from "./deck-draft";
import { applyChange, validateChange } from "./plan-draft";

// Test fixtures only: neutral codes and names, not business data.
const tables = () => ({ risks: [], dependencies: [], milestones: [{ title: "First value", owner: "Lee Lead", dueAt: "2027-03-31" }] });
const fields = (name: string, area: string) => ({ name, strategicArea: area, teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: "An objective.", quantMetric: "A metric", quantTarget: "10", baseline: "5", ebitdaValue: null, investmentCost: null, status: "ON_TRACK" });
const si = (name: string, area: string, sourceKey: string) => ({ fields: fields(name, area), tables: tables(), sourceKey, retiredAt: null as string | null, retiredReason: null as string | null });
const state = (): ImportSnapshot => ({
  version: 2,
  sis: {
    "TEST-SI-001": si("Widget coaching", "ALPHA", "alpha:one"),
    "TEST-SI-002": si("Gadget program / gadget talent", "ALPHA", "alpha:two"),
    "TEST-SI-003": si("Culture", "ALPHA", "alpha:three"),
    "TEST-SI-004": si("Channel Gizmo Economics", "BETA", "beta:four"),
    "TEST-SI-005": si("Plain old thing", "BETA", "beta:five"),
  },
  areas: {
    ALPHA: { kind: "VALUE_DRIVER", name: "Alpha Growth", goal: "Grow.", kpiName: "Units", kpiTarget: "100", owner: "Ola Owner", order: 1 },
    BETA: { kind: "ENABLER", name: "Beta Systems", goal: "Enable.", kpiName: "Score", kpiTarget: "4", owner: "Bo Owner", order: 2 },
  },
  kpis: { "TEST:ALPHA": { name: "Reviewed units", target: "Reviewed 90" }, "TEST:BETA": { name: "Reviewed score", target: "Reviewed 4" } },
});
const charter = (slide: number, name: string, section: string, over: Partial<DeckCharter> = {}): DeckCharter => ({
  slide, section, title: name, name, hotThree: false, aopObjective: null, eltSponsor: "Sam Sponsor", siLead: "Lee Lead", status: null, statusText: null, objective: "An objective.", metric: "A metric", baseline: "5", target: "10", ebitdaValue: null, investmentCost: null,
  risks: [], dependencies: [], milestones: [{ title: "First value", owner: "Lee Lead", due: "2027-03-31" }], notes: null, ...over,
});
const deck = (charters: DeckCharter[], pillars: DeckContent["pillars"] = []): DeckContent => ({ parser: "t", slideCount: 9, pillars, charters, problems: [] });
const NOTE = "Merges two old charters: Gadget program and Culture. Gizmo economics (H2) is retired. Confirm the Plain old thing owner.";
const plan = (d: DeckContent, mapping: DeckMapping, opts: Partial<Parameters<typeof planDeckDraft>[0]> = {}) =>
  planDeckDraft({ deck: d, mapping, state: state(), plan: { code: "TEST", title: "Test plan" }, reservedCodes: [], createdFromDeck: new Set(), skipSlides: new Set(), source: { name: "261124 v3.pptx", revision: "v3", deckDate: "2026-11-24", reviewedBy: "Ada" }, ...opts });
const by = (items: Proposal[]) => new Map(items.map((i) => [i.key, i]));

describe("the deck compared with the draft", () => {
  it("proposes only what differs from the draft, each with the change accepting it makes", () => {
    const items = by(plan(deck([charter(4, "Widget coaching", "Alpha Growth", { target: "12", status: "Off track", milestones: [] })]), { 4: "TEST-SI-001" }).items);
    const open = [...items.values()].filter((i) => isProposal(i.status) && i.slide === 4);
    expect(open.map((i) => i.key)).toEqual(["TEST-SI-001:quantTarget", "TEST-SI-001:milestones"]);
    expect(items.get("TEST-SI-001:quantTarget")).toMatchObject({ current: "10", incoming: "12", change: { entity: "INITIATIVE", key: "TEST-SI-001", field: "quantTarget", before: "10", after: "12" }, evidence: { draftValue: draftValueHash("10") } });
    expect(items.get("TEST-SI-001:milestones")?.change).toMatchObject({ before: tables().milestones, after: [] });
    expect(items.get("TEST-SI-001:name")?.status).toBe("MATCH");
    // SI status isn't in the draft: the deck's is never proposed.
    expect(items.has("TEST-SI-001:status")).toBe(false);
    for (const i of open) {
      expect(validateChange(i.change!)).toBeNull();
      expect(applyChange(state(), i.change!)).toBeNull();
    }
  });

  it("proposes a pillar's values, and the measure's target only where the deck's pillar gives one", () => {
    const pillar = { slide: 2, name: "Alpha Growth", elt: "Ola Owner", leads: [], deliverValue: "120", deliverText: null, objective: "Grow faster." };
    const items = by(plan(deck([charter(4, "Widget coaching", "Alpha Growth")], [pillar]), { 4: "TEST-SI-001" }).items);
    expect([...items.keys()].filter((k) => /^(area|kpi):/.test(k))).toEqual(["area:ALPHA:goal", "area:ALPHA:kpiTarget", "kpi:TEST:ALPHA:target"]);
    expect(items.get("area:ALPHA:goal")?.change).toEqual({ entity: "AREA", key: "ALPHA", field: "goal", before: "Grow.", after: "Grow faster." });
    expect(items.get("kpi:TEST:ALPHA:target")).toMatchObject({ slide: 2, change: { entity: "KPI", key: "TEST:ALPHA", field: "target", before: "Reviewed 90", after: "120" } });
  });

  it("makes a new SI one create change with a code no one has had, and refuses a source key that is taken", () => {
    const d = deck([charter(6, "Brand new idea", "Alpha Growth"), charter(7, "Other idea", "Alpha Growth")]);
    const items = by(plan(d, { 6: "new", 7: "new" }, { reservedCodes: ["TEST-SI-008"] }).items);
    expect(items.get("create:slide6")).toMatchObject({ status: "NEW", change: { field: "create", key: "TEST-SI-009", before: null, after: { sourceKey: "alpha:brand-new-idea" } } });
    expect(items.get("create:slide7")?.change?.key).toBe("TEST-SI-010");
    expect(applyChange(state(), items.get("create:slide6")!.change!)).toBeNull();
    const taken = state();
    taken.sis["TEST-SI-001"].sourceKey = "alpha:brand-new-idea";
    expect(by(plan(d, { 6: "new", 7: "new" }, { state: taken }).items).get("create:slide6")?.problem).toMatch(/already belongs to TEST-SI-001/);
    // A rejected one stays listed, with nothing to accept and no code.
    const skipped = by(plan(d, { 6: "new", 7: "new" }, { skipSlides: new Set([6]) }).items);
    expect(skipped.get("create:slide6")).toMatchObject({ status: "NEW", change: null });
    expect(skipped.get("create:slide7")?.change?.key).toBe("TEST-SI-006");
  });

  it("brings back an SI the draft retired when a slide updates it", () => {
    const s = state();
    s.sis["TEST-SI-001"].retiredAt = "2026-11-01";
    s.sis["TEST-SI-001"].retiredReason = "Done";
    const item = by(plan(deck([charter(4, "Widget coaching", "Alpha Growth")]), { 4: "TEST-SI-001" }, { state: s }).items).get("TEST-SI-001:retiredAt");
    expect(item?.change).toEqual({ entity: "INITIATIVE", key: "TEST-SI-001", field: "unretire", before: { retiredAt: "2026-11-01", retiredReason: "Done" }, after: null });
    // Its values can't be accepted without that; an active SI's can.
    const d = deck([charter(4, "Widget coaching", "Alpha Growth", { target: "12" })]);
    expect(by(plan(d, { 4: "TEST-SI-001" }, { state: s }).items).get("TEST-SI-001:quantTarget")).toMatchObject({ problem: expect.stringMatching(/retired in the draft/), unlessWith: "TEST-SI-001:retiredAt" });
    expect(by(plan(d, { 4: "TEST-SI-001" }).items).get("TEST-SI-001:quantTarget")?.problem).toBeUndefined();
  });
});

describe("retirements and SIs not in the deck", () => {
  const d = deck([charter(4, "Widget coaching", "Alpha Growth"), charter(6, "Joined up gadgets", "Alpha Growth", { notes: NOTE })]);

  it("reads only the sentences that say retired or merged", () => {
    expect(retirementSentences(NOTE)).toEqual(["Merges two old charters: Gadget program and Culture.", "Gizmo economics (H2) is retired."]);
    expect(retirementSentences("Split from Gadget program. Renamed.")).toEqual([]);
    expect(retirementSentences(null)).toEqual([]);
  });

  it("suggests an SI in the charter's own pillar the note names in full, quoting the note; everything else is MISSING and untouched", () => {
    const { items, built } = plan(d, { 4: "TEST-SI-001", 6: "new" });
    const map = by(items);
    expect(built.data.retired).toEqual([]);
    expect(items.filter((i) => i.status === "RETIRE").map((i) => [i.key, i.slide])).toEqual([["retire:TEST-SI-002", 6], ["retire:TEST-SI-003", 6]]);
    expect(map.get("retire:TEST-SI-002")).toMatchObject({ incoming: `Slide 6 note: “${NOTE}”`, change: null, evidence: { slide: 6, quote: NOTE, reason: "Merged into Joined up gadgets (deck slide 6)." } });
    expect(items.filter((i) => i.status === "MISSING").map((i) => i.key)).toEqual(["missing:TEST-SI-004", "missing:TEST-SI-005"]);
    // Another pillar's SI is never suggested; the note is only pointed at.
    expect(map.get("missing:TEST-SI-004")?.incoming).toMatch(/Slide 6 note: .* This may mean TEST-SI-004; confirm with its owner\./);
    expect(map.get("missing:TEST-SI-004")?.change).toBeNull();
    expect(items.some((i) => i.key === "retire:TEST-SI-001" || i.key === "missing:TEST-SI-001")).toBe(false);
  });

  it("names the code in the suggested reason once the merged charter's SI is in the draft", () => {
    expect(by(plan(d, { 4: "TEST-SI-001", 6: "TEST-SI-003" }).items).get("retire:TEST-SI-002")?.evidence.reason).toBe("Merged into TEST-SI-003 Joined up gadgets (deck slide 6).");
  });

  it("counts an SI as in the deck when its slide is mapped but couldn't be placed, and drops a retired one", () => {
    const s = state();
    s.sis["TEST-SI-005"].retiredAt = "2026-10-01";
    const { items } = plan(deck([charter(4, "Widget coaching", "Alpha Growth", { siLead: null })]), { 4: "TEST-SI-001" }, { state: s });
    expect(items.find((i) => i.key === "unplaced:slide4")?.status).toBe("UNREADABLE");
    expect(items.filter((i) => i.status === "MISSING").map((i) => i.key)).toEqual(["missing:TEST-SI-002", "missing:TEST-SI-003", "missing:TEST-SI-004"]);
  });
});

describe("mapping and keys", () => {
  it("treats a charter whose accepted creation was undone as new again", () => {
    expect(effectiveMapping({ 1: "TEST-SI-001", 2: "TEST-SI-050", 3: "TEST-SI-051", 4: "new" }, state(), new Set(["TEST-SI-050"]))).toEqual({ 1: "TEST-SI-001", 2: "new", 3: "TEST-SI-051", 4: "new" });
  });

  it("reads each item key's draft target", () => {
    expect(targetOf("area:M&A:goal")).toEqual({ entity: "AREA", key: "M&A", field: "goal" });
    expect(targetOf("kpi:FY27:M&A:target")).toEqual({ entity: "KPI", key: "FY27:M&A", field: "target" });
    expect(targetOf("FY27-SI-001:risks")).toEqual({ entity: "INITIATIVE", key: "FY27-SI-001", field: "risks" });
    for (const key of ["create:slide3", "retire:FY27-SI-001", "missing:FY27-SI-001", "area:M&A:kind"]) expect(targetOf(key)).toBeNull();
  });
});

describe("AI fills as proposals (A-2)", () => {
  const fill = (slide: number, field: AiFill["field"], value: string, over: Partial<AiFill> = {}): AiFill => ({ slide, field, value, quote: `The slide says ${value}`, model: "m", at: "2026-12-02T00:00:00.000Z", ...over });
  const d = deck([
    charter(4, "Widget coaching", "Alpha Growth", { baseline: null, ebitdaValue: "1" }),
    charter(5, "Gadget program", "Alpha Growth", { siLead: null }),
    charter(6, "Brand new idea", "Alpha Growth", { metric: null }),
  ]);
  d.problems.push({ slide: 8, message: "Charter slide without an initiative name; skipped." });
  const mapping = { 4: "TEST-SI-001", 5: "TEST-SI-002", 6: "new" };
  const fills = [fill(4, "baseline", "7"), fill(5, "siLead", "Mel Maker"), fill(6, "metric", "Ideas"), fill(8, "name", "Nameless thing")];

  it("proposes a gap's value for the SI its slide updates, quoting the slide, and leaves the parser's rows alone but the blank it fills", () => {
    const without = plan(d, mapping).items;
    const all = plan(d, mapping, { fills }).items;
    expect(by(without).get("TEST-SI-001:baseline")).toMatchObject({ status: "DIFF", current: "5", incoming: null });
    expect(all.filter((i) => !isAiKey(i.key))).toEqual(without.filter((i) => i.key !== "TEST-SI-001:baseline"));
    const ai = by(all.filter((i) => i.origin === "AI"));
    expect([...ai.keys()]).toEqual(["ai:TEST-SI-001:baseline", "ai:TEST-SI-002:teamLead", "ai:slide6:quantMetric", "ai:slide8:name"]);
    const item = ai.get("ai:TEST-SI-001:baseline")!;
    expect(item).toMatchObject({ slide: 4, status: "DIFF", current: "5", incoming: "7", change: { entity: "INITIATIVE", key: "TEST-SI-001", field: "baseline", before: "5", after: "7", note: "AI-inferred from slide 4: “The slide says 7”" } });
    expect(item.evidence).toEqual({ draftValue: draftValueHash("5"), slide: 4, field: "baseline", value: "7", quote: "The slide says 7", model: "m", at: "2026-12-02T00:00:00.000Z" });
    expect(validateChange(item.change!)).toBeNull();
    // A charter the parser couldn't place for its blank lead still takes its lead.
    expect(all.find((i) => i.key === "unplaced:slide5")).toBeTruthy();
    expect(ai.get("ai:TEST-SI-002:teamLead")).toMatchObject({ status: "DIFF", current: "Lee Lead", incoming: "Mel Maker" });
    // A new charter's and a skipped slide's are listed, with nothing to accept.
    for (const key of ["ai:slide6:quantMetric", "ai:slide8:name"]) expect(ai.get(key)).toMatchObject({ status: "UNREADABLE", change: null, needsDecision: false });
    // Once the new SI is in the draft, its slide's fill is a proposal for it.
    expect(by(plan(d, { ...mapping, 6: "TEST-SI-003" }, { fills }).items).get("ai:TEST-SI-003:quantMetric")).toMatchObject({ status: "DIFF", incoming: "Ideas" });
  });

  it("merges gap fields only: never a field the slide gives, a status, a retirement, a create or an unstored field", () => {
    const bad = [fill(4, "target", "99"), fill(4, "status" as never, "Off track"), fill(6, "create" as never, "x"), fill(7, "baseline", "1")];
    expect(plan(d, mapping, { fills: bad }).items.some((i) => i.origin === "AI")).toBe(false);
    const asked = askableGaps(d, []);
    expect(asked.map((g) => `${g.slide}:${g.field}`)).toEqual(["4:baseline", "4:investmentCost", "5:siLead", "5:ebitdaValue", "5:investmentCost", "6:metric", "6:ebitdaValue", "6:investmentCost", "8:name"]);
    // One that has a fill is not asked again.
    expect(askableGaps(d, fills).map((g) => `${g.slide}:${g.field}`)).toEqual(["4:investmentCost", "5:ebitdaValue", "5:investmentCost", "6:ebitdaValue", "6:investmentCost"]);
  });

  it("matches what the draft already holds, refuses a retired SI's, and gives each SI one slide's fills", () => {
    expect(by(plan(d, mapping, { fills: [fill(4, "baseline", "5")] }).items).get("ai:TEST-SI-001:baseline")?.status).toBe("MATCH");
    const s = state();
    s.sis["TEST-SI-001"].retiredAt = "2026-11-01";
    expect(by(plan(d, mapping, { fills, state: s }).items).get("ai:TEST-SI-001:baseline")?.problem).toMatch(/retired in the draft/);
    const twice = deck([charter(4, "One", "Alpha Growth", { siLead: null }), charter(5, "Two", "Alpha Growth", { siLead: null })]);
    const keys = plan(twice, { 4: "TEST-SI-001", 5: "TEST-SI-001" }, { fills: [fill(4, "siLead", "Ann Able"), fill(5, "siLead", "Bob Baker")] }).items.filter((i) => i.origin === "AI").map((i) => i.key);
    expect(keys).toEqual(["ai:TEST-SI-001:teamLead", "ai:slide5:teamLead"]);
  });

  it("keeps the fills on the items across a recompute, with a rejection while the value and quote are the same", () => {
    const first = mergeItems([], plan(d, mapping, { fills }).items, []);
    expect(fillsOf(first)).toEqual(fills);
    const rejected = first.map((r) => (r.key === "ai:TEST-SI-001:baseline" ? { ...r, decision: "REJECT" as const, decidedBy: "Ada" } : r));
    const again = mergeItems(rejected, plan(d, mapping, { fills: fillsOf(rejected) }).items, []);
    expect(fillsOf(again)).toEqual(fills);
    expect(again.find((r) => r.key === "ai:TEST-SI-001:baseline")).toMatchObject({ decision: "REJECT", origin: "AI" });
    // Remapped, the fills follow their slides; the rejection was of the other SI's value.
    const moved = mergeItems(rejected, plan(d, { ...mapping, 4: "TEST-SI-003" }, { fills: fillsOf(rejected) }).items, []);
    expect(moved.find((r) => r.key === "ai:TEST-SI-003:baseline")).toMatchObject({ decision: null, incoming: "7" });
    expect(fillsOf(moved)).toEqual(fills);
    const requoted = mergeItems(rejected, plan(d, mapping, { fills: [fill(4, "baseline", "7", { quote: "Baseline 7" })] }).items, []);
    expect(requoted.find((r) => r.key === "ai:TEST-SI-001:baseline")).toMatchObject({ decision: null });
    // A parser row never counts as a fill, whatever its evidence.
    expect(fillsOf([{ origin: "PARSER", evidence: { slide: 1, field: "baseline", value: "1", quote: "1" } }])).toEqual([]);
  });

  describe("beside the slide's blank for the same slot", () => {
    const [parser, ai] = ["TEST-SI-001:baseline", "ai:TEST-SI-001:baseline"];
    const only = [fill(4, "baseline", "14 widgets")];
    const at = new Date("2026-12-02T10:00:00.000Z");
    /** The stored rows after a recompute with the draft's baseline at `value`, as readDeckInDraft works them out. */
    const compare = (previous: ItemRow[], value: string | null, changes: ItemChange[] = [], aiOn = true) => {
      const s = state();
      s.sis["TEST-SI-001"].fields.baseline = value;
      const standing = new Set(changes.filter((c) => !c.undone).map((c) => c.itemKey));
      const rejected = new Map(previous.filter((r) => r.decision === "REJECT" && !standing.has(r.key)).map((r) => [r.key, r]));
      return mergeItems(previous, plan(d, mapping, { fills: only, state: s, rejected, aiOn }).items, changes);
    };
    const open = (rows: ItemRow[]) => rows.filter((r) => (r.key === parser || r.key === ai) && isProposal(r.status) && r.decision !== "REJECT" && !r.changeId).map((r) => r.key);
    const accepted = (before: string | null, over: Partial<ItemChange> = {}): ItemChange => ({ id: "c1", seq: 1, itemKey: ai, undone: false, released: false, field: "baseline", before, after: "14 widgets", by: "Ada", at, ...over });
    const reject = (rows: ItemRow[], key: string) => rows.map((r) => (r.key === key ? { ...r, decision: "REJECT" as const, decidedBy: "Ada", decidedAt: at } : r));

    it("never proposes clearing an accepted value: a blank slot, or one that held a value, accepted and then published", () => {
      for (const before of [null, "10"]) {
        const first = compare([], before);
        expect(open(first)).toEqual([ai]);
        for (const released of [false, true]) {
          const after = compare(first, "14 widgets", [accepted(before, { released })]);
          expect(after.some((r) => r.key === parser && isProposal(r.status))).toBe(false);
          expect(after.find((r) => r.key === ai)).toMatchObject({ decision: "APPROVE", changeId: "c1" });
          expect(compare(after, "14 widgets", [accepted(before, { released })]).map((r) => r.key)).toEqual(after.map((r) => r.key));
        }
        // With AI off it is still in the draft, so still not cleared.
        expect(compare(first, "14 widgets", [accepted(before)], false).some((r) => r.key === parser && isProposal(r.status))).toBe(false);
        // Undone, it is open again; moved on by hand, too. The blank stays out of the way.
        expect(compare(first, before, [accepted(before, { undone: true })]).filter((r) => isProposal(r.status) && (r.key === parser || r.key === ai)).map((r) => r.key)).toEqual([ai]);
        expect(open(compare(first, "15 by hand", [accepted(before)]))).toEqual([ai]);
      }
    });

    it("proposes the blank as before once the fill is rejected, until that rejection lapses or is cleared", () => {
      const rejected = reject(compare([], "10"), ai);
      const after = compare(rejected, "10");
      expect(open(after)).toEqual([parser]);
      expect(after.find((r) => r.key === parser)).toEqual(mergeItems([], plan(d, mapping, { state: (() => { const s = state(); s.sis["TEST-SI-001"].fields.baseline = "10"; return s; })() }).items, []).find((r) => r.key === parser));
      expect(after.find((r) => r.key === ai)).toMatchObject({ decision: "REJECT" });
      expect(open(compare(after, "10"))).toEqual([parser]);
      // Set to the fill's value by hand: that isn't cleared either.
      expect(open(compare(after, "14 widgets"))).toEqual([]);
      // The draft moved, so the rejection was of another proposal.
      expect(open(compare(after, "11"))).toEqual([ai]);
      expect(open(compare(after.map((r) => ({ ...r, decision: null })), "10"))).toEqual([ai]);
      // Rejected and later redone elsewhere: its change stands, so the rejection doesn't count.
      expect(open(compare(rejected, "10", [accepted("10")]))).toEqual([ai]);
    });

    it("keeps a blank a person rejected, and one they accepted before the fill, where they were", () => {
      const s = compare([], "10", [], false);
      expect(open(s)).toEqual([parser, ai]);
      const kept = compare(reject(s, parser), "10");
      expect(open(kept)).toEqual([ai]);
      expect(kept.find((r) => r.key === parser)).toMatchObject({ decision: "REJECT", decidedBy: "Ada" });
      const cleared: ItemChange = { id: "c0", seq: 0, itemKey: parser, undone: false, released: false, field: "baseline", before: "10", after: null, by: "Ada", at };
      const both = compare(compare(s, null, [cleared]), "14 widgets", [cleared, accepted(null)]);
      expect(both.filter((r) => r.key === parser || r.key === ai).map((r) => [r.key, r.decision, r.changeId])).toEqual([[ai, "APPROVE", "c1"], [parser, "APPROVE", "c0"]]);
    });

    it("with AI off, proposes the blank as without the fill, which is hidden then", () => {
      expect(open(compare([], "10", [], false))).toContain(parser);
    });
  });

  it("covers the target, slide and quote in an AI item's token", () => {
    const row = mergeItems([], plan(d, mapping, { fills }).items, []).find((r) => r.key === "ai:TEST-SI-001:baseline")!;
    const token = itemToken(row);
    for (const over of [{ origin: "PARSER" }, { target: "elsewhere" }, { incoming: "8" }, { current: "6" }, { evidence: { ...row.evidence!, quote: "Other words" } }, { evidence: { ...row.evidence!, slide: 5 } }]) expect(itemToken({ ...row, ...over })).not.toBe(token);
    expect(sameProposal(row, { ...row, evidence: { ...row.evidence!, quote: "Other words" } })).toBe(false);
  });

  it("calls an AI item or a new SI stale when its target moved, so comparing again is what is asked for", () => {
    const row = mergeItems([], plan(d, mapping, { fills }).items, []).find((r) => r.key === "ai:TEST-SI-001:baseline")!;
    const create = { ...row, origin: undefined, key: "create:slide6", status: "NEW", target: "New initiative TEST-SI-009 under Alpha" };
    for (const r of [row, create]) {
      expect(sameProposal(r, { ...r })).toBe(true);
      expect(sameProposal(r, { ...r, target: "Renamed › elsewhere" })).toBe(false);
      // Stored cut at 500 characters, it is still the same.
      expect(sameProposal({ ...r, target: "x".repeat(500) }, { ...r, target: "x".repeat(600) })).toBe(true);
    }
    expect(sameProposal({ ...row, origin: undefined }, { ...row, origin: undefined, target: "Renamed › elsewhere" })).toBe(true);
  });
});

describe("keeping decisions across a recompute", () => {
  const fresh = (over: Partial<Proposal> = {}): Proposal => ({ key: "K:name", slide: 4, subject: "K", target: "K › name", field: "name", current: "a", incoming: "b", status: "DIFF", needsDecision: true, change: null, evidence: { draftValue: draftValueHash("a") }, ...over });
  const row = (over: Partial<ItemRow> = {}): ItemRow => ({ key: "K:name", slide: 4, subject: "K", target: "K › name", field: "name", current: "a", incoming: "b", status: "DIFF", decision: null, decidedBy: null, decidedAt: null, changeId: null, evidence: { draftValue: draftValueHash("a") }, ...over });
  const at = new Date("2026-12-01T10:00:00.000Z");
  const change = (over: Partial<ItemChange> = {}): ItemChange => ({ id: "c1", seq: 1, itemKey: "K:name", undone: false, released: false, field: "name", before: "a", after: "b", by: "Ada", at, ...over });
  const match = fresh({ status: "MATCH", current: "b" });
  const accepted = row({ decision: "APPROVE", decidedBy: "Ada", decidedAt: at, changeId: "c1" });

  it("keeps an accepted proposal listed while its change stands, whether the fresh row matches or is gone", () => {
    expect(mergeItems([accepted], [match], [change()])).toEqual([accepted]);
    expect(mergeItems([accepted], [], [change({ released: true })])).toEqual([accepted]);
  });

  it("makes it a proposal again when the draft moved on from it, and finds its change again when that is undone", () => {
    const moved = mergeItems([accepted], [fresh({ current: "z", evidence: { draftValue: draftValueHash("z") } })], [change()]);
    expect(moved).toMatchObject([{ status: "DIFF", current: "z", decision: null, changeId: null }]);
    expect(mergeItems(moved, [match], [change()])).toMatchObject([{ decision: "APPROVE", changeId: "c1" }]);
  });

  it("shows the accepted row as its change made it, not as a later edit (since undone) left it", () => {
    const between = row({ current: "z", evidence: { draftValue: draftValueHash("z") } });
    expect(mergeItems([between], [match], [change()])).toEqual([accepted]);
    expect(mergeItems([between], [], [change({ field: "strategicArea", before: "ALPHA", after: "BETA" })], { ALPHA: "Alpha Growth", BETA: "Beta Systems" })).toMatchObject([{ current: "Alpha Growth", incoming: "Beta Systems", decidedBy: "Ada" }]);
    // What was just accepted has no decision of its own yet: its change links it and says who.
    expect(mergeItems([row()], [match], [change()])).toEqual([accepted]);
    expect(mergeItems([row({ field: "retire", current: "Active", incoming: "Slide 6 note" })], [], [change({ field: "retire", before: { retiredAt: null, retiredReason: null }, after: { retiredAt: "2026-11-24", retiredReason: "x" } })])).toMatchObject([{ current: "Active", incoming: "Slide 6 note" }]);
  });

  it("keeps an undone change on its proposal, and follows the copy a redo made", () => {
    expect(mergeItems([accepted], [fresh()], [change({ undone: true })])).toMatchObject([{ status: "DIFF", decision: null, changeId: "c1" }]);
    expect(mergeItems([row({ changeId: "c1" })], [match], [change({ undone: true }), change({ id: "c2", seq: 2 })])).toMatchObject([{ decision: "APPROVE", changeId: "c2" }]);
  });

  it("keeps a rejection made after a standing change the draft moved away from, but not one the change came after", () => {
    const moved = fresh({ current: "z", evidence: { draftValue: draftValueHash("z") } });
    const later = row({ current: "z", evidence: { draftValue: draftValueHash("z") }, decision: "REJECT", decidedBy: "Bo", decidedAt: new Date(at.getTime() + 1000) });
    expect(mergeItems([later], [moved], [change()])).toMatchObject([{ status: "DIFF", decision: "REJECT", decidedBy: "Bo", changeId: null }]);
    expect(mergeItems([later], [moved], [change({ released: true })])).toMatchObject([{ decision: "REJECT" }]);
    // A rejection from before the change (accepted again since) doesn't come back.
    expect(mergeItems([{ ...later, decidedAt: new Date(at.getTime() - 1000) }], [moved], [change()])).toMatchObject([{ decision: null }]);
    // Nor once the slide says something else.
    expect(mergeItems([later], [{ ...moved, incoming: "c" }], [change()])).toMatchObject([{ decision: null }]);
    // Back at the change's value, the change stands for it again.
    expect(mergeItems([later], [match], [change()])).toMatchObject([{ decision: "APPROVE", changeId: "c1" }]);
  });

  it("keeps a rejection while the proposal is the same, and an approval made before the draft (still to accept)", () => {
    const no = row({ decision: "REJECT", decidedBy: "Ada" });
    expect(mergeItems([no], [fresh()], [])).toMatchObject([{ decision: "REJECT", decidedBy: "Ada" }]);
    // The text is the same, but the draft's value isn't.
    expect(mergeItems([no], [fresh({ evidence: { draftValue: draftValueHash("a ") } })], [])).toMatchObject([{ decision: null }]);
    const early = row({ decision: "APPROVE", decidedBy: "Ada", evidence: null });
    expect(mergeItems([early], [fresh()], [])).toMatchObject([{ decision: "APPROVE", changeId: null }]);
    expect(mergeItems([early], [fresh({ incoming: "c" })], [])).toMatchObject([{ decision: null }]);
  });

  it("calls a row stale when its text, status or draft value moved, or it was compared with live", () => {
    expect(sameProposal(row(), fresh())).toBe(true);
    expect(sameProposal(row(), fresh({ incoming: "c" }))).toBe(false);
    expect(sameProposal(row(), fresh({ status: "MATCH" }))).toBe(false);
    expect(sameProposal(row(), fresh({ evidence: { draftValue: draftValueHash("z") } }))).toBe(false);
    expect(sameProposal(row({ evidence: null }), fresh())).toBe(false);
  });

  it("gives each item a token for what the page showed of it, and only that", () => {
    const token = itemToken(row());
    expect(itemToken(fresh())).toBe(token);
    expect(itemToken(row({ decision: "REJECT", subject: "Renamed", target: "Renamed › name" }))).toBe(token);
    for (const over of [{ key: "K:other" }, { status: "NEW" }, { current: "z" }, { incoming: "z" }, { evidence: { draftValue: draftValueHash("z") } }, { evidence: null }]) expect(itemToken(row(over))).not.toBe(token);
    // A new SI's covers the code and pillar it was shown with.
    const create = { key: "create:slide6", status: "NEW", target: "New initiative TEST-SI-009 under Alpha" };
    expect(itemToken(row(create))).not.toBe(itemToken(row({ ...create, target: "New initiative TEST-SI-010 under Alpha" })));
  });

  it("counts a proposal as waiting unless its change stands or it was rejected", () => {
    expect([proposalState(null, undefined), proposalState("APPROVE", "undone"), proposalState("APPROVE", undefined)].every(isWaiting)).toBe(true);
    expect([proposalState("APPROVE", "active"), proposalState("APPROVE", "published"), proposalState("REJECT", undefined), proposalState("REJECT", "undone")].some(isWaiting)).toBe(false);
  });
});
