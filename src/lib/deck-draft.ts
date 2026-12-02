import { createHash } from "node:crypto";
import { areaKpiKey, incomingSiFields, incomingTables, planCharterImport, TABLES, type CurrentSi, type ImportSnapshot, type PlanInput, type SiField, type Table } from "./charter-import-plan";
import { findGaps, type AiFillField, type Fill, type Gap } from "./deck-ai-fill";
import {
  buildDeckExport,
  FIELD_LABEL,
  matchArea,
  NEW_SI,
  reviewItems,
  showValue,
  words,
  type CurrentValues,
  type DeckCharter,
  type DeckContent,
  type DeckExportResult,
  type DeckMapping,
  type DeckSource,
  type ReviewItem,
  type StoredPlan,
} from "./deck-charters";
import { DRAFT_AREA_FIELDS, DRAFT_KPI_FIELDS, DRAFT_SI_FIELDS, sameValue, stableJson, valueAt, type ChangeInput, type DraftSiField, type NewSi, type Retirement } from "./plan-draft";

// ---------------------------------------------------------------------------
// A charter deck compared with the plan draft (design §8; PR P5). Pure: no
// database, no AI. Nothing here changes the draft; it works out the proposals.
//
// - The deck is compared with the DRAFT state, not live, so a proposal is a
//   value that differs from the draft. Every difference is listed for a person
//   to decide: no prior import hides one.
// - Retirements come only from explicit charter notes ("retired", "merged").
//   The note's SIs are SUGGESTED (an SI in the charter's own pillar whose name
//   the note gives in full); an admin confirms each with a reason.
// - An active SI no slide maps to is MISSING: listed as "Not in deck", and left
//   as it is until an admin chooses.
// - SI status isn't in the draft, so a deck's status is not proposed.
// - AI fills (deck-ai-fill.ts; A-2) come back as proposals under their own
//   "ai:" keys, for the slide's gap fields only. The parser's rows are unchanged,
//   except that its blank for a slot with a fill isn't proposed while that fill
//   is open or in the draft (see yieldsToFill).
// ---------------------------------------------------------------------------

export type PlanRef = { code: string; title: string };

/**
 * What an item keeps besides its text: a fingerprint of the draft value it was
 * computed from (the text can hide a difference, e.g. a date's note), and, for
 * a retirement, the note it quotes and the suggested reason. An AI item keeps
 * its fill: the charter field and value, the quoted slide, the model and when.
 * Plain text only.
 */
export type ItemEvidence = { draftValue: string; slide?: number; quote?: string; reason?: string; field?: AiFillField; value?: string; model?: string; at?: string };
export type Proposal = ReviewItem & {
  evidence: ItemEvidence;
  /** The draft change accepting it makes; null for a retirement (it needs a reason) and for rows that propose nothing. */
  change: ChangeInput | null;
  /** Why it can't be accepted, when it can't. */
  problem?: string;
  /** The item that lifts `problem` when it is accepted in the same call. */
  unlessWith?: string;
};

/** A short fingerprint of a draft value. */
export const draftValueHash = (value: unknown) => createHash("sha256").update(stableJson(value ?? null)).digest("hex").slice(0, 16);

export const PROPOSES: readonly string[] = ["DIFF", "NEW", "RETIRE", "MISSING"];
/** True for a row an admin decides (accept, reject, keep, retire). */
export const isProposal = (status: string) => PROPOSES.includes(status);

// --- The draft as the deck review reads it -----------------------------------------

