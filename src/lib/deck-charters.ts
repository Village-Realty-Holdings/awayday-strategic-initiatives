import { CHARTER_EXPORT_FORMAT, CHARTER_EXPORT_VERSION, CHARTER_STATUSES, isPlainText, type CharterExport, type CharterExportInitiative } from "./charter-export";
import { incomingTables, same, STATUS_VALUE, SI_FIELDS, TABLES, type ImportPlan, type SiField, type Table } from "./charter-import-plan";
import type { Slide, SlideShape } from "./pptx";

// ---------------------------------------------------------------------------
// The post-board charter deck → the charter export the plan importer reads.
// Pure: no database, no AI. Every value read from a slide keeps its slide
// number, and nothing is guessed: a field the slide leaves blank stays blank,
// an unmarked status ("On track / At risk / Off track") stays unmarked.
//
// 1. readDeck(slides): the pillar summaries (two per "Plan Summary" slide) and
//    one charter per charter slide, read from the template's labelled shapes
//    and its positioned RISK / DEPENDENCY / MILESTONE grids.
// 2. suggestMapping(deck, stored): which stored SI each charter updates (by
//    name, within its pillar), or "new". An admin can change every choice.
// 3. buildDeckExport(...): the export for the importer, from the deck, the
//    stored plan, the mapping and the admin's decisions on new and missing SIs.
// 4. reviewItems(plan, ...): one row per value for the admin to approve.
// ---------------------------------------------------------------------------

export const DECK_PARSER_VERSION = "pptx-charters-1";

export type DeckRow = string[];
export type DeckPillar = { slide: number; name: string; elt: string; leads: string[]; deliverValue: string | null; deliverText: string | null; objective: string | null };
export type DeckCharter = {
  slide: number;
  section: string;
  title: string;
  name: string;
  hotThree: boolean;
  aopObjective: string | null;
  eltSponsor: string | null;
  siLead: string | null;
  status: (typeof CHARTER_STATUSES)[number] | null;
  statusText: string | null;
  objective: string | null;
  metric: string | null;
  baseline: string | null;
  target: string | null;
  ebitdaValue: string | null;
  investmentCost: string | null;
  risks: { risk: string; mitigation: string | null; owner: string | null }[];
  dependencies: { need: string; fromWhom: string | null; byWhen: string | null }[];
  milestones: { title: string; owner: string | null; due: string | null }[];
  notes: string | null;
};
export type DeckContent = { parser: string; slideCount: number; pillars: DeckPillar[]; charters: DeckCharter[]; problems: { slide: number; message: string }[] };

// --- 1. Reading the slides ---------------------------------------------------

const textOf = (shape: SlideShape) => shape.paragraphs.join("\n");
const blankToNull = (v: string | null | undefined) => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

/** "Label:  value" → value, for the first shape whose text starts with the label. */
function labelled(shapes: SlideShape[], label: RegExp): { found: boolean; value: string | null } {
  for (const s of shapes) {
    const t = textOf(s);
    const m = label.exec(t);
    if (m) return { found: true, value: blankToNull(m[1]) };
  }
  return { found: false, value: null };
}

const LABELS = {
  name: /^Initiative name \/ ID:\s*([\s\S]*)$/i,
  aop: /^Sits under \(AOP objective\):\s*([\s\S]*)$/i,
  sponsor: /^ELT sponsor:\s*([\s\S]*)$/i,
  lead: /^SI lead:\s*([\s\S]*)$/i,
  status: /^Status:\s*([\s\S]*)$/i,
  metric: /^Metric:\s*([\s\S]*)$/i,
  baseline: /^Baseline:\s*([\s\S]*)$/i,
  target: /^FY27 target \+ stretch:\s*([\s\S]*)$/i,
  ebitda: /^EBITDA value[^:]*:\s*([\s\S]*)$/i,
  investment: /^Investment cost[^:]*:\s*([\s\S]*)$/i,
  confirm: /^To confirm with owner:\s*([\s\S]*)$/i,
};
const SECTION = /^([1-5])\.\s/;
const GRIDS: Record<"risks" | "dependencies" | "milestones", string[]> = {
  risks: ["RISK", "MITIGATION", "OWNER"],
  dependencies: ["WHAT WE NEED", "FROM WHOM", "BY WHEN"],
  milestones: ["MILESTONE", "OWNER", "DUE DATE"],
};
const ALL_HEADERS = new Set(Object.values(GRIDS).flat());
const ROW_TOLERANCE = 60_000; // EMU: cells of one row start within ~0.06"
const COLUMN_SLACK = 160_000; // EMU: a cell starts a little left of its header

/** The charter's status choice; the template's "On track / At risk / Off track" placeholder is unmarked. */
export function readStatus(text: string | null): DeckCharter["status"] {
  if (!text || text.includes("/")) return null;
  const t = text.trim().toLowerCase();
  return CHARTER_STATUSES.find((s) => s.toLowerCase() === t) ?? null;
}

