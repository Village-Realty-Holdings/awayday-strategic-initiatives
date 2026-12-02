import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { putAttachment, type Bucket } from "@/lib/storage";
import type { Prisma } from "@/generated/prisma/client";
import { charterExportSchema } from "@/lib/charter-export";
import { planCharterImport, readyToApply, type ImportPlan, type SiField, type Table } from "@/lib/charter-import-plan";
import { applyCharterPlan, loadCharterState, Refused, type Tx } from "@/lib/charter-import-db";
import { readPptx, PptxError } from "@/lib/pptx";
import { parseSourceLink } from "@/lib/review-source-attach";
import { reviewSourceKey } from "@/lib/review-source-files";
import {
  buildDecisionsFrom,
  buildDeckExport,
  deckLabels,
  importerDecisions,
  NEW_SI,
  onlyApproved,
  readDeck,
  reviewItems,
  suggestMapping,
  earlierMappingsFrom,
  type CurrentValues,
  type DeckContent,
  type DeckMapping,
  type StoredPlan,
} from "@/lib/deck-charters";
import { deckDraft, draftStoredPlan, mapDeckSlide, refreshDeckDraft, rejectDeckItems, type MapInput } from "@/lib/deck-draft-db";
import { activeDraft, DraftRefused, planDraftEnabled } from "@/lib/plan-draft-db";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// Reviewing a charter deck in the app (Admin › Charter decks). Admins only
// (Angel, 2026-11-30): they upload the .pptx, check where each value goes,
// approve or reject each one, and apply. Nothing reaches the plan before
// Apply, and Apply writes only approved values, through the same importer the
// CLI uses (charter-import-db.ts) in one serializable transaction, with an
// ImportRun that names the deck and an audit row per write.
//
// While the `plan.draft` setting is on and the active plan has a draft (PR P5),
// the deck is compared with the draft instead, accepting a proposal adds a
// draft change (deck-draft-db.ts), and Apply refuses: the draft is published
// instead. With the setting off, everything below works as it did.
// ---------------------------------------------------------------------------

export const DECK_MAX_BYTES = 25 * 1024 * 1024;
export const DECK_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const FORBIDDEN = "Only admins can review charter decks.";
const IN_DRAFT = "This deck's proposals are in the plan draft.";
const NO_LIVE_APPLY = "The plan draft is on: accept the deck's proposals into the draft, then publish it. Nothing was written.";
const NO_DRAFT_YET = "The plan draft is on, but the active plan has no draft yet (engineering runs its version 1 backfill first), so this deck can't be applied here or accepted into a draft. Nothing was written.";
/** Why a deck can't be applied live while the setting is on: its proposals go into the draft, when the active plan has one. */
const noLiveApply = async (db: Tx) => ((await activeDraft(db)) ? NO_LIVE_APPLY : NO_DRAFT_YET);

export type DeckResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; status?: number };
type Decided = Map<string, "APPROVE" | "REJECT">;

/** The items the review against live reads, decides and applies: the parser's, never the AI's (the plan draft's). */
const PARSED = { origin: "PARSER" } as const;

const isAdmin = (actor: Actor) => actor.role === "admin";