/** The draft state as the stored plan the deck code compares against. */
export function storedFromState(state: ImportSnapshot, plan: PlanRef, reservedCodes: readonly string[] = []): { plan: StoredPlan; current: CurrentValues; areaNames: Record<string, string> } {
  const text = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
  const areas = Object.entries(state.areas)
    .map(([code, f]) => ({
      code,
      kind: f.kind as "VALUE_DRIVER" | "ENABLER",
      name: String(f.name ?? code),
      goal: String(f.goal ?? ""),
      kpiName: text(f.kpiName),
      kpiTarget: text(f.kpiTarget),
      owner: String(f.owner ?? ""),
      order: Number(f.order ?? 0),
    }))
    .sort((a, b) => (a.kind === b.kind ? a.order - b.order : a.kind < b.kind ? -1 : 1));
  const sis = Object.entries(state.sis).sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    plan: {
      planCode: plan.code,
      title: plan.title,
      areas,
      sis: sis.map(([code, si]) => ({
        code,
        name: String(si.fields.name ?? code),
        areaCode: text(si.fields.strategicArea),
        sourceKey: si.sourceKey ?? null,
        // Only source-managed SIs are in the draft.
        sourceManaged: true,
        retiredAt: si.retiredAt ? new Date(`${si.retiredAt}T00:00:00.000Z`) : null,
        teamLead: text(si.fields.teamLead),
      })),
      reservedCodes: [...reservedCodes],
    },
    current: Object.fromEntries(sis.map(([code, si]) => [code, { fields: si.fields as Record<SiField, unknown>, tables: si.tables as Record<Table, unknown[]> }])),
    areaNames: Object.fromEntries(areas.map((a) => [a.code, a.name])),
  };
}

/** The importer's input with the draft state in place of the live rows, and no prior import. */
function importInput(data: PlanInput["data"], state: ImportSnapshot, stored: StoredPlan): PlanInput {
  const sis: CurrentSi[] = stored.sis.map((si) => ({
    code: si.code,
    name: si.name,
    planCode: stored.planCode,
    sourceKey: si.sourceKey,
    sourceManaged: true,
    retiredAt: si.retiredAt,
    fields: state.sis[si.code].fields as CurrentSi["fields"],
    tables: state.sis[si.code].tables,
  }));
  return {
    data,
    sis,
    areas: Object.entries(state.areas).map(([code, fields]) => ({ code, fields: fields as PlanInput["areas"][number]["fields"] })),
    kpis: Object.entries(state.kpis).map(([metricKey, fields]) => ({ metricKey, fields: fields as PlanInput["kpis"][number]["fields"] })),
    prior: null,
    decisions: { accept: [], keep: [] },
    keepUnlisted: sis.map((s) => s.code),
  };
}

/** A new SI's code, once accepted, is the slide's mapping. If that creation is undone, the charter is new again. */
export function effectiveMapping(mapping: DeckMapping, state: ImportSnapshot, createdFromDeck: ReadonlySet<string>): DeckMapping {
  return Object.fromEntries(Object.entries(mapping).map(([slide, code]) => [slide, code !== NEW_SI && !Object.hasOwn(state.sis, code) && createdFromDeck.has(code) ? NEW_SI : code]));
}

// --- Retirements a charter note names ------------------------------------------------

const RETIRES = /\bretir(?:e|es|ed|ing|ement)\b/i;
const MERGES = /\bmerg(?:e|es|ed|ing|er)\b/i;
const plainWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9&$]+/g, " ")
    .trim();
const says = (text: string, phrase: string) => phrase !== "" && ` ${plainWords(text)} `.includes(` ${phrase} `);
/** A name's parts as a note may give them: "A / B" is A or B. */
const nameParts = (name: string) => name.split("/").map(plainWords).filter((p) => p.length >= 4);

/** The sentences of a note that name a retirement or a merge. */
export function retirementSentences(note: string | null): string[] {
  return (note ?? "").split(/(?<=[.!?;])\s+/).filter((s) => RETIRES.test(s) || MERGES.test(s));
}

/** True when a charter's note names a retirement or a merge. */
export const namesRetirement = (c: Pick<DeckCharter, "notes">) => retirementSentences(c.notes).length > 0;

/** Does a note give two of a name's words in a row (or a part of it in full)? A hint for a person, never a decision. */
function mentions(note: string | null, name: string): boolean {
  if (!note) return false;
  if (nameParts(name).some((p) => p.includes(" ") && says(note, p))) return true;
  const list = plainWords(name).split(" ");
  // A short linking word ("of", "via") makes no match: words() drops those.
  return list.some((w, i) => i + 1 < list.length && words(w).size > 0 && words(list[i + 1]).size > 0 && says(note, `${w} ${list[i + 1]}`));
}

export const quoteNote = (slide: number, note: string) => `Slide ${slide} note: “${note}”`;