/** Rows of one positioned grid: cells below the headers, grouped by row, placed under the nearest header to their left. */
function readGrid(shapes: SlideShape[], headers: SlideShape[], bottom: number, right: number): DeckRow[] {
  const top = Math.max(...headers.map((h) => h.y));
  const left = Math.min(...headers.map((h) => h.x)) - COLUMN_SLACK;
  const cols = [...headers].sort((a, b) => a.x - b.x);
  const cells = shapes.filter((s) => s.y > top && s.y < bottom && s.x >= left && s.x < right && !ALL_HEADERS.has(textOf(s)) && !SECTION.test(textOf(s)) && !LABELS.confirm.test(textOf(s)));
  const rows: { y: number; cells: string[] }[] = [];
  for (const cell of [...cells].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let row = rows.find((r) => Math.abs(r.y - cell.y) <= ROW_TOLERANCE);
    if (!row) {
      row = { y: cell.y, cells: cols.map(() => "") };
      rows.push(row);
    }
    let col = 0;
    cols.forEach((h, i) => {
      if (cell.x + COLUMN_SLACK >= h.x) col = i;
    });
    row.cells[col] = [row.cells[col], textOf(cell)].filter(Boolean).join(" ");
  }
  return rows.sort((a, b) => a.y - b.y).map((r) => r.cells.map((c) => c.trim())).filter((r) => r.some(Boolean));
}

/**
 * A grid that may repeat side by side (e.g. two milestone grids, this half and
 * next): one header set per occurrence of the first header, each read up to
 * the next set's left edge, left set first.
 */
function readSideBySide(shapes: SlideShape[], names: string[], region: (s: SlideShape) => boolean): DeckRow[] {
  const firsts = shapes.filter((s) => textOf(s) === names[0] && region(s)).sort((a, b) => a.x - b.x);
  const rows: DeckRow[] = [];
  firsts.forEach((first, i) => {
    const right = firsts[i + 1] ? firsts[i + 1].x - COLUMN_SLACK : Number.POSITIVE_INFINITY;
    const set = names.map((n, k) =>
      k === 0
        ? first
        : shapes
            .filter((s) => textOf(s) === n && region(s) && s.x > first.x && s.x < right && Math.abs(s.y - first.y) <= ROW_TOLERANCE)
            .sort((a, b) => a.x - b.x)[0],
    );
    if (set.every(Boolean)) rows.push(...readGrid(shapes, set as SlideShape[], Number.POSITIVE_INFINITY, right));
  });
  return rows;
}

function readCharter(slide: Slide, section: string): DeckCharter {
  const shapes = slide.shapes;
  const title = textOf(shapes.find((s) => !LABELS.name.test(textOf(s)) && / – /.test(textOf(s))) ?? shapes[0]);
  const rawName = labelled(shapes, LABELS.name).value ?? "";
  const hotThree = /·\s*HOT THREE/i.test(rawName);
  const name = rawName.replace(/\s*·\s*HOT THREE\s*$/i, "").trim();
  const statusText = labelled(shapes, LABELS.status).value;

  // Section headers ("1. Objective", "2. Value", …) bound the regions.
  const sections = new Map<string, SlideShape>();
  for (const s of shapes) {
    const m = SECTION.exec(textOf(s));
    if (m && !sections.has(m[1])) sections.set(m[1], s);
  }
  const s1 = sections.get("1");
  const s2 = sections.get("2");
  const s3 = sections.get("3");
  const s4 = sections.get("4");
  const s5 = sections.get("5");

  let objective: string | null = null;
  if (s1) {
    const bottom = s3?.y ?? Number.POSITIVE_INFINITY;
    const right = s2 ? s2.x - COLUMN_SLACK : Number.POSITIVE_INFINITY;
    const body = shapes.filter((s) => s.y > s1.y && s.y < bottom && s.x < right && !SECTION.test(textOf(s)) && !Object.values(LABELS).some((l) => l.test(textOf(s))));
    objective = blankToNull(body.sort((a, b) => a.y - b.y).map(textOf).join("\n"));
  }

  const headerShapes = (names: string[], region: (s: SlideShape) => boolean) => {
    const found = names.map((n) => shapes.find((s) => textOf(s) === n && region(s)));
    return found.every(Boolean) ? (found as SlideShape[]) : null;
  };
  const midY = s5?.y ?? Number.POSITIVE_INFINITY;
  const depsLeft = s4 ? s4.x - COLUMN_SLACK * 2 : Number.POSITIVE_INFINITY;
  const riskHeaders = headerShapes(GRIDS.risks, (s) => s.y < midY && s.x < depsLeft);
  const depHeaders = headerShapes(GRIDS.dependencies, (s) => s.y < midY);
  const milestoneHeaders = headerShapes(GRIDS.milestones, (s) => s.y > (s5?.y ?? 0));
  const depLeftEdge = depHeaders ? Math.min(...depHeaders.map((h) => h.x)) - COLUMN_SLACK : Number.POSITIVE_INFINITY;
  // Some slides hold the grids as real PowerPoint tables: those win when present.
  const tableRows = (names: string[]) => {
    const t = slide.tables.find((tb) => names.every((n, i) => (tb.rows[0]?.[i] ?? "").trim().toUpperCase() === n));
    return t ? t.rows.slice(1).map((r) => names.map((_, i) => (r[i] ?? "").trim())).filter((r) => r.some(Boolean)) : null;
  };
  const riskRows = tableRows(GRIDS.risks) ?? (riskHeaders ? readGrid(shapes, riskHeaders, midY, depLeftEdge) : []);
  const depRows = tableRows(GRIDS.dependencies) ?? (depHeaders ? readGrid(shapes, depHeaders, midY, Number.POSITIVE_INFINITY) : []);
  const milestoneRows = tableRows(GRIDS.milestones) ?? (milestoneHeaders ? readSideBySide(shapes, GRIDS.milestones, (s) => s.y > (s5?.y ?? 0)) : []);

  return {
    slide: slide.number,
    section,
    title,
    name,
    hotThree,
    aopObjective: labelled(shapes, LABELS.aop).value,
    eltSponsor: labelled(shapes, LABELS.sponsor).value,
    siLead: labelled(shapes, LABELS.lead).value,
    status: readStatus(statusText),
    statusText,
    objective,
    metric: labelled(shapes, LABELS.metric).value,
    baseline: labelled(shapes, LABELS.baseline).value,
    target: labelled(shapes, LABELS.target).value,
    ebitdaValue: labelled(shapes, LABELS.ebitda).value,
    investmentCost: labelled(shapes, LABELS.investment).value,
    risks: riskRows.filter((r) => r[0]).map((r) => ({ risk: r[0], mitigation: blankToNull(r[1]), owner: blankToNull(r[2]) })),
    dependencies: depRows.filter((r) => r[0]).map((r) => ({ need: r[0], fromWhom: blankToNull(r[1]), byWhen: blankToNull(r[2]) })),
    milestones: milestoneRows.filter((r) => r[0]).map((r) => ({ title: r[0], owner: blankToNull(r[1]), due: blankToNull(r[2]) })),
    notes: labelled(shapes, LABELS.confirm).value,
  };
}