/** The active plan as the deck review compares against it: areas, SIs and each SI's charter values. */
export async function loadStoredPlan(db: Tx): Promise<{
  plan: StoredPlan;
  current: CurrentValues;
  areaNames: Record<string, string>;
} | null> {
  const version = await db.planVersion.findFirst({
    where: { active: true },
    orderBy: { updatedAt: "desc" },
    select: { id: true, code: true, title: true },
  });
  if (!version) return null;
  // One after the other: inside a transaction both run on the same connection.
  const areas = await db.strategicArea.findMany({
    where: { planVersionId: version.id },
    orderBy: [{ kind: "asc" }, { order: "asc" }],
    select: {
      code: true,
      kind: true,
      name: true,
      goal: true,
      kpiName: true,
      kpiTarget: true,
      owner: true,
      order: true,
    },
  });
  const sis = await db.initiative.findMany({
    where: { planVersionId: version.id },
    orderBy: { code: "asc" },
    take: 500,
    select: {
      code: true,
      name: true,
      sourceKey: true,
      sourceManaged: true,
      retiredAt: true,
      teamLead: true,
      secondaryLead: true,
      valueWhenComplete: true,
      quantMetric: true,
      quantTarget: true,
      baseline: true,
      ebitdaValue: true,
      investmentCost: true,
      status: true,
      strategicArea: { select: { code: true } },
      riskLog: {
        orderBy: { order: "asc" },
        select: { risk: true, mitigation: true, owner: true },
      },
      actionItems: {
        where: { kind: "DEPENDENCY" },
        orderBy: { order: "asc" },
        select: { title: true, owner: true, dueAt: true, byWhen: true },
      },
      milestones: {
        orderBy: { order: "asc" },
        select: { title: true, owner: true, dueAt: true },
      },
    },
  });
  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const current: CurrentValues = {};
  for (const si of sis) {
    current[si.code] = {
      fields: {
        name: si.name,
        strategicArea: si.strategicArea?.code ?? null,
        teamLead: si.teamLead,
        secondaryLead: si.secondaryLead,
        valueWhenComplete: si.valueWhenComplete,
        quantMetric: si.quantMetric,
        quantTarget: si.quantTarget,
        baseline: si.baseline,
        ebitdaValue: si.ebitdaValue,
        investmentCost: si.investmentCost,
        status: si.status,
      } as Record<SiField, unknown>,
      tables: {
        risks: si.riskLog,
        dependencies: si.actionItems.map((d) => ({
          title: d.title,
          owner: d.owner || null,
          dueAt: iso(d.dueAt),
          byWhen: d.byWhen,
        })),
        milestones: si.milestones.map((m) => ({
          title: m.title,
          owner: m.owner,
          dueAt: iso(m.dueAt),
        })),
      } as Record<Table, unknown[]>,
    };
  }
  return {
    plan: {
      planCode: version.code,
      title: version.title,
      areas: areas.map((a) => ({
        ...a,
        kind: a.kind as "VALUE_DRIVER" | "ENABLER",
        goal: a.goal ?? "",
        owner: a.owner ?? "",
      })),
      sis: sis.map((si) => ({
        code: si.code,
        name: si.name,
        areaCode: si.strategicArea?.code ?? null,
        sourceKey: si.sourceKey,
        sourceManaged: si.sourceManaged,
        retiredAt: si.retiredAt,
        teamLead: si.teamLead,
      })),
    },
    current,
    areaNames: Object.fromEntries(areas.map((a) => [a.code, a.name])),
  };
}

type Extraction = {
  id: string;
  fileName: string;
  contentHash: string;
  planCode: string;
  content: unknown;
  mapping: unknown;
};

/** Export → plan → review items, for an extraction and the decisions taken so far. Reads only. */
async function planDeck(db: Tx, ex: Extraction, decided: Decided, reviewer: string) {
  const stored = await loadStoredPlan(db);
  if (!stored) throw new Refused("There is no active plan to compare the deck with.");
  if (stored.plan.planCode !== ex.planCode) throw new Refused(`The active plan is now ${stored.plan.planCode}; this deck was read against ${ex.planCode}. Upload it again.`);
  const deck = ex.content as DeckContent;
  const mapping = ex.mapping as DeckMapping;
  const labels = deckLabels(ex.fileName);
  const built = buildDeckExport(deck, stored.plan, mapping, buildDecisionsFrom(decided), {
    name: ex.fileName,
    revision: labels.revision,
    deckDate: labels.deckDate,
    reviewedBy: reviewer,
  });
  const checked = charterExportSchema.safeParse(built.data);
  const exportErrors = checked.success ? [] : checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  const keepUnlisted = built.missing.filter((m) => m.kept).map((m) => m.code);
  const state = await loadCharterState(db, built.data, {
    decisions: { accept: [], keep: [] },
  });
  // First pass without decisions to learn the flags, then with the admin's.
  const firstPlan = planCharterImport({ ...state.input, keepUnlisted });
  const decisions = importerDecisions(firstPlan, decided);
  const state2 = {
    ...state,
    input: { ...state.input, decisions, keepUnlisted },
  };
  const plan = planCharterImport(state2.input);
  const items = reviewItems({
    plan,
    deck,
    built,
    current: stored.current,
    areaNames: stored.areaNames,
  });
  return { stored, built, plan, items, state: state2, exportErrors };
}