export type SuggestedRetirement = { code: string; slide: number; quote: string; reason: string };

/**
 * The SIs the deck's notes name as retired or merged: active, in the charter's
 * own pillar, updated by no slide, and named in full in the sentence that says
 * so. A suggestion only; an admin confirms each one.
 */
export function suggestRetirements(deck: DeckContent, stored: StoredPlan, mapped: ReadonlySet<string>, codes: Readonly<Record<string, string>>): SuggestedRetirement[] {
  const out: SuggestedRetirement[] = [];
  const seen = new Set<string>();
  const known = new Set(stored.sis.map((s) => s.code));
  for (const c of deck.charters) {
    const area = matchArea(c.section, stored.areas);
    if (!c.notes || !area) continue;
    for (const sentence of retirementSentences(c.notes)) {
      for (const si of stored.sis) {
        if (si.retiredAt || si.areaCode !== area.code || mapped.has(si.code) || seen.has(si.code)) continue;
        if (!nameParts(si.name).some((p) => says(sentence, p))) continue;
        seen.add(si.code);
        const code = codes[c.slide];
        // A new SI's code is named only once it is in the draft: before that it can still change.
        const into = `${code && known.has(code) ? `${code} ` : ""}${c.name}`;
        out.push({
          code: si.code,
          slide: c.slide,
          quote: c.notes,
          reason: MERGES.test(sentence) ? `Merged into ${into} (deck slide ${c.slide}).` : `Retired per the deck note on slide ${c.slide}: “${sentence}”`,
        });
      }
    }
  }
  return out;
}

// --- AI fills (A-2) --------------------------------------------------------------------

/** A checked fill as it is kept: with the model that proposed it and when. */
export type AiFill = Fill & { model: string; at: string };

/** The draft field each charter field the AI may fill goes to. "Sits under (AOP objective)" has none: the app doesn't store it. */
const AI_DRAFT_FIELD: Partial<Record<AiFillField, DraftSiField>> = {
  siLead: "teamLead",
  eltSponsor: "secondaryLead",
  objective: "valueWhenComplete",
  metric: "quantMetric",
  baseline: "baseline",
  target: "quantTarget",
  ebitdaValue: "ebitdaValue",
  investmentCost: "investmentCost",
};

/** True for an AI item's key: "ai:<SI code>:<field>", or "ai:slide<n>:<field>" while the slide has no SI in the draft. */
export const isAiKey = (key: string) => key.startsWith("ai:");
const gapKey = (g: { slide: number; field: string }) => `${g.slide}:${g.field}`;

/** The gaps worth asking Claude about: blank fields the draft holds (and a skipped charter's name) that have no fill yet. */
export function askableGaps(deck: DeckContent, fills: readonly AiFill[]): Gap[] {
  const have = new Set(fills.map(gapKey));
  return findGaps(deck).filter((g) => (g.field === "name" || AI_DRAFT_FIELD[g.field]) && !have.has(gapKey(g)));
}

/** The AI fills a deck's stored items hold, one per gap. */
export function fillsOf(items: readonly { origin?: string | null; evidence: unknown }[]): AiFill[] {
  const out = new Map<string, AiFill>();
  for (const i of items) {
    const e = i.evidence as Partial<ItemEvidence> | null;
    if (i.origin !== "AI" || !e || typeof e.slide !== "number" || typeof e.field !== "string" || typeof e.value !== "string" || typeof e.quote !== "string") continue;
    const fill: AiFill = { slide: e.slide, field: e.field, value: e.value, quote: e.quote, model: e.model ?? "", at: e.at ?? "" };
    if (!out.has(gapKey(fill))) out.set(gapKey(fill), fill);
  }
  return [...out.values()];
}

export const quoteAi = (slide: number, quote: string) => `AI-inferred from slide ${slide}: “${quote}”`;

/**
 * One row per AI fill. It is a proposal when its slide's SI is in the draft and
 * holds another value; until then (a new charter not accepted yet, a slide
 * skipped for having no name) it is only listed. Never a create, a retirement
 * or a status, and only for a field the parser left blank.
 */