const PILLAR_HEAD = /^(.+?)\s+ELT\s+(.+?)\s+·\s+SI lead\s+(.+)$/;

function readPillars(slide: Slide): DeckPillar[] {
  const out: DeckPillar[] = [];
  for (const head of slide.shapes) {
    const m = PILLAR_HEAD.exec(head.paragraphs[0] ?? "");
    if (!m) continue;
    const column = slide.shapes.filter((s) => Math.abs(s.x - head.x) < 120_000 && s.y > head.y).sort((a, b) => a.y - b.y);
    const deliverAt = column.findIndex((s) => /^WHAT THIS PILLAR MUST DELIVER$/i.test(textOf(s)));
    const value = deliverAt >= 0 ? column[deliverAt + 1] : undefined;
    const text = deliverAt >= 0 ? column[deliverAt + 2] : undefined;
    const objectiveShape = slide.shapes
      .filter((s) => s.x > head.x + 120_000 && /^THE OBJECTIVE\s/i.test(s.paragraphs[0] ?? ""))
      .sort((a, b) => a.x - b.x)[0];
    out.push({
      slide: slide.number,
      name: m[1].trim(),
      elt: m[2].trim(),
      leads: m[3].split(/,|\//).map((x) => x.trim()).filter(Boolean),
      deliverValue: value ? blankToNull(value.paragraphs[0]) : null,
      deliverText: text ? blankToNull(text.paragraphs[0]) : null,
      objective: objectiveShape ? blankToNull(objectiveShape.paragraphs[0].replace(/^THE OBJECTIVE\s+/i, "")) : null,
    });
  }
  return out;
}

/** The problem reported for a charter slide skipped for having no initiative name. */
export const NO_NAME = "Charter slide without an initiative name; skipped.";

/** The end of the problem reported for a value dropped as markup; it follows the value's path ("siLead", "risks[0].owner"). */
export const DROPPED_AS_MARKUP = "looks like markup or has control characters; it was left out.";

/** Strings that fail the plain-text rule are dropped (and reported), never stored. */
function scrub<T>(value: T, slide: number, problems: DeckContent["problems"], path = ""): T {
  if (typeof value === "string") {
    if (isPlainText(value)) return value;
    problems.push({ slide, message: `${path || "a value"} ${DROPPED_AS_MARKUP}` });
    return null as T;
  }
  if (Array.isArray(value)) return value.map((v, i) => scrub(v, slide, problems, `${path}[${i}]`)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, slide, problems, path ? `${path}.${k}` : k)])) as T;
  return value;
}