const itemSignature = (i: { key: string; current: string | null; incoming: string | null; status: string }) =>
  `${i.key}\u0000${i.current ?? ""}\u0000${i.incoming ?? ""}\u0000${i.status}`;

/** Recompute the items and store them, keeping each decision whose value is unchanged. */
export async function refreshDeckItems(id: string, actor: Actor): Promise<DeckResult<{ items: number }>> {
  const reviewer = actor.name;
  if (await deckDraft(prisma)) {
    const r = await refreshDeckDraft(actor, id);
    return r.ok ? { ok: true, items: r.items } : { ok: false, error: r.error, status: r.status };
  }
  const ex = await prisma.deckExtraction.findUnique({
    where: { id },
    include: {
      items: {
        // AI items are the plan draft's: this review (against live) leaves them as they are.
        where: PARSED,
        select: {
          key: true,
          current: true,
          incoming: true,
          status: true,
          decision: true,
          decidedBy: true,
          decidedAt: true,
        },
      },
    },
  });
  if (!ex) return { ok: false, error: "Not found.", status: 404 };
  if (ex.status !== "DRAFT") return { ok: true, items: ex.items.length };
  const decided: Decided = new Map(ex.items.filter((i) => i.decision).map((i) => [i.key, i.decision as "APPROVE" | "REJECT"]));
  let result: Awaited<ReturnType<typeof planDeck>>;
  try {
    result = await prisma.$transaction((tx) => planDeck(tx, ex, decided, reviewer), { isolationLevel: "RepeatableRead", timeout: 60_000 });
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message, status: 409 };
    throw e;
  }
  const previous = new Map(ex.items.map((i) => [i.key, i]));
  await prisma.$transaction(async (tx) => {
    await tx.deckExtractionItem.deleteMany({ where: { extractionId: id, ...PARSED } });
    await tx.deckExtractionItem.createMany({
      data: result.items.map((item, order) => {
        const before = previous.get(item.key);
        const keep = before && item.needsDecision && itemSignature(before) === itemSignature(item);
        return {
          extractionId: id,
          key: item.key.slice(0, 300),
          order,
          slide: item.slide,
          subject: item.subject.slice(0, 300),
          target: item.target.slice(0, 500),
          field: item.field,
          current: item.current,
          incoming: item.incoming,
          status: item.status,
          decision: keep ? before.decision : null,
          decidedBy: keep ? before.decidedBy : null,
          decidedAt: keep ? before.decidedAt : null,
        };
      }),
    });
  });
  return { ok: true, items: result.items.length };
}