function aiItems(opts: { deck: DeckContent; fills: readonly AiFill[]; mapping: DeckMapping; codes: Readonly<Record<string, string>>; state: ImportSnapshot; areaNames: Readonly<Record<string, string>> }): Proposal[] {
  const { deck, state } = opts;
  const gaps = new Set(findGaps(deck).map(gapKey));
  // Each SI takes one slide's fills: the slide that updates it, or else the first mapped to it (one the parser couldn't place, say for its blank lead).
  const slideOf = new Map(Object.entries(opts.codes).map(([slide, code]) => [code, Number(slide)]));
  for (const c of deck.charters) {
    const code = opts.mapping[c.slide];
    if (code && code !== NEW_SI && !slideOf.has(code)) slideOf.set(code, c.slide);
  }
  const codeOf = new Map([...slideOf].flatMap(([code, slide]) => (Object.hasOwn(state.sis, code) ? [[slide, code] as const] : [])));
  return [...opts.fills]
    .filter((f) => gaps.has(gapKey(f)))
    .sort((a, b) => a.slide - b.slide)
    .map((f): Proposal => {
      const evidence = { slide: f.slide, field: f.field, value: f.value, quote: f.quote, model: f.model, at: f.at };
      const field = AI_DRAFT_FIELD[f.field];
      const charter = deck.charters.find((c) => c.slide === f.slide);
      const code = field && charter ? codeOf.get(f.slide) : undefined;
      const row = { slide: f.slide, incoming: f.value, origin: "AI" as const };
      if (!field || !code) {
        const label = field ? (FIELD_LABEL[field] ?? field) : "Initiative name";
        const why = !charter ? "a suggestion: name the charter on its slide and upload the deck again" : "listed until the slide updates an initiative in the draft";
        return { ...row, key: `ai:slide${f.slide}:${field ?? f.field}`, subject: charter ? charter.name : `Slide ${f.slide}`, target: `Slide ${f.slide} › ${label} (${why})`, field: field ?? f.field, current: null, status: "UNREADABLE", needsDecision: false, change: null, evidence: { draftValue: draftValueHash(null), ...evidence } };
      }
      const si = state.sis[code];
      const before = valueAt(state, { entity: "INITIATIVE", key: code, field }) ?? null;
      const diff = !sameValue(before, f.value);
      const area = String(si.fields.strategicArea ?? "");
      return {
        ...row,
        key: `ai:${code}:${field}`,
        subject: `${code} ${String(si.fields.name ?? "")}`,
        target: `${opts.areaNames[area] ?? area} › ${code} › ${FIELD_LABEL[field] ?? field}`,
        field,
        current: showValue(field, before),
        status: diff ? "DIFF" : "MATCH",
        needsDecision: diff,
        change: { entity: "INITIATIVE", key: code, field, before, after: f.value, note: quoteAi(f.slide, f.quote) },
        evidence: { draftValue: draftValueHash(before), ...evidence },
        // A retired SI's values can't be published: it has to be active again first.
        ...(diff && si.retiredAt ? { problem: `${code} is retired in the draft; bring it back first.` } : {}),
      };
    });
}

// --- The proposals -------------------------------------------------------------------

export type DeckDraftPlan = { items: Proposal[]; built: DeckExportResult; mapping: DeckMapping };