/** Pillar summaries and charters, in deck order. */
export function readDeck(slides: readonly Slide[]): DeckContent {
  const problems: DeckContent["problems"] = [];
  const pillars: DeckPillar[] = [];
  const charters: DeckCharter[] = [];
  let section = "";
  for (const slide of slides) {
    const texts = slide.shapes.map(textOf);
    if (texts.some((t) => LABELS.name.test(t))) {
      const charter = scrub(readCharter(slide, section), slide.number, problems);
      if (!charter.name) problems.push({ slide: slide.number, message: NO_NAME });
      else charters.push(charter);
      continue;
    }
    const found = readPillars(slide);
    if (found.length) {
      pillars.push(...found.map((p) => scrub(p, slide.number, problems)));
      continue;
    }
    // A section divider: one short title and nothing else.
    if (slide.shapes.length === 1 && texts[0].length <= 60 && !texts[0].includes("\n")) section = texts[0];
  }
  return { parser: DECK_PARSER_VERSION, slideCount: slides.length, pillars, charters, problems };
}

// --- 2. Matching to the stored plan -----------------------------------------

export type StoredArea = { code: string; kind: "VALUE_DRIVER" | "ENABLER"; name: string; goal: string; kpiName: string | null; kpiTarget: string | null; owner: string; order: number };
export type StoredSi = { code: string; name: string; areaCode: string | null; sourceKey: string | null; sourceManaged: boolean; retiredAt: Date | null; teamLead: string | null };
export type StoredPlan = {
  planCode: string;
  title: string;
  areas: StoredArea[];
  sis: StoredSi[];
  /** Other codes a new SI must not take (live ones, and any a draft change ever assigned). */
  reservedCodes?: readonly string[];
};

const STOP = new Set(["and", "the", "of", "in", "to", "a", "an", "for", "via", "with", "at", "every", "each", "our", "we", "on", "by", "most", "top"]);
/** Words for matching: lower case, hyphens joined ("roll-out" = "rollout"), stopwords and plural "s" out, cut to 5 letters. */
export function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/(\w)-(\w)/g, "$1$2")
      .split(/[^a-z0-9$]+/)
      .filter((w) => w && !STOP.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
      .map((w) => (w.length > 5 ? w.slice(0, 5) : w)),
  );
}
export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

/** The stored area a pillar or section name means (e.g. "New Unit Adds" → Grow New Units), or null. */
export function matchArea(name: string, areas: readonly StoredArea[]): StoredArea | null {
  let best: StoredArea | null = null;
  let score = 0;
  for (const area of areas) {
    const s = Math.max(similarity(name, area.name), similarity(name, area.code));
    if (s > score) {
      best = area;
      score = s;
    }
  }
  return score >= 0.3 ? best : null;
}

export const NEW_SI = "new";
export type DeckMapping = Record<string, string>; // charter slide → stored SI code, or "new"

/** An admin's earlier choice for a charter in an earlier upload: the charter's pillar and name, and the stored SI it was mapped to. */
export type EarlierMapping = { section: string; name: string; code: string };

const charterKey = (section: string, name: string) => `${[...words(section)].sort().join(" ")}|${[...words(name)].sort().join(" ")}`;

/** Earlier choices from stored extractions (newest first): each charter's mapped SI code, skipping "new". */
export function earlierMappingsFrom(rows: readonly { content: unknown; mapping: unknown }[]): EarlierMapping[] {
  const out: EarlierMapping[] = [];
  for (const row of rows) {
    const charters = (row.content as { charters?: unknown } | null)?.charters;
    const mapping = row.mapping as Record<string, unknown> | null;
    if (!Array.isArray(charters) || !mapping || typeof mapping !== "object") continue;
    for (const c of charters as { slide?: unknown; section?: unknown; name?: unknown }[]) {
      const code = mapping[String(c.slide)];
      if (typeof code !== "string" || code === NEW_SI || typeof c.section !== "string" || typeof c.name !== "string") continue;
      out.push({ section: c.section, name: c.name, code });
    }
  }
  return out;
}

/**
 * One-to-one best name matches within each pillar; the rest are new.
 * An admin's earlier choice for the same charter (same pillar and name, newest
 * upload first) wins over the name match, while that SI is still active in the
 * same pillar and not already taken.
 */