/** Reads an uploaded deck, stores the file (R2, unless a SharePoint link is its reference) and prepares the review. */
export async function createDeckExtraction(actor: Actor, input: { file: unknown; link?: unknown }, bucket?: Bucket): Promise<DeckResult<{ id: string }>> {
  if (!isAdmin(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  const file = input.file;
  if (!(file instanceof File)) return { ok: false, error: "Choose the .pptx file.", status: 400 };
  if (!/\.pptx$/i.test(file.name)) return { ok: false, error: "Upload a PowerPoint .pptx file.", status: 400 };
  if (file.size === 0) return { ok: false, error: "The file is empty.", status: 400 };
  if (file.size > DECK_MAX_BYTES) return { ok: false, error: "The file is larger than 25 MB.", status: 413 };
  const linkText = typeof input.link === "string" ? input.link.trim() : "";
  const link = linkText ? parseSourceLink(linkText) : null;
  if (linkText && link?.kind !== "sharepoint")
    return {
      ok: false,
      error: "The link must be an https SharePoint link (…sharepoint.com).",
      status: 400,
    };

  const bytes = new Uint8Array(await file.arrayBuffer());
  let deck: DeckContent;
  try {
    deck = readDeck(await readPptx(bytes));
  } catch (e) {
    if (e instanceof PptxError) return { ok: false, error: e.message, status: 400 };
    throw e;
  }
  if (deck.charters.length === 0 && deck.pillars.length === 0)
    return {
      ok: false,
      error: "No charter or pillar slides were found in this deck.",
      status: 400,
    };
  let stored: { plan: StoredPlan } | null;
  try {
    stored = await prisma.$transaction(
      async (tx) => {
        const inDraft = await deckDraft(tx);
        return inDraft ? { plan: await draftStoredPlan(tx, inDraft) } : loadStoredPlan(tx);
      },
      { isolationLevel: "RepeatableRead", timeout: 30_000 },
    );
  } catch (e) {
    if (e instanceof DraftRefused) return { ok: false, error: e.message, status: e.status };
    throw e;
  }
  if (!stored)
    return {
      ok: false,
      error: "There is no active plan to compare the deck with.",
      status: 409,
    };

  // An admin's mapping choices in earlier uploads of this plan carry over to the same charters.
  const earlierRows = await prisma.deckExtraction.findMany({
    where: { planCode: stored.plan.planCode, status: { not: "DISCARDED" } },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { content: true, mapping: true },
  });
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const fileName = file.name.slice(0, 200);
  const id = crypto.randomUUID();
  // The deck itself is the source of every value applied from it: keep the file, or its SharePoint link.
  const storageKey = link ? null : reviewSourceKey("decks", id, fileName);
  if (storageKey) await putAttachment(storageKey, new File([bytes as BlobPart], fileName, { type: DECK_TYPE }), bucket);
  const row = await prisma.deckExtraction.create({
    data: {
      fileName,
      storageKey,
      link: link?.location ?? null,
      contentHash,
      size: file.size,
      parser: deck.parser,
      planCode: stored.plan.planCode,
      content: deck as unknown as Prisma.InputJsonValue,
      mapping: suggestMapping(deck, stored.plan, earlierMappingsFrom(earlierRows)) as Prisma.InputJsonValue,
      createdById: actor.id,
      createdBy: actor.name,
    },
    select: { id: true },
  });
  await audit(actor.id, "CREATE", "DeckExtraction", row.id, {
    after: {
      fileName,
      contentHash,
      storageKey,
      link: link?.location ?? null,
      charters: deck.charters.length,
      pillars: deck.pillars.length,
    },
  });
  const refreshed = await refreshDeckItems(row.id, actor);
  if (!refreshed.ok) return refreshed;
  return { ok: true, id: row.id };
}

async function draft(id: string) {
  const ex = await prisma.deckExtraction.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      mapping: true,
      content: true,
      planCode: true,
      fileName: true,
      contentHash: true,
    },
  });
  if (!ex) return { ok: false as const, error: "Not found.", status: 404 };
  if (ex.status !== "DRAFT")
    return {
      ok: false as const,
      error: ex.status === "IN_DRAFT" ? IN_DRAFT : "This deck review is closed.",
      status: 409,
    };
  return { ok: true as const, ex };
}