/** Everything the deck would change in the draft, one row per value. */
export function planDeckDraft(opts: {
  deck: DeckContent;
  mapping: DeckMapping;
  state: ImportSnapshot;
  plan: PlanRef;
  reservedCodes: readonly string[];
  /** Codes this deck's accepted creations assigned (undone ones too). */
  createdFromDeck: ReadonlySet<string>;
  /** New charters the admin rejected. */
  skipSlides: ReadonlySet<number>;
  source: DeckSource;
  /** What the AI filled in, kept on the deck's items. */
  fills?: readonly AiFill[];
  /** The stored rows a person rejected (none with a standing change older than the rejection), by key. */
  rejected?: ReadonlyMap<string, Shown>;
  /** False while AI features are off: an open fill is hidden then, so the parser's blank is proposed as before. */
  aiOn?: boolean;
}): DeckDraftPlan {
  const { deck, state, plan } = opts;
  const mapping = effectiveMapping(opts.mapping, state, opts.createdFromDeck);
  const stored = storedFromState(state, plan, opts.reservedCodes);
  const built = buildDeckExport(deck, stored.plan, mapping, { skipSlides: opts.skipSlides, keepCodes: new Set(), keepMissing: true }, opts.source);
  const importPlan = planCharterImport(importInput(built.data, state, stored.plan));
  const rows = reviewItems({ plan: importPlan, deck, built: { ...built, missing: [] }, current: stored.current, areaNames: stored.areaNames });

  const exported = new Map(built.data.initiatives.map((i) => [i.code, i]));
  const exportAreas = new Map(built.data.areas.map((a) => [a.code, a]));
  const pillarOf = (areaCode: string) => deck.pillars.find((p) => matchArea(p.name, stored.plan.areas)?.code === areaCode);
  const areaOfKpi = (metricKey: string) => stored.plan.areas.find((a) => areaKpiKey(plan.code, a.code) === metricKey)?.code ?? "";
  const items: Proposal[] = [];
  const push = (row: ReviewItem, change: ChangeInput | null, extra: Partial<Proposal> = {}) => items.push({ ...row, change, evidence: { draftValue: draftValueHash(change ? change.before : null) }, ...extra });

  for (const row of rows) {
    if (!isProposal(row.status) && row.status !== "MATCH") {
      push(row, null);
      continue;
    }
    const target = targetOf(row.key);
    if (!target) {
      // A new SI (or one the admin chose not to create).
      const code = row.slide === null ? undefined : built.codes[row.slide];
      const item = code ? exported.get(code) : undefined;
      if (!item) {
        push(row, null);
        continue;
      }
      const incoming = incomingSiFields(item);
      const after: NewSi = {
        sourceKey: item.sourceKey,
        fields: Object.fromEntries(DRAFT_SI_FIELDS.map((f) => [f, incoming[f] ?? null])) as Record<DraftSiField, unknown>,
        tables: incomingTables(item),
      };
      const clash = Object.entries(state.sis).find(([, si]) => si.sourceKey === item.sourceKey)?.[0];
      push(row, { entity: "INITIATIVE", key: item.code, field: "create", before: null, after }, clash ? { problem: `Its source key ${item.sourceKey} already belongs to ${clash}; map the slide to ${clash} instead.` } : {});
      continue;
    }
    const { entity, key, field } = target;
    if (entity === "INITIATIVE") {
      if (field === "status") continue;
      const item = exported.get(key)!;
      if (field === "retiredAt") {
        const si = state.sis[key];
        push(row, { entity, key, field: "unretire", before: { retiredAt: si.retiredAt ?? null, retiredReason: si.retiredReason ?? null }, after: null });
        continue;
      }
      const after = (TABLES as readonly string[]).includes(field) ? incomingTables(item)[field as Table] : incomingSiFields(item)[field as DraftSiField];
      // A retired SI's values can't be published (reconcileLive): it has to be active again first, or with them.
      const retired = isProposal(row.status) && state.sis[key].retiredAt;
      push(row, { entity, key, field, before: valueAt(state, { entity, key, field }) ?? null, after: after ?? null }, retired ? { problem: `${key} is retired in the draft; accept its “Active again” with this, or first.`, unlessWith: `${key}:retiredAt` } : {});
      continue;
    }
    if (entity === "AREA") {
      const area = exportAreas.get(key)!;
      push(row, { entity, key, field, before: valueAt(state, { entity, key, field }) ?? null, after: (area as Record<string, unknown>)[field] ?? null });
      continue;
    }
    // A measure: the deck only says a pillar's target. Anything else would be
    // the draft's own area value copied onto the measure, which the deck didn't say.
    const areaCode = areaOfKpi(key);
    const pillar = pillarOf(areaCode);
    if (field !== "target" || !pillar || !(pillar.deliverValue || pillar.deliverText)) continue;
    push({ ...row, slide: pillar.slide }, { entity, key, field, before: valueAt(state, { entity, key, field }) ?? null, after: exportAreas.get(areaCode)?.kpiTarget ?? null });
  }

  const ai = aiItems({ deck, fills: opts.fills ?? [], mapping, codes: built.codes, state, areaNames: stored.areaNames });
  // The parser reads a gap as "clear this", so beside a fill for the same slot
  // accepting either would reopen the other. The blank yields: while the draft
  // holds the fill's value, and while the fill is open. Once the fill is
  // rejected the blank is a proposal again; one a person rejected stays listed.
  const stillRejected = (p: Proposal) => {
    const r = opts.rejected?.get(p.key);
    return r !== undefined && carriesOver(r, p);
  };
  const filled = new Set(ai.flatMap((a) => (a.change && (a.status === "MATCH" || ((opts.aiOn ?? true) && !stillRejected(a))) ? [`${a.change.key}:${a.change.field}`] : [])));
  const yieldsToFill = (p: Proposal) => isProposal(p.status) && p.change !== null && p.change.after === null && filled.has(p.key) && !stillRejected(p);
  items.splice(0, items.length, ...items.filter((p) => !yieldsToFill(p)), ...ai);

  // Retirements the notes name, then the SIs no slide maps to.
  const mapped = new Set([...Object.values(mapping), ...Object.values(built.codes)]);
  const suggested = new Map(suggestRetirements(deck, stored.plan, mapped, built.codes).map((s) => [s.code, s]));
  for (const si of stored.plan.sis) {
    if (si.retiredAt || mapped.has(si.code)) continue;
    const area = si.areaCode ? (stored.areaNames[si.areaCode] ?? si.areaCode) : "No pillar";
    const base = { subject: `${si.code} ${si.name}`, current: "Active", needsDecision: true };
    const draftValue = draftValueHash(valueAt(state, { entity: "INITIATIVE", key: si.code, field: "retire" }));
    const s = suggested.get(si.code);
    if (s) {
      items.push({ ...base, key: `retire:${si.code}`, slide: s.slide, target: `${area} › ${si.code} › Retirement`, field: "retire", incoming: quoteNote(s.slide, s.quote), status: "RETIRE", change: null, evidence: { draftValue, slide: s.slide, quote: s.quote, reason: s.reason } });
      continue;
    }
    const hints = deck.charters.filter((c) => mentions(c.notes, si.name)).map((c) => `${quoteNote(c.slide, c.notes!)} This may mean ${si.code}; confirm with its owner.`);
    items.push({ ...base, key: `missing:${si.code}`, slide: null, target: `${area} › ${si.code}`, field: "missing", incoming: ["No slide in this deck maps to it. It stays active unless you retire it.", ...hints].join("\n"), status: "MISSING", change: null, evidence: { draftValue } });
  }
  return { items, built, mapping };
}

