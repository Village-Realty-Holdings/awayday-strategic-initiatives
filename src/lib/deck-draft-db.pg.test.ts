import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DeckCharter, DeckContent } from "./deck-charters";

const code = `TDECK${Date.now().toString(36).toUpperCase()}`;

// The app's client is built for Workers (WASM); tests use the Node client the CLI scripts use.
// "The active plan" is this file's own plan: the publish tests run in parallel on the same
// database and make theirs the active one.
vi.mock("@/lib/prisma", async () => {
  const { PrismaClient } = await import("../../prisma/generated/node/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.PLAN_DRAFT_TEST_DATABASE_URL }) });
  return {
    prisma: client.$extends({
      query: {
        planVersion: {
          findFirst: ({ args, query }) => query(args.where && "active" in args.where ? ({ ...args, where: { code } } as typeof args) : args),
        },
      },
    }),
  };
});
vi.mock("@/lib/storage", () => ({ putAttachment: async () => {} }));

// Deck proposals accepted into the plan draft, on a real, disposable Postgres
// with the migrations applied. Skipped unless PLAN_DRAFT_TEST_DATABASE_URL is
// set (a local container): never point it at a shared or production database.
// Test fixtures only: neutral codes, not business data.
const url = process.env.PLAN_DRAFT_TEST_DATABASE_URL;

describe.skipIf(!url)("deck proposals into the draft on real Postgres", () => {
  let deckDb: typeof import("./deck-draft-db");
  let review: typeof import("./deck-extraction");
  let drafts: typeof import("./plan-draft-db");
  let step: typeof import("./deck-draft-step");
  let db: import("../../prisma/generated/node/client").PrismaClient;
  const admin = { id: "u-admin", name: "Ada Admin", role: "admin" };
  let planId = "";
  let draftId = "";
  let deckId = "";
  const si = (n: number) => `${code}-SI-00${n}`;

  const charter = (slide: number, name: string, over: Partial<DeckCharter> = {}): DeckCharter => ({
    slide, section: "Alpha Growth", title: name, name, hotThree: false, aopObjective: null, eltSponsor: "Sam Sponsor", siLead: "Lee Lead", status: null, statusText: null, objective: "An objective.", metric: "A metric", baseline: "10", target: "20", ebitdaValue: null, investmentCost: null,
    risks: [], dependencies: [], milestones: [], notes: null, ...over,
  });
  const content: DeckContent = {
    parser: "t",
    slideCount: 9,
    pillars: [],
    problems: [],
    charters: [
      charter(4, "Widget coaching", { target: "25", baseline: "12", metric: "Better metric" }),
      charter(6, "Joined up gadgets", { notes: "Merged with the Gadget program charter." }),
    ],
  };
  const newDeck = async (over: object = {}) =>
    (
      await db.deckExtraction.create({
        data: { fileName: "261124 Test deck v3.pptx", contentHash: "h", size: 1, parser: "t", planCode: code, content: content as object, mapping: { 4: si(1), 6: "new" }, ...over },
      })
    ).id;
  const items = async (id = deckId) => new Map((await db.deckExtractionItem.findMany({ where: { extractionId: id }, orderBy: { order: "asc" } })).map((i) => [i.key, i]));
  const state = async () => (await drafts.loadDraft(db as never, draftId))!.state;
  const edit = (key: string, field: string, before: unknown, after: unknown) => drafts.addDraftChanges(admin, draftId, [{ entity: "INITIATIVE", key, field, before, after, expectedBefore: before }], { source: "MANUAL" });

  beforeAll(async () => {
    deckDb = await import("./deck-draft-db");
    review = await import("./deck-extraction");
    drafts = await import("./plan-draft-db");
    step = await import("./deck-draft-step");
    const baseline = await import("./plan-baseline");
    db = (await import("@/lib/prisma")).prisma as unknown as typeof db;
    await db.setting.upsert({ where: { key: drafts.PLAN_DRAFT_SETTING_KEY }, create: { key: drafts.PLAN_DRAFT_SETTING_KEY, value: "on" }, update: { value: "on" } });
    const plan = await db.planVersion.create({ data: { code, title: "Test plan" } });
    planId = plan.id;
    const area = await db.strategicArea.create({ data: { planVersionId: plan.id, kind: "VALUE_DRIVER", code: "ALPHA", name: "Alpha Growth", goal: "Alpha goal", owner: "Owen Owner", order: 1 } });
    for (const [n, name] of [[1, "Widget coaching"], [2, "Gadget program"], [3, "Plain old thing"], [4, "Another old thing"]] as const) {
      await db.initiative.create({
        data: {
          code: si(n), name, value: 3, lift: 3, quadrant: "QUICK_WIN", planVersionId: plan.id, strategicAreaId: area.id, cimDriver: "ALPHA", sourceManaged: true, sourceKey: `alpha:si-${n}`,
          teamLead: "Lee Lead", secondaryLead: "Sam Sponsor", valueWhenComplete: "An objective.", quantMetric: "A metric", quantTarget: "20", baseline: "10",
        },
      });
    }
    const t = async <T = unknown>(f: (tx: never) => Promise<T>): Promise<T> => {
      // Serializable, as the script runs it; the other real-Postgres files' serializable publishes can fail it with a false write conflict: retried.
      const { isWriteConflict } = await import("./plan-draft-db");
      for (let attempt = 1; ; attempt++) {
        try {
          return await db.$transaction((tx) => f(tx as never), { isolationLevel: "Serializable", timeout: 60_000 });
        } catch (e) {
          if (!isWriteConflict(e) || attempt >= 5) throw e;
        }
      }
    };
    const dry = baseline.planBaseline(await baseline.loadBaselineState(db as never, code), new Date());
    if (dry.kind !== "create") throw new Error("fixture");
    draftId = ((await t((tx) => baseline.writeBaseline(tx, code, dry.hash.slice(0, 12), new Date(), "Test"))) as { draftId: string }).draftId;
    deckId = await newDeck();
    expect(await review.refreshDeckItems(deckId, admin)).toMatchObject({ ok: true });
  });

  afterAll(async () => {
    if (!db) return;
    await db.deckExtraction.deleteMany({ where: { planCode: code } });
    await db.planChange.deleteMany({ where: { draftId } });
    await db.planDraft.deleteMany({ where: { id: draftId } });
    await db.planRelease.deleteMany({ where: { planVersionId: planId } });
    await db.initiative.deleteMany({ where: { planVersionId: planId } });
    await db.strategicArea.deleteMany({ where: { planVersionId: planId } });
    await db.planVersion.deleteMany({ where: { id: planId } });
    await db.$disconnect();
  });

  it("compares an upload with the draft: proposals, a note's retirement and SIs not in the deck", async () => {
    const all = [...(await items()).values()];
    expect(all.filter((i) => i.status !== "MATCH").map((i) => `${i.status} ${i.key}`).sort()).toEqual(
      [`DIFF ${si(1)}:quantMetric`, `DIFF ${si(1)}:quantTarget`, `DIFF ${si(1)}:baseline`, "NEW create:slide6", `RETIRE retire:${si(2)}`, `MISSING missing:${si(3)}`, `MISSING missing:${si(4)}`].sort(),
    );
    // Computing proposals changes nothing: no draft change, the deck still a plain review.
    expect(await db.planChange.count({ where: { draftId } })).toBe(0);
    expect(await db.deckExtraction.findUniqueOrThrow({ where: { id: deckId } })).toMatchObject({ status: "DRAFT", draftId: null });
  });

  it("refuses a non-admin, and refuses to apply or approve live while the draft is on", async () => {
    const editor = { ...admin, role: "editor" };
    expect(await deckDb.acceptDeckItems(editor, { id: deckId, keys: [`${si(1)}:quantTarget`] })).toMatchObject({ ok: false, status: 403 });
    expect(await deckDb.rejectDeckItems(editor, { id: deckId, keys: [`${si(1)}:quantTarget`], decision: "REJECT" })).toMatchObject({ ok: false, status: 403 });
    expect(await deckDb.mapDeckSlide(editor, { id: deckId, slide: 6, code: si(3) })).toMatchObject({ ok: false, status: 403 });
    expect(await review.applyDeck(admin, deckId)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/plan draft is on/) });
    expect(await review.decideDeckItems(admin, { id: deckId, keys: [`${si(1)}:quantTarget`], decision: "APPROVE" })).toMatchObject({ ok: false, status: 409 });
    expect(await db.planChange.count({ where: { draftId } })).toBe(0);
  });

  it("accepts a proposal as a draft change with its deck, item and slide, audited, and leaves live alone", async () => {
    const r = await deckDb.acceptDeckItems(admin, { id: deckId, keys: [`${si(1)}:quantTarget`] });
    expect(r.ok ? r : r.error).toMatchObject({ ok: true, accepted: 1 });
    const change = await db.planChange.findFirstOrThrow({ where: { draftId } });
    expect(change).toMatchObject({ source: "DECK", entity: "INITIATIVE", targetKey: si(1), field: "quantTarget", before: "20", after: "25", batchId: null, deckExtractionId: deckId, deckItemKey: `${si(1)}:quantTarget`, deckSlide: 4, createdBy: "Ada Admin" });
    expect((await items()).get(`${si(1)}:quantTarget`)).toMatchObject({ status: "DIFF", decision: "APPROVE", decidedBy: "Ada Admin", changeId: change.id });
    expect(await db.deckExtraction.findUniqueOrThrow({ where: { id: deckId } })).toMatchObject({ status: "IN_DRAFT", draftId });
    expect((await state()).sis[si(1)].fields.quantTarget).toBe("25");
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si(1) } })).quantTarget).toBe("20");
    expect(await db.auditLog.count({ where: { entity: "DeckExtraction", entityId: deckId, action: "UPDATE" } })).toBe(1);
    // Twice is refused.
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [`${si(1)}:quantTarget`] })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/already in the draft/) });
  });

  it("refuses a proposal whose draft value moved, writing nothing, until it is compared again", async () => {
    expect((await edit(si(1), "baseline", "10", "11")).ok).toBe(true);
    const before = await db.planChange.count({ where: { draftId } });
    // Both in one batch: the one that moved refuses the other too.
    const r = await deckDb.acceptDeckItems(admin, { id: deckId, keys: [`${si(1)}:quantMetric`, `${si(1)}:baseline`] });
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(deckDb.STALE) });
    expect(await db.planChange.count({ where: { draftId } })).toBe(before);
    expect((await items()).get(`${si(1)}:quantMetric`)).toMatchObject({ decision: null, changeId: null });

    expect((await deckDb.refreshDeckDraft(admin, deckId)).ok).toBe(true);
    expect((await items()).get(`${si(1)}:baseline`)).toMatchObject({ current: "11", incoming: "12", decision: null });
    // The accepted one is still listed as accepted.
    expect((await items()).get(`${si(1)}:quantTarget`)).toMatchObject({ decision: "APPROVE" });
  });

  it("accepts all of an SI's proposals as one batch, and refuses two people accepting the same one", async () => {
    const keys = [`${si(1)}:quantMetric`, `${si(1)}:baseline`];
    const results = await Promise.all([deckDb.acceptDeckItems(admin, { id: deckId, keys }), deckDb.acceptDeckItems(admin, { id: deckId, keys })]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const changes = await db.planChange.findMany({ where: { draftId, deckItemKey: { in: keys } }, orderBy: { seq: "asc" } });
    expect(changes.map((c) => c.deckItemKey)).toEqual(keys);
    expect(changes[0].batchId).toBeTruthy();
    expect(changes[0].batchId).toBe(changes[1].batchId);
  });

  it("shows an undone change on its item, and the item follows a redo to the new copy", async () => {
    const key = `${si(1)}:quantTarget`;
    const first = (await items()).get(key)!.changeId!;
    expect((await drafts.undoDraftChanges(admin, draftId, [first])).ok).toBe(true);
    const deck = { id: deckId, planCode: code, status: "IN_DRAFT" };
    expect((await deckDb.loadDeckDraftView(deck))?.changes[first]).toBe("undone");

    const redo = await drafts.redoDraftChange(admin, draftId, first);
    const copy = redo.ok ? redo.ids[0] : "";
    expect((await items()).get(key)).toMatchObject({ changeId: copy, decision: "APPROVE" });
    expect((await deckDb.loadDeckDraftView(deck))?.changes[copy]).toBe("active");

    // Undone from the deck page it is a proposal again, still pointing at what was undone; and can be accepted again.
    expect(await deckDb.undoDeckItem(admin, { id: deckId, key })).toMatchObject({ ok: true, undone: 1 });
    expect((await items()).get(key)).toMatchObject({ status: "DIFF", current: "20", decision: null, changeId: copy });
    // A redo follows from there too, and a recompute keeps it.
    const again = await drafts.redoDraftChange(admin, draftId, copy);
    const copy2 = again.ok ? again.ids[0] : "";
    expect((await deckDb.refreshDeckDraft(admin, deckId)).ok).toBe(true);
    expect((await items()).get(key)).toMatchObject({ changeId: copy2, decision: "APPROVE" });
  });

  it("creates a new SI in the draft, maps its slide to it, and makes it new again with a fresh code when undone", async () => {
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: ["create:slide6"] })).toMatchObject({ ok: true });
    expect((await state()).sis[si(5)].fields).toMatchObject({ name: "Joined up gadgets", strategicArea: "ALPHA" });
    expect((await db.deckExtraction.findUniqueOrThrow({ where: { id: deckId } })).mapping).toMatchObject({ 6: si(5) });
    expect((await items()).get("create:slide6")).toMatchObject({ status: "NEW", decision: "APPROVE" });
    // Its code is in the note's suggested reason now; and the slide can't be pointed elsewhere under it.
    expect((await items()).get(`retire:${si(2)}`)?.evidence).toMatchObject({ reason: `Merged into ${si(5)} Joined up gadgets (deck slide 6).` });
    expect(await deckDb.mapDeckSlide(admin, { id: deckId, slide: 6, code: si(3) })).toMatchObject({ ok: false, status: 409 });
    expect(await deckDb.undoDeckItem(admin, { id: deckId, key: "create:slide6" })).toMatchObject({ ok: true });
    expect((await items()).get("create:slide6")?.target).toContain(si(6));
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: ["create:slide6"] })).toMatchObject({ ok: true });
    expect((await state()).sis[si(6)].fields.name).toBe("Joined up gadgets");
  });

  it("retires only with a reason, quoting the note, on the deck's date", async () => {
    const key = `retire:${si(2)}`;
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [key] })).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/reason/) });
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [key], retirement: { reason: "Merged", effectiveDate: "2026-02-31" } })).toMatchObject({ ok: false, status: 400 });
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [key], retirement: { reason: "Merged into Joined up gadgets." } })).toMatchObject({ ok: true });
    expect(await db.planChange.findFirstOrThrow({ where: { draftId, deckItemKey: key } })).toMatchObject({ field: "retire", after: { retiredAt: "2026-11-24", retiredReason: "Merged into Joined up gadgets." }, deckSlide: 6, note: "Slide 6 note: “Merged with the Gadget program charter.”" });
    expect((await state()).sis[si(2)].retiredAt).toBe("2026-11-24");
    expect((await db.initiative.findUniqueOrThrow({ where: { code: si(2) } })).retiredAt).toBeNull();
  });

  it("keeps a missing SI by marking it only, retires another with a reason and a note, and refuses a slide without one", async () => {
    const before = await db.planChange.count({ where: { draftId } });
    expect(await review.decideDeckItems(admin, { id: deckId, keys: [`missing:${si(3)}`], decision: "REJECT" })).toMatchObject({ ok: true, decided: 1 });
    expect((await items()).get(`missing:${si(3)}`)).toMatchObject({ decision: "REJECT", changeId: null });
    expect(await db.planChange.count({ where: { draftId } })).toBe(before);
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [`missing:${si(3)}`], retirement: { reason: "x" } })).toMatchObject({ ok: false, status: 409 });

    const key = `missing:${si(4)}`;
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [key], retirement: { reason: "Dropped", noteSlide: 4 } })).toMatchObject({ ok: false, status: 400 });
    expect(await deckDb.acceptDeckItems(admin, { id: deckId, keys: [key], retirement: { reason: "Dropped", effectiveDate: "2026-12-01", noteSlide: 6 } })).toMatchObject({ ok: true });
    expect(await db.planChange.findFirstOrThrow({ where: { draftId, deckItemKey: key } })).toMatchObject({ after: { retiredAt: "2026-12-01", retiredReason: "Dropped" }, deckSlide: 6 });
    // Accepted, it can't be rejected: undo it.
    expect(await deckDb.rejectDeckItems(admin, { id: deckId, keys: [key], decision: "REJECT" })).toMatchObject({ ok: false, status: 409 });
  });

  it("maps a missing SI to a slide, so it is compared instead of missing", async () => {
    const id = await newDeck({ mapping: { 4: "new", 6: "new" } });
    expect((await review.refreshDeckItems(id, admin)).ok).toBe(true);
    expect([...(await items(id)).keys()]).toContain(`missing:${si(1)}`);
    expect(await review.setDeckMapping(admin, { id, slide: "4", code: `${code}-SI-999` })).toMatchObject({ ok: false, status: 400 });
    expect(await review.setDeckMapping(admin, { id, slide: "4", code: si(1) })).toMatchObject({ ok: true });
    const after = await items(id);
    expect(after.has(`missing:${si(1)}`)).toBe(false);
    expect(after.get(`${si(1)}:quantTarget`)).toMatchObject({ status: "MATCH" });
    await db.deckExtraction.delete({ where: { id } });
  });

  it("moves an open deck into the draft with the data step, and puts it back exactly", async () => {
    await db.deckExtraction.updateMany({ where: { id: deckId }, data: { status: "DISCARDED" } });
    const id = await newDeck({ mapping: { 4: "new", 6: "new" } });
    await db.deckExtractionItem.create({ data: { extractionId: id, key: "create:slide4", order: 0, slide: 4, subject: "New: Widget coaching", target: "x", field: "create", incoming: "old text", status: "NEW", decision: "REJECT", decidedBy: "Ada" } });
    const input = { planCode: code, revision: "v3", remaps: [{ slide: 4, charter: "Widget coaching", from: "new", code: si(1), si: "Widget coaching" }], by: "Test" };
    const t = async <T>(f: (tx: never) => Promise<T>): Promise<T> => {
      // Serializable, as the script runs it; the other real-Postgres files' serializable publishes can fail it with a false write conflict: retried.
      const { isWriteConflict } = await import("./plan-draft-db");
      for (let attempt = 1; ; attempt++) {
        try {
          return await db.$transaction((tx) => f(tx as never), { isolationLevel: "Serializable", timeout: 60_000 });
        } catch (e) {
          if (!isWriteConflict(e) || attempt >= 5) throw e;
        }
      }
    };
    const read = async () => ({ deck: await db.deckExtraction.findUniqueOrThrow({ where: { id }, select: { status: true, draftId: true, mapping: true } }), items: await db.deckExtractionItem.findMany({ where: { extractionId: id }, orderBy: { id: "asc" } }) });
    const before = await read();

    expect(await t((tx) => step.planStep(tx, { ...input, remaps: [{ ...input.remaps[0], si: "Another name" }] }))).toMatchObject({ kind: "refuse", reason: expect.stringMatching(/not “Another name”/) });
    const dry = await t((tx) => step.planStep(tx, input));
    if (dry.kind !== "write") throw new Error("plan");
    expect(step.describeStep(dry, input)).toMatch(/remap: slide 4 “Widget coaching” new/);
    expect(await read()).toEqual(before);

    // The draft moved since the dry run: refused.
    expect((await edit(si(1), "name", "Widget coaching", "Widget coaching")).ok).toBe(true);
    expect((await edit(si(1), "ebitdaValue", null, "1")).ok).toBe(true);
    await expect(t((tx) => step.writeStep(tx, input, dry.hash.slice(0, 12), new Date()))).rejects.toThrow(/changed since the dry run/);
    expect(await read()).toEqual(before);

    const again = await t((tx) => step.planStep(tx, input));
    if (again.kind !== "write") throw new Error("plan");
    const record = await t((tx) => step.writeStep(tx, input, again.hash.slice(0, 12), new Date()));
    const after = await read();
    expect(after.deck).toEqual({ status: "IN_DRAFT", draftId, mapping: { 4: si(1), 6: "new" } });
    expect(after.items.some((i) => i.key === `${si(1)}:ebitdaValue` && i.status === "DIFF")).toBe(true);
    expect(await t((tx) => step.planStep(tx, input))).toMatchObject({ kind: "done" });

    // A decision made since blocks the revert; without it the deck comes back exactly.
    const stored = step.readStepRecord(JSON.parse(JSON.stringify(record)));
    if (typeof stored === "string") throw new Error(stored);
    await db.deckExtractionItem.updateMany({ where: { extractionId: id, key: `${si(1)}:ebitdaValue` }, data: { decision: "REJECT" } });
    await expect(t((tx) => step.revertStep(tx, stored))).rejects.toThrow(/changed since the step/);
    await db.deckExtractionItem.updateMany({ where: { extractionId: id, key: `${si(1)}:ebitdaValue` }, data: { decision: null } });
    await t((tx) => step.revertStep(tx, stored));
    expect(await read()).toEqual(before);
    expect(step.readStepRecord({ version: 1, set: "other" })).toMatch(/not a version 1/);
  });
});

describe("the setting", () => {
  it("leaves the deck review on live while it is off, or the plan has no draft", async () => {
    const { deckDraft } = await import("./deck-draft-db");
    const tx = (value: string | null, draft: object | null) => ({ setting: { findUnique: async () => (value ? { value } : null) }, planVersion: { findFirst: async () => ({ id: "p", code: "P", title: "P" }) }, planDraft: { findUnique: async () => draft } }) as never;
    expect(await deckDraft(tx(null, { id: "d" }))).toBeNull();
    expect(await deckDraft(tx("off", { id: "d" }))).toBeNull();
    expect(await deckDraft(tx("on", null))).toBeNull();
    expect(await deckDraft(tx("on", { id: "d" }))).toMatchObject({ draftId: "d" });
  });
});