/** Points a charter slide at a stored SI, or at a new one. */
export async function setDeckMapping(actor: Actor, input: MapInput): Promise<DeckResult> {
  if (!isAdmin(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof input.id !== "string" || typeof input.code !== "string") return { ok: false, error: "Choose an initiative.", status: 400 };
  if (await deckDraft(prisma)) {
    const r = await mapDeckSlide(actor, input);
    return r.ok ? { ok: true } : { ok: false, error: r.error, status: r.status };
  }
  const slide = Number(input.slide);
  const d = await draft(input.id);
  if (!d.ok) return d;
  const deck = d.ex.content as DeckContent;
  if (!deck.charters.some((c) => c.slide === slide)) return { ok: false, error: "Unknown slide.", status: 400 };
  if (input.code !== NEW_SI && !/^[A-Z0-9][A-Z0-9&-]{0,39}$/.test(input.code)) return { ok: false, error: "Unknown initiative.", status: 400 };
  const mapping = { ...(d.ex.mapping as DeckMapping), [slide]: input.code };
  await prisma.deckExtraction.update({
    where: { id: d.ex.id },
    data: { mapping },
  });
  await audit(actor.id, "UPDATE", "DeckExtraction", d.ex.id, {
    before: { slide, code: (d.ex.mapping as DeckMapping)[slide] ?? null },
    after: { slide, code: input.code },
  });
  return refreshDeckItems(d.ex.id, actor);
}

/** Approves or rejects items (by key), or every undecided one when `keys` is "all". Against the draft each key comes with its token (itemToken). */
export async function decideDeckItems(actor: Actor, input: { id: unknown; keys: unknown; tokens?: unknown; decision: unknown }): Promise<DeckResult<{ decided: number }>> {
  if (!isAdmin(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof input.id !== "string" || (input.decision !== "APPROVE" && input.decision !== "REJECT" && input.decision !== "CLEAR"))
    return { ok: false, error: "Choose approve or reject.", status: 400 };
  if (await deckDraft(prisma)) {
    if (input.decision === "APPROVE") return { ok: false, error: "The plan draft is on: accept the proposal into the draft.", status: 409 };
    const r = await rejectDeckItems(actor, { id: input.id, keys: input.keys, tokens: input.tokens, decision: input.decision });
    return r.ok ? { ok: true, decided: r.decided } : { ok: false, error: r.error, status: r.status };
  }
  const d = await draft(input.id);
  if (!d.ok) return d;
  const all = input.keys === "all";
  const keys = all ? null : Array.isArray(input.keys) ? input.keys.filter((k): k is string => typeof k === "string").slice(0, 1000) : [];
  if (!all && keys!.length === 0) return { ok: false, error: "Nothing chosen.", status: 400 };
  const where: Prisma.DeckExtractionItemWhereInput = {
    extractionId: d.ex.id,
    ...PARSED,
    status: { in: ["DIFF", "NEW", "RETIRE"] },
    ...(all ? { decision: null } : { key: { in: keys! } }),
  };
  const clear = input.decision === "CLEAR";
  const { count } = await prisma.deckExtractionItem.updateMany({
    where,
    data: clear
      ? { decision: null, decidedBy: null, decidedAt: null }
      : {
          decision: input.decision as string,
          decidedBy: actor.name,
          decidedAt: new Date(),
        },
  });
  await audit(actor.id, "UPDATE", "DeckExtraction", d.ex.id, {
    after: {
      decision: input.decision,
      keys: all ? "all undecided" : keys,
      count,
    },
  });
  // New SIs and retirements change what goes into the export: plan again.
  const shapes = all || keys!.some((k) => k.startsWith("create:") || k.startsWith("retire:"));
  if (shapes) {
    const r = await refreshDeckItems(d.ex.id, actor);
    if (!r.ok) return r;
  }
  return { ok: true, decided: count };
}

export async function discardDeck(actor: Actor, id: unknown): Promise<DeckResult> {
  if (!isAdmin(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof id !== "string") return { ok: false, error: "Not found.", status: 404 };
  const d = await draft(id);
  if (!d.ok) return d;
  // Only while it is still in review: a proposal accepted meanwhile put it in the draft.
  const { count } = await prisma.deckExtraction.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "DISCARDED" },
  });
  if (count === 0) return { ok: false, error: "This deck review changed; reload it.", status: 409 };
  await audit(actor.id, "UPDATE", "DeckExtraction", id, {
    before: { status: "DRAFT" },
    after: { status: "DISCARDED" },
  });
  return { ok: true };
}

export type ApplySummary = {
  run: string;
  created: number;
  updated: number;
  unchanged: number;
  retired: number;
  accepted: number;
  kept: number;
};

/**
 * Writes the approved values. Refuses while any value waits for a decision,
 * when the export would not pass the importer's checks, or when the stored plan
 * changed since the review (the items would differ): then the review is
 * refreshed for another look.
 */