/** The draft target an item key names, or null for a new SI, a retirement or a row that proposes nothing. */
export function targetOf(key: string): { entity: "INITIATIVE" | "AREA" | "KPI"; key: string; field: string } | null {
  const cut = key.lastIndexOf(":");
  const field = key.slice(cut + 1);
  if (key.startsWith("area:")) return (DRAFT_AREA_FIELDS as readonly string[]).includes(field) ? { entity: "AREA", key: key.slice(5, cut), field } : null;
  if (key.startsWith("kpi:")) return (DRAFT_KPI_FIELDS as readonly string[]).includes(field) ? { entity: "KPI", key: key.slice(4, cut), field } : null;
  return /^[A-Z0-9][A-Z0-9&-]{0,39}:[A-Za-z]+$/.test(key) ? { entity: "INITIATIVE", key: key.slice(0, cut), field } : null;
}

/** The SI a retire or missing row is about. */
export const retiringCode = (key: string) => /^(?:retire|missing):(.+)$/.exec(key)?.[1] ?? null;

/** The retirement an admin confirmed, as a draft change. */
export function retireChange(state: ImportSnapshot, code: string, r: { effectiveDate: string; reason: string; note: string | null }): ChangeInput {
  const after: Retirement = { retiredAt: r.effectiveDate, retiredReason: r.reason };
  return { entity: "INITIATIVE", key: code, field: "retire", before: valueAt(state, { entity: "INITIATIVE", key: code, field: "retire" }), after, note: r.note };
}