export function suggestMapping(deck: DeckContent, plan: StoredPlan, earlier: readonly EarlierMapping[] = []): DeckMapping {
  const mapping: DeckMapping = {};
  const candidates: { slide: number; code: string; score: number }[] = [];
  const remembered = new Map<string, string>();
  for (const e of earlier) if (!remembered.has(charterKey(e.section, e.name))) remembered.set(charterKey(e.section, e.name), e.code);
  const usedSlides = new Set<number>();
  const usedCodes = new Set<string>();
  for (const c of deck.charters) {
    const code = remembered.get(charterKey(c.section, c.name));
    const area = matchArea(c.section, plan.areas);
    const si = code ? plan.sis.find((s) => s.code === code) : undefined;
    if (!si || si.retiredAt || !area || si.areaCode !== area.code || usedCodes.has(si.code)) continue;
    mapping[c.slide] = si.code;
    usedSlides.add(c.slide);
    usedCodes.add(si.code);
  }
  for (const c of deck.charters) {
    if (usedSlides.has(c.slide)) continue;
    mapping[c.slide] = NEW_SI;
    const area = matchArea(c.section, plan.areas);
    for (const si of plan.sis) {
      if (si.retiredAt || !area || si.areaCode !== area.code) continue;
      const base = similarity(c.name, si.name);
      if (base < 0.25) continue;
      // The same lead only breaks ties between name matches; it never makes one.
      const sameLead = c.siLead && si.teamLead && c.siLead.split(/,|\//)[0].trim() === si.teamLead.split(/,|\//)[0].trim();
      candidates.push({ slide: c.slide, code: si.code, score: base + (sameLead ? 0.01 : 0) });
    }
  }
  // A charter that matches two SIs equally well is left as new: the admin picks.
  const tied = new Set<number>();
  for (const c of deck.charters) {
    const scores = candidates.filter((x) => x.slide === c.slide).map((x) => x.score).sort((a, b) => b - a);
    if (scores.length > 1 && scores[0] - scores[1] < 1e-9) tied.add(c.slide);
  }
  for (const cand of candidates.sort((a, b) => b.score - a.score)) {
    if (tied.has(cand.slide)) continue;
    if (usedSlides.has(cand.slide) || usedCodes.has(cand.code)) continue;
    mapping[cand.slide] = cand.code;
    usedSlides.add(cand.slide);
    usedCodes.add(cand.code);
  }
  return mapping;
}

// --- 3. The export ------------------------------------------------------------

/**
 * Decisions that change what goes into the export: rejected new SIs, and missing
 * SIs kept rather than retired. `keepMissing` keeps every missing SI (the plan
 * draft: retirements come only from explicit notes, see deck-draft.ts).
 */
export type BuildDecisions = { skipSlides: ReadonlySet<number>; keepCodes: ReadonlySet<string>; keepMissing?: boolean };

export type DeckSource = { name: string; revision: string; deckDate: string | null; reviewedBy: string };

export type DeckExportResult = {
  data: CharterExport;
  /** Charter slide → the code it writes (stored or newly assigned). */
  codes: Record<string, string>;
  /** Stored SIs not in the deck: retired (unless kept) and kept. */
  missing: { code: string; name: string; areaCode: string | null; kept: boolean }[];
  /** Charters that cannot go in (no pillar, no sponsor or lead, mapped twice). */
  unplaced: { slide: number; name: string; reason: string }[];
  /** New charters the admin chose not to create (still listed, so the choice can change). */
  skipped: { slide: number; areaCode: string }[];
};

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** "261124 Awayday SI master … v3.pptx" → { revision: "v3", deckDate: "2026-11-24" }. */
export function deckLabels(fileName: string): { revision: string; deckDate: string | null } {
  const revision = /\bv(\d+(?:\.\d+)?)\b/i.exec(fileName)?.[0].toLowerCase() ?? "deck";
  const d = /^(\d{2})(\d{2})(\d{2})\b/.exec(fileName);
  const deckDate = d ? `20${d[1]}-${d[2]}-${d[3]}` : null;
  return { revision, deckDate: deckDate && !Number.isNaN(Date.parse(deckDate)) ? deckDate : null };
}

export function buildDeckExport(deck: DeckContent, plan: StoredPlan, mapping: DeckMapping, decisions: BuildDecisions, source: DeckSource): DeckExportResult {
  const unplaced: DeckExportResult["unplaced"] = [];
  const skipped: DeckExportResult["skipped"] = [];
  const codes: Record<string, string> = {};

  // Areas: the stored ones, with the deck's pillar objective, target and owners.
  const areas = plan.areas.map((area) => {
    const pillar = deck.pillars.find((p) => matchArea(p.name, plan.areas)?.code === area.code);
    if (!pillar) return { ...area };
    const target = [pillar.deliverValue, pillar.deliverText].filter(Boolean).join(" ");
    return {
      ...area,
      goal: pillar.objective ?? area.goal,
      kpiTarget: target || area.kpiTarget,
      owner: [pillar.elt, ...pillar.leads].join(" / "),
    };
  });

  const byCode = new Map(plan.sis.map((si) => [si.code, si]));
  const prefix = `${plan.planCode}-SI-`;
  const taken = [...plan.sis.map((si) => si.code), ...(plan.reservedCodes ?? [])];
  let next = Math.max(0, ...taken.filter((code) => code.startsWith(prefix)).map((code) => Number(code.slice(prefix.length)) || 0)) + 1;
  const usedCodes = new Set<string>();
  const initiatives: CharterExportInitiative[] = [];

  for (const c of deck.charters) {
    const area = matchArea(c.section, plan.areas);
    if (!area) {
      unplaced.push({ slide: c.slide, name: c.name, reason: `section "${c.section}" matches no pillar or enabler` });
      continue;
    }
    if (!c.eltSponsor || !c.siLead) {
      unplaced.push({ slide: c.slide, name: c.name, reason: "no ELT sponsor or SI lead on the slide" });
      continue;
    }
    const choice = mapping[c.slide] ?? NEW_SI;
    let code: string;
    let sourceKey: string;
    if (choice === NEW_SI) {
      if (decisions.skipSlides.has(c.slide)) {
        skipped.push({ slide: c.slide, areaCode: area.code });
        continue;
      }
      code = `${prefix}${String(next++).padStart(3, "0")}`;
      const areaPrefix = plan.sis.find((si) => si.areaCode === area.code && si.sourceKey)?.sourceKey?.split(":")[0] ?? slug(area.code);
      sourceKey = `${areaPrefix}:${slug(c.name)}`;
    } else {
      const stored = byCode.get(choice);
      if (!stored) {
        unplaced.push({ slide: c.slide, name: c.name, reason: `${choice} is not a stored initiative` });
        continue;
      }
      if (usedCodes.has(choice)) {
        unplaced.push({ slide: c.slide, name: c.name, reason: `${choice} is already updated from another slide` });
        continue;
      }
      code = choice;
      sourceKey = stored.sourceKey ?? `${slug(area.code)}:${slug(c.name)}`;
    }
    usedCodes.add(code);
    codes[c.slide] = code;
    const notes = [c.hotThree ? "Hot three." : null, c.notes ? `To confirm with owner: ${c.notes}` : null].filter(Boolean).join(" ");
    initiatives.push({
      code,
      sourceKey,
      areaCode: area.code,
      page: c.slide,
      name: c.name,
      aopObjective: c.aopObjective,
      eltSponsor: c.eltSponsor,
      siLead: c.siLead,
      status: c.status,
      objective: c.objective,
      metric: c.metric,
      baseline: c.baseline,
      target: c.target,
      ebitdaValue: c.ebitdaValue,
      investmentCost: c.investmentCost,
      risks: c.risks,
      dependencies: c.dependencies,
      milestones: c.milestones,
      notes: notes || null,
    });
  }

  const missing = plan.sis
    .filter((si) => si.sourceManaged && !si.retiredAt && !usedCodes.has(si.code))
    .map((si) => ({ code: si.code, name: si.name, areaCode: si.areaCode, kept: decisions.keepMissing === true || decisions.keepCodes.has(si.code) }));
  const today = new Date().toISOString().slice(0, 10);
  const retired = missing
    .filter((m) => !m.kept)
    .map((m) => ({ code: m.code, effectiveDate: source.deckDate ?? today, reason: `Not in ${source.name}; retirement approved by ${source.reviewedBy} in the deck review.` }));

  const data: CharterExport = {
    format: CHARTER_EXPORT_FORMAT,
    formatVersion: CHARTER_EXPORT_VERSION,
    source: { name: source.name, revision: source.revision, exportedAt: today, exportedBy: source.reviewedBy },
    plan: { code: plan.planCode, title: plan.title },
    areas: areas.map(({ code, kind, name, goal, kpiName, kpiTarget, owner, order }) => ({ code, kind, name, goal, kpiName, kpiTarget, owner, order })),
    initiatives,
    retired,
  };
  return { data, codes, missing, unplaced, skipped };
}

// --- 4. Review items ------------------------------------------------------------

/** MISSING: an SI in the plan draft that no slide maps to (the plan draft only). */
export type ItemStatus = "MATCH" | "DIFF" | "NEW" | "RETIRE" | "MISSING" | "UNREADABLE";
export type ReviewItem = {
  key: string;
  slide: number | null;
  subject: string;
  target: string;
  field: string;
  current: string | null;
  incoming: string | null;
  status: ItemStatus;
  /** True when the value is written only with an admin's approval (every DIFF, NEW and RETIRE). */
  needsDecision: boolean;
  /** PARSER (the default), or AI for a value the AI fallback proposed (deck-ai-fill.ts; the plan draft only). */
  origin?: ItemOrigin;
};
export type ItemOrigin = "PARSER" | "AI";

export const FIELD_LABEL: Record<string, string> = {
  name: "Name",
  strategicArea: "Pillar",
  teamLead: "SI lead",
  secondaryLead: "ELT sponsor",
  valueWhenComplete: "Objective",
  quantMetric: "Metric",
  quantTarget: "FY27 target + stretch",
  baseline: "Baseline",
  ebitdaValue: "EBITDA value",
  investmentCost: "Investment cost",
  status: "Status",
  risks: "Risks",
  dependencies: "Dependencies",
  milestones: "Milestones",
  retiredAt: "Retirement",
  kind: "Kind",
  goal: "Objective",
  kpiName: "Measure",
  kpiTarget: "FY27 target",
  owner: "ELT / leads",
  order: "Order",
  target: "Goal line",
};

/** What a new SI from a charter slide would hold, for its review row. */
function newCharterText(c: DeckCharter): string {
  return [
    c.name,
    `SI lead ${c.siLead ?? "?"} · ELT sponsor ${c.eltSponsor ?? "?"}${c.status ? ` · ${c.status}` : ""}`,
    c.metric ? `Metric: ${c.metric}` : null,
    c.target ? `Target: ${c.target}` : null,
    `${c.risks.length} risks · ${c.dependencies.length} dependencies · ${c.milestones.length} milestones`,
  ]
    .filter(Boolean)
    .join("\n");
}

const STATUS_LABEL: Record<string, string> = { ON_TRACK: "On track", AT_RISK: "At risk", OFF_TRACK: "Off track", COMPLETE: "Complete" };

/** A stored or incoming value as review text. Rows become one line each. */
export function showValue(field: string, value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (field === "status") return STATUS_LABEL[String(value)] ?? String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value
      .map((row) => {
        const r = row as Record<string, unknown>;
        const main = String(r.risk ?? r.title ?? "");
        const rest = [r.mitigation, r.owner, r.dueAt ?? r.byWhen].filter((x) => x != null && x !== "").map(String);
        return `• ${main}${rest.length ? ` — ${rest.join(" · ")}` : ""}`;
      })
      .join("\n");
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

export type CurrentValues = Record<string, { fields: Record<SiField, unknown>; tables: Record<Table, unknown[]> }>;

/**
 * One row per value: what is stored, what the deck says, and where it goes.
 * Matches are listed too, so the admin sees the deck was read in full.
 */
export function reviewItems(opts: { plan: ImportPlan; deck: DeckContent; built: DeckExportResult; current: CurrentValues; areaNames: Record<string, string> }): ReviewItem[] {
  const { plan, deck, built, current } = opts;
  const items: ReviewItem[] = [];
  const slideOf = new Map(Object.entries(built.codes).map(([slide, code]) => [code, Number(slide)]));
  const exportItems = new Map(built.data.initiatives.map((i) => [i.code, i]));
  const flagged = new Map(plan.flags.map((f) => [f.key, f]));

  for (const si of plan.initiatives) {
    const slide = slideOf.get(si.code) ?? null;
    const item = exportItems.get(si.code)!;
    const area = opts.areaNames[item.areaCode] ?? item.areaCode;
    if (si.kind === "create") {
      const c = deck.charters.find((x) => x.slide === slide);
      items.push({
        key: `create:slide${slide}`,
        slide,
        subject: `New: ${si.name}`,
        target: `New initiative ${si.code} under ${area}`,
        field: "create",
        current: null,
        incoming: c ? newCharterText(c) : si.name,
        status: "NEW",
        needsDecision: true,
      });
      continue;
    }
    const cur = current[si.code];
    const incomingFields: Record<string, unknown> = {
      name: item.name,
      strategicArea: item.areaCode,
      teamLead: item.siLead,
      secondaryLead: item.eltSponsor,
      valueWhenComplete: item.objective ?? undefined,
      quantMetric: item.metric,
      quantTarget: item.target,
      baseline: item.baseline,
      ebitdaValue: item.ebitdaValue,
      investmentCost: item.investmentCost,
      status: item.status ? STATUS_VALUE[item.status] : undefined,
    };
    const changed = new Set([...si.changes, ...si.held].map((c) => c.field));
    for (const field of SI_FIELDS) {
      const to = incomingFields[field];
      if (to === undefined) continue; // the slide leaves it blank: kept as stored
      const from = cur?.fields[field];
      const key = `${si.code}:${field}`;
      const diff = changed.has(field) || flagged.has(key);
      if (!diff && !same(from, to)) continue; // the importer treats it as an app edit that stands
      items.push({
        key,
        slide,
        subject: `${si.code} ${si.name}`,
        target: `${area} › ${si.code} › ${FIELD_LABEL[field] ?? field}`,
        field,
        current: showValue(field, field === "strategicArea" ? opts.areaNames[String(from)] ?? from : from),
        incoming: showValue(field, field === "strategicArea" ? opts.areaNames[String(to)] ?? to : to),
        status: diff ? "DIFF" : "MATCH",
        needsDecision: diff,
      });
    }
    const tables = incomingTables(item);
    for (const t of si.tables) {
      const key = `${si.code}:${t.table}`;
      const diff = t.write || t.held || flagged.has(key);
      items.push({
        key,
        slide,
        subject: `${si.code} ${si.name}`,
        target: `${area} › ${si.code} › ${FIELD_LABEL[t.table]}`,
        field: t.table,
        current: showValue(t.table, cur?.tables[t.table] ?? []),
        incoming: showValue(t.table, tables[t.table as (typeof TABLES)[number]]),
        status: diff ? "DIFF" : "MATCH",
        needsDecision: diff,
      });
    }
    const restore = flagged.get(`${si.code}:retiredAt`);
    if (restore) {
      items.push({ key: restore.key, slide, subject: `${si.code} ${si.name}`, target: `${area} › ${si.code} › Retirement`, field: "retiredAt", current: `Retired ${String(restore.current)}`, incoming: "Active again", status: "DIFF", needsDecision: true });
    }
  }

  for (const sk of built.skipped) {
    const c = deck.charters.find((x) => x.slide === sk.slide)!;
    items.push({
      key: `create:slide${sk.slide}`,
      slide: sk.slide,
      subject: `New: ${c.name}`,
      target: `New initiative under ${opts.areaNames[sk.areaCode] ?? sk.areaCode}`,
      field: "create",
      current: null,
      incoming: newCharterText(c),
      status: "NEW",
      needsDecision: true,
    });
  }

  for (const m of built.missing) {
    const area = m.areaCode ? (opts.areaNames[m.areaCode] ?? m.areaCode) : "No pillar";
    items.push({
      key: `retire:${m.code}`,
      slide: null,
      subject: `${m.code} ${m.name}`,
      target: `${area} › ${m.code} › Retirement`,
      field: "retire",
      // The text stays the same either way, so the decision survives a refresh: approve retires, reject keeps.
      current: "Active",
      incoming: "Not in the deck. Approve retires it; reject keeps it as stored.",
      status: "RETIRE",
      needsDecision: true,
    });
  }

  const areaFlags = new Map(plan.flags.filter((f) => f.key.startsWith("area:") || f.key.startsWith("kpi:")).map((f) => [f.key, f]));
  for (const area of plan.areas) {
    const pillar = deck.pillars.find((p) => matchArea(p.name, Object.entries(opts.areaNames).map(([code, name]) => ({ code, name }) as StoredArea))?.code === area.code);
    for (const c of [...area.changes, ...area.held]) {
      const key = `area:${area.code}:${c.field}`;
      items.push({ key, slide: pillar?.slide ?? null, subject: opts.areaNames[area.code] ?? area.code, target: `${opts.areaNames[area.code] ?? area.code} › ${FIELD_LABEL[c.field] ?? c.field}`, field: c.field, current: showValue(c.field, c.from), incoming: showValue(c.field, c.to), status: "DIFF", needsDecision: true });
      areaFlags.delete(key);
    }
  }
  for (const kpi of plan.kpis) {
    for (const c of [...kpi.changes, ...kpi.held]) {
      const key = `kpi:${kpi.metricKey}:${c.field}`;
      items.push({ key, slide: null, subject: `Measure ${kpi.metricKey}`, target: `${opts.areaNames[kpi.areaCode] ?? kpi.areaCode} › pillar measure › ${FIELD_LABEL[c.field] ?? c.field}`, field: c.field, current: showValue(c.field, c.from), incoming: showValue(c.field, c.to), status: "DIFF", needsDecision: true });
      areaFlags.delete(key);
    }
  }

  for (const u of built.unplaced) {
    items.push({ key: `unplaced:slide${u.slide}`, slide: u.slide, subject: u.name, target: "Not placed", field: "unplaced", current: null, incoming: u.reason, status: "UNREADABLE", needsDecision: false });
  }
  for (const p of deck.problems) {
    items.push({ key: `problem:slide${p.slide}:${items.length}`, slide: p.slide, subject: `Slide ${p.slide}`, target: "Not read", field: "problem", current: null, incoming: p.message, status: "UNREADABLE", needsDecision: false });
  }
  return items;
}

/** The decisions that shape the export, from the stored item decisions. */
export function buildDecisionsFrom(decided: ReadonlyMap<string, "APPROVE" | "REJECT">): BuildDecisions {
  const skipSlides = new Set<number>();
  const keepCodes = new Set<string>();
  for (const [key, decision] of decided) {
    const create = /^create:slide(\d+)$/.exec(key);
    if (create && decision === "REJECT") skipSlides.add(Number(create[1]));
    const retire = /^retire:(.+)$/.exec(key);
    if (retire && decision === "REJECT") keepCodes.add(retire[1]);
  }
  return { skipSlides, keepCodes };
}

/** Importer decisions from item decisions: approve = accept the deck's value, reject = keep the stored one. */
export function importerDecisions(plan: ImportPlan, decided: ReadonlyMap<string, "APPROVE" | "REJECT">) {
  const accept: string[] = [];
  const keep: string[] = [];
  for (const f of plan.flags) {
    const d = decided.get(f.key);
    if (d === "APPROVE") accept.push(f.key);
    else if (d === "REJECT") keep.push(f.key);
  }
  return { accept, keep };
}

/**
 * Takes out of a plan every change the admin did not approve. The importer
 * writes unflagged changes on its own; here nothing is written without an
 * approval. Returns a new plan.
 */
export function onlyApproved(plan: ImportPlan, decided: ReadonlyMap<string, "APPROVE" | "REJECT">): ImportPlan {
  const ok = (key: string) => decided.get(key) === "APPROVE";
  return {
    ...plan,
    initiatives: plan.initiatives.map((si) => {
      if (si.kind === "create") return si;
      const fields = Object.fromEntries(Object.entries(si.write.fields).filter(([field]) => ok(`${si.code}:${field}`)));
      const tables = si.write.tables.filter((t) => ok(`${si.code}:${t}`));
      return { ...si, write: { fields, tables, restore: si.write.restore && ok(`${si.code}:retiredAt`) } };
    }),
    areas: plan.areas.map((a) => (a.kind === "create" ? a : { ...a, write: Object.fromEntries(Object.entries(a.write).filter(([field]) => ok(`area:${a.code}:${field}`))) })),
    kpis: plan.kpis.map((k) => (k.kind === "create" ? k : { ...k, write: Object.fromEntries(Object.entries(k.write).filter(([field]) => ok(`kpi:${k.metricKey}:${field}`))) })),
    retirements: plan.retirements.map((r) => ({ ...r, write: r.write && ok(`retire:${r.code}`) })),
  };
}