export async function applyDeck(actor: Actor, id: unknown): Promise<DeckResult<{ summary: ApplySummary }>> {
  if (!isAdmin(actor)) return { ok: false, error: FORBIDDEN, status: 403 };
  if (typeof id !== "string") return { ok: false, error: "Not found.", status: 404 };
  const ex = await prisma.deckExtraction.findUnique({
    where: { id },
    include: {
      items: {
        // Never an AI value: those reach live only through the draft and a publish.
        where: PARSED,
        select: {
          key: true,
          current: true,
          incoming: true,
          status: true,
          decision: true,
        },
      },
    },
  });
  if (!ex) return { ok: false, error: "Not found.", status: 404 };
  if (await planDraftEnabled(prisma)) return { ok: false, error: await prisma.$transaction((tx) => noLiveApply(tx)), status: 409 };
  if (ex.status !== "DRAFT") return { ok: false, error: ex.status === "IN_DRAFT" ? IN_DRAFT : "This deck review is closed.", status: 409 };
  const waiting = ex.items.filter((i) => ["DIFF", "NEW", "RETIRE"].includes(i.status) && !i.decision);
  if (waiting.length)
    return {
      ok: false,
      error: `${waiting.length} value${waiting.length === 1 ? "" : "s"} still need${waiting.length === 1 ? "s" : ""} a decision.`,
      status: 409,
    };
  const decided: Decided = new Map(ex.items.filter((i) => i.decision).map((i) => [i.key, i.decision as "APPROVE" | "REJECT"]));

  let outcome: { summary: ApplySummary } | { drift: true } | { error: string };
  try {
    outcome = await prisma.$transaction(
      async (tx) => {
        // Switched on since the check above: still never live.
        if (await planDraftEnabled(tx)) return { error: await noLiveApply(tx) };
        const result = await planDeck(tx, ex, decided, actor.name);
        if (result.exportErrors.length)
          return {
            error: `The deck's values do not pass the importer's checks: ${result.exportErrors.slice(0, 5).join("; ")}`,
          };
        const now = new Map(result.items.filter((i) => i.status !== "UNREADABLE").map((i) => [i.key, itemSignature(i)]));
        const reviewed = new Map(ex.items.filter((i) => i.status !== "UNREADABLE").map((i) => [i.key, itemSignature(i)]));
        const same = now.size === reviewed.size && [...now].every(([k, v]) => reviewed.get(k) === v);
        if (!same) return { drift: true as const };
        const plan: ImportPlan = onlyApproved(result.plan, decided);
        if (!readyToApply(plan))
          return {
            error: `The importer refuses this plan: ${[...plan.errors, ...plan.undecided.map((f) => `${f.key} undecided`)].slice(0, 5).join("; ")}`,
          };
        const written = await applyCharterPlan(tx, result.state, plan, {
          data: result.built.data,
          sourceHash: ex.contentHash,
          createdBy: actor.name,
          userId: actor.id,
          extra: {
            kind: "deck",
            deckExtractionId: ex.id,
            approved: [...decided].filter(([, d]) => d === "APPROVE").length,
            rejected: [...decided].filter(([, d]) => d === "REJECT").length,
          },
        });
        await tx.deckExtraction.update({
          where: { id: ex.id },
          data: {
            status: "APPLIED",
            appliedBy: actor.name,
            appliedAt: new Date(),
            importRunId: written.run,
          },
        });
        return {
          summary: {
            run: written.run,
            created: written.created,
            updated: written.updated,
            unchanged: written.unchanged,
            retired: written.retired,
            accepted: written.accepted,
            kept: written.kept,
          },
        };
      },
      { isolationLevel: "Serializable", timeout: 120_000 },
    );
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message, status: 409 };
    throw e;
  }
  if ("drift" in outcome) {
    await refreshDeckItems(ex.id, actor);
    return {
      ok: false,
      error: "The stored plan changed since this review. The values have been refreshed; check the ones marked undecided and apply again.",
      status: 409,
    };
  }
  if ("error" in outcome) return { ok: false, error: outcome.error, status: 409 };
  await audit(actor.id, "IMPORT", "DeckExtraction", ex.id, {
    after: outcome.summary,
  });
  return { ok: true, summary: outcome.summary };
}