// --- Keeping decisions across a recompute ----------------------------------------------

export type ItemDecision = "APPROVE" | "REJECT" | null;
export type ItemRow = {
  key: string;
  slide: number | null;
  subject: string;
  target: string;
  field: string;
  current: string | null;
  incoming: string | null;
  status: string;
  decision: ItemDecision;
  decidedBy: string | null;
  decidedAt: Date | null;
  changeId: string | null;
  /** PARSER (the default), or AI. */
  origin?: string;
  evidence: ItemEvidence | null;
};
/** A draft change made from one of this deck's items (a redo's copy keeps the item key). */
export type ItemChange = { id: string; seq: number; itemKey: string | null; undone: boolean; released: boolean; field: string; before: unknown; after: unknown; by: string | null; at: Date };

/** Where a proposal stands. Its change decides while it stands; an undone one leaves the proposal open. */
export type ProposalState = "open" | "undone" | "active" | "published" | "rejected";
export function proposalState(decision: string | null, change: "active" | "published" | "undone" | undefined): ProposalState {
  if (change === "active" || change === "published") return change;
  if (decision === "REJECT") return "rejected";
  return change === "undone" ? "undone" : "open";
}
/** True when a proposal waits for a decision. */
export const isWaiting = (state: ProposalState) => state === "open" || state === "undone";

/** The fingerprint an item was computed with; null for a row compared with live, before the draft. */
export const draftValueOf = (evidence: unknown): string | null => {
  const v = (evidence as Partial<ItemEvidence> | null)?.draftValue;
  return typeof v === "string" ? v : null;
};

type Shown = { current: string | null; incoming: string | null; status: string; origin?: string | null; evidence: unknown };
/** An AI item's slide and quote are part of what a person saw; null for the parser's. */
const aiSource = (i: Shown) => {
  if (i.origin !== "AI") return null;
  const e = i.evidence as Partial<ItemEvidence> | null;
  return [e?.slide ?? null, e?.quote ?? null];
};
const sameText = (a: Shown, b: Shown) => a.status === b.status && (a.current ?? "") === (b.current ?? "") && (a.incoming ?? "") === (b.incoming ?? "") && stableJson(aiSource(a)) === stableJson(aiSource(b));

type Seen = Shown & { key: string; target: string };
/** The target is part of what a person saw of a new SI (its code and pillar) and of an AI item; null for the rest. Cut as it is stored. */
const seenTarget = (i: Seen) => (i.key.startsWith("create:") || i.origin === "AI" ? i.target.slice(0, 500) : null);
/** An item is still what a person saw: its text, status, draft value and (see seenTarget) target are unchanged. A row compared with live (before the draft) never is. */
export const sameProposal = (a: Seen, b: Seen) => sameText(a, b) && seenTarget(a) === seenTarget(b) && draftValueOf(a.evidence) !== null && draftValueOf(a.evidence) === draftValueOf(b.evidence);
/**
 * A short fingerprint of what the page showed of an item. The form posts it
 * back, so a decision counts only for what that person saw, whatever has
 * refreshed the stored rows since. A new SI's also covers its code and pillar;
 * an AI item's, its target, slide and quote.
 */
export const itemToken = (i: Seen) =>
  createHash("sha256")
    .update(stableJson([i.key, i.status, i.current || null, i.incoming || null, draftValueOf(i.evidence), seenTarget(i), ...(i.origin === "AI" ? ["AI", aiSource(i)] : [])]))
    .digest("hex")
    .slice(0, 32);
/** A rejection made after the item's standing change (a redo, the change made after it, does not count). */
export const rejectedSince = (p: { decision: string | null; decidedAt: Date | null }, c: { at: Date }) => p.decision === "REJECT" && p.decidedAt !== null && p.decidedAt.getTime() > c.at.getTime();
/** A decision carries over while the proposal is the same; one made before the draft, while its text is. */
const carriesOver = (p: Shown, f: Shown) => sameText(p, f) && (draftValueOf(p.evidence) === null || draftValueOf(p.evidence) === draftValueOf(f.evidence));

/** What an accepted proposal set, as its row shows it: from what its change replaced to what it set. */
function changeText(p: ItemRow, c: ItemChange, areaNames: Readonly<Record<string, string>>): Pick<ItemRow, "current" | "incoming"> {
  // A new SI's text is its slide's, and a retirement's its note's: neither depends on the draft.
  if (c.field === "create" || c.field === "retire") return { current: p.current, incoming: p.incoming };
  if (c.field === "unretire") return { current: `Retired ${String((c.before as Retirement | null)?.retiredAt)}`, incoming: "Active again" };
  const show = (v: unknown) => showValue(c.field, c.field === "strategicArea" ? (areaNames[String(v)] ?? v) : v);
  return { current: show(c.before), incoming: show(c.after) };
}

/**
 * The stored rows after a recompute:
 * - an accepted proposal whose change is active (or published) stays listed as
 *   accepted, as its change made it, while the draft still holds what it set
 *   (or its row is no longer worked out, as a blank that yields to an AI fill);
 * - one whose value the draft moved away from is a proposal again;
 * - one whose change was undone is a proposal again and keeps its change, so it
 *   shows "undone in the draft";
 * - a rejection stands while the proposal is the same, also beside a standing
 *   change when it was made after it (the draft moved away, then a person
 *   rejected the deck's value); so does an approval made before the draft (no
 *   change yet), which still has to be accepted.
 */
export function mergeItems(previous: readonly ItemRow[], fresh: readonly Proposal[], changes: readonly ItemChange[], areaNames: Readonly<Record<string, string>> = {}): ItemRow[] {
  const before = new Map(previous.map((p) => [p.key, p]));
  const byKey = new Map<string, ItemChange[]>();
  for (const c of [...changes].sort((a, b) => a.seq - b.seq)) if (c.itemKey) byKey.set(c.itemKey, [...(byKey.get(c.itemKey) ?? []), c]);
  const changeFor = (key: string): ItemChange | null => {
    const list = byKey.get(key) ?? [];
    const own = list.find((c) => c.id === before.get(key)?.changeId);
    if (own && !own.undone) return own;
    return list.filter((c) => !c.undone).at(-1) ?? own ?? list.at(-1) ?? null;
  };
  // Its text and decider come from the change: the stored row may be from in between (a later edit, since undone).
  const keep = (p: ItemRow, c: ItemChange): ItemRow => ({ ...p, ...changeText(p, c, areaNames), decision: "APPROVE", decidedBy: c.by, decidedAt: c.at, changeId: c.id, evidence: { ...p.evidence, draftValue: draftValueHash(c.before) } });
  const out: ItemRow[] = [];
  const done = new Set<string>();
  for (const f of fresh) {
    done.add(f.key);
    const p = before.get(f.key);
    const c = changeFor(f.key);
    const row: ItemRow = { key: f.key, slide: f.slide, subject: f.subject, target: f.target, field: f.field, current: f.current, incoming: f.incoming, status: f.status, decision: null, decidedBy: null, decidedAt: null, changeId: null, ...(f.origin === "AI" ? { origin: "AI" } : {}), evidence: f.evidence };
    if (c && !c.undone) {
      // Accepted: the draft holds the deck's value, so the fresh row only matches.
      if (p && isProposal(p.status) && !isProposal(f.status)) out.push(keep(p, c));
      // The draft moved away from it since, and a person rejected it after that: the rejection stands.
      else if (p && isProposal(f.status) && carriesOver(p, f) && rejectedSince(p, c)) out.push({ ...row, decision: "REJECT", decidedBy: p.decidedBy, decidedAt: p.decidedAt });
      else out.push(row);
      continue;
    }
    if (p && isProposal(f.status) && carriesOver(p, f)) {
      if (p.decision === "REJECT" || (p.decision === "APPROVE" && !p.changeId && !c)) Object.assign(row, { decision: p.decision, decidedBy: p.decidedBy, decidedAt: p.decidedAt });
    }
    out.push(c ? { ...row, changeId: c.id } : row);
  }
  for (const p of previous) {
    if (done.has(p.key) || !isProposal(p.status)) continue;
    const c = changeFor(p.key);
    if (c && !c.undone) out.push(keep(p, c));
  }
  return out;
}
