// The review brief: one Markdown file that carries a month's review narrative,
// its figures and the sources behind each section. Claude (or a person) writes
// it; `lintReviewBrief` checks it; the planner in review-brief-plan.ts compares
// it with what is stored, and nothing is written until an admin applies it.
//
// This module is pure: it parses and checks the text on its own. Checks that
// need the database (metric keys, populations, area codes, source files) are in
// review-brief-plan.ts. The format is documented in docs/review-brief-format.md.
//
// Plain text only. The brief never carries HTML, scripts or templates, and only
// one piece of Markdown emphasis is read: a bold lead at the start of an item.

import { PERIOD_PATTERN, SO_WHAT_LIMITS, SO_WHAT_TONES, isApprovedPillarStatus, type SoWhatToneValue } from "@/lib/review-model";

export const REVIEW_BRIEF_MAX_BYTES = 200_000;
export const BRIEF_MAX_SOURCES = 40;
export const BRIEF_MAX_FIGURE_ROWS = 400;

export type Severity = "error" | "warning";

export type Diagnostic = {
  line: number;
  severity: Severity;
  /** A stable rule name, so a fix can be looked up and a rule discussed. */
  rule: string;
  message: string;
  /** What to change, when the fix is not obvious from the message. */
  hint?: string;
};

export const SOURCE_KINDS = ["link", "sharepoint", "r2", "app", "note"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export type BriefSource = {
  key: string;
  title: string;
  kind: SourceKind | null;
  location: string | null;
  retrieved: string | null;
  covers: string | null;
  line: number;
};

export type BriefItem = { headline: string; body: string | null; tone: SoWhatToneValue | null; line: number };

export type TimeBasis = "MONTHLY" | "YTD" | "LTM" | "POINT_IN_TIME";
export type ComparisonBasis = "ACTUAL" | "BUDGET" | "PRIOR_YEAR";

export type FigureColumn = { header: string; timeBasis: TimeBasis; comparisonBasis: ComparisonBasis };

export type ParsedValue = { value: number; unit: "usd" | "percent" | "points" | "multiple" | "number" };

export type FigureCell = { column: FigureColumn; text: string; parsed: ParsedValue };

export type FigureRow = { label: string | null; metricKey: string; cells: FigureCell[]; line: number };

export type FigureTable = { population: string; rows: FigureRow[]; line: number };

export type SectionKind = "READING" | "SUMMARY" | "FINANCIALS" | "AREA" | "NOTES";

export type BriefSection = {
  kind: SectionKind;
  /** Pillar or Enabler, for AREA sections. */
  areaKind: "PILLAR" | "ENABLER" | null;
  areaCode: string | null;
  heading: string;
  status: string | null;
  sourceKeys: string[];
  items: BriefItem[];
  tables: FigureTable[];
  line: number;
};

export type ReviewBrief = {
  period: string | null;
  preparedBy: string | null;
  dataAsOf: string | null;
  meetingDate: string | null;
  sources: BriefSource[] | null;
  sections: BriefSection[];
};

export type LintResult = { brief: ReviewBrief; diagnostics: Diagnostic[]; ok: boolean };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const FRONT_MATTER_KEYS = ["period", "prepared_by", "data_as_of", "meeting_date"] as const;
const SOURCE_FIELD_KEYS = ["link", "sharepoint", "r2", "app", "note", "retrieved", "covers"] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_KEY = /^S\d{1,3}$/;
// Keys as stored, e.g. FY27:M&A or user_review:cash_cac; the plan checks they exist.
const METRIC_KEY = /^[A-Za-z0-9][A-Za-z0-9_:.&+\/-]{0,119}$/;
const AREA_CODE = /^[A-Za-z0-9&][A-Za-z0-9&_.-]{0,39}$/;
// An HTML tag, comment or entity-encoded tag (named or numeric). Plain "<12%" or "a < b" is fine.
const HTML = /<\/?[a-z!][^>]*>|(?:&lt;|&#0*60;|&#x0*3c;)\/?[a-z]/i;
// A tag opened on one line and closed on a later one: an item's lines are joined when it is stored.
const HTML_ACROSS_LINES = /<\/?[a-z!][^<>\n]*\n[^<>]*>/gi;
const DASHES = new Set(["", "—", "–", "-", "n/a", "na"]);

export const R2_SOURCE_PREFIX = "review-sources/";
export const APP_SOURCE_REF = /^(import-run|extraction-run):[A-Za-z0-9_-]{1,120}$/;

function validDay(text: string): boolean {
  if (!DAY.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** The month a period names, as the short and long names a column header may use. */
function monthNamesFor(period: string | null): string[] {
  if (!period || !PERIOD_PATTERN.test(period)) return [];
  const index = Number(period.slice(5, 7)) - 1;
  return [MONTHS[index], MONTH_NAMES[index]];
}

/**
 * A period column header: the month ("Oct", "October"), the month's budget or
 * prior year, YTD and its budget or prior year, TTM/LTM, or "As of" for a stock
 * measure's point-in-time figure. Anything else is not a period column.
 */
export function figureColumn(header: string, period: string | null): FigureColumn | null {
  const text = header.trim().toLowerCase().replace(/\s+/g, " ");
  const comparison = (rest: string): ComparisonBasis | null =>
    rest === "" ? "ACTUAL" : rest === "budget" || rest === "bud" ? "BUDGET" : rest === "py" || rest === "prior year" ? "PRIOR_YEAR" : null;
  if (text === "ttm" || text === "ltm") return { header, timeBasis: "LTM", comparisonBasis: "ACTUAL" };
  if (text === "as of" || text === "point in time") return { header, timeBasis: "POINT_IN_TIME", comparisonBasis: "ACTUAL" };
  if (text.startsWith("ytd")) {
    const basis = comparison(text.slice(3).trim());
    return basis ? { header, timeBasis: "YTD", comparisonBasis: basis } : null;
  }
  for (const name of monthNamesFor(period)) {
    if (text === name || text.startsWith(`${name} `)) {
      const basis = comparison(text.slice(name.length).trim());
      if (basis) return { header, timeBasis: "MONTHLY", comparisonBasis: basis };
    }
  }
  return null;
}

/**
 * A figure as written in the brief, in base units: "$34.8M" is 34800000, "12.4%"
 * is 12.4, "+0.5 pt" is 0.5, "(1.2)" is -1.2. One number per cell; a cell that
 * holds two figures ("3.9x / 3.5x") is refused rather than half-read.
 */
export function parseFigure(text: string): ParsedValue | null {
  let t = text.trim().replace(/−/g, "-").replace(/,/g, "");
  if (t === "") return null;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1).trim();
  }
  const match = t.match(/^([+-])?\s*(\$)?\s*([+-])?\s*(\d+(?:\.\d+)?|\.\d+)\s*([kmb])?\s*(%|pts?|pp|x)?$/i);
  if (!match) return null;
  const [, sign1, dollar, sign2, digits, scale, suffix] = match;
  if (sign1 && sign2) return null;
  const sign = sign1 ?? sign2;
  if (dollar && suffix) return null;
  if (scale && !dollar && suffix) return null;
  let value = Number(digits);
  if (scale) value *= scale.toLowerCase() === "b" ? 1e9 : scale.toLowerCase() === "m" ? 1e6 : 1e3;
  if (sign === "-") value = -value;
  if (negative) value = -value;
  value = Number(value.toFixed(6));
  const s = suffix?.toLowerCase();
  const unit = dollar ? "usd" : s === "%" ? "percent" : s === "pt" || s === "pts" || s === "pp" ? "points" : s === "x" ? "multiple" : "number";
  return { value, unit };
}

/** An item line's text as a so-what: an optional bold lead, the rest, and an optional `{tone: …}`. */
function parseItem(text: string, line: number, diagnostics: Diagnostic[]): BriefItem | null {
  let rest = text.trim();
  let tone: SoWhatToneValue | null = null;
  const toneMatch = rest.match(/\{\s*tone\s*:\s*([A-Za-z]+)\s*\}\s*$/);
  if (toneMatch) {
    const upper = toneMatch[1].toUpperCase();
    if ((SO_WHAT_TONES as readonly string[]).includes(upper)) tone = upper as SoWhatToneValue;
    else diagnostics.push({ line, severity: "error", rule: "item-tone", message: `Unknown tone "${toneMatch[1]}".`, hint: `Use one of: ${SO_WHAT_TONES.map((t) => t.toLowerCase()).join(", ")}.` });
    rest = rest.slice(0, toneMatch.index).trim();
  } else if (/\{[^}]*\}\s*$/.test(rest)) {
    diagnostics.push({ line, severity: "error", rule: "item-tone", message: "A trailing {…} must be written {tone: positive|warning|negative|neutral}." });
  }
  let headline: string;
  let body: string | null;
  const bold = rest.match(/^\*\*([^]+?)\*\*\s*([^]*)$/);
  if (bold) {
    headline = bold[1].trim();
    body = bold[2].trim() || null;
  } else {
    // No bold lead: the first sentence is the lead, the rest is the text.
    const sentence = rest.match(/^(.{1,200}?[.!?:])\s+(\S[^]*)$/);
    headline = sentence ? sentence[1].trim() : rest;
    body = sentence ? sentence[2].trim() : null;
  }
  if (!headline) {
    diagnostics.push({ line, severity: "error", rule: "item-empty", message: "This item is empty." });
    return null;
  }
  if (/\*\*|__/.test(`${headline} ${body ?? ""}`)) {
    diagnostics.push({ line, severity: "error", rule: "item-markdown", message: "Only the lead may be bold.", hint: "Remove the other ** or __ marks; the review shows plain text." });
  }
  if (headline.length > SO_WHAT_LIMITS.headline) {
    diagnostics.push({ line, severity: "error", rule: "item-length", message: `The lead is ${headline.length} characters; the most is ${SO_WHAT_LIMITS.headline}.` });
  }
  if (body && body.length > SO_WHAT_LIMITS.body) {
    diagnostics.push({ line, severity: "error", rule: "item-length", message: `The text after the lead is ${body.length} characters; the most is ${SO_WHAT_LIMITS.body}.` });
  }
  return { headline, body, tone, line };
}

function splitRow(text: string): string[] {
  const trimmed = text.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function sectionFor(heading: string, line: number, diagnostics: Diagnostic[]): Omit<BriefSection, "status" | "sourceKeys" | "items" | "tables"> | "SOURCES" | null {
  const text = heading.trim();
  const lower = text.toLowerCase();
  if (lower === "sources") return "SOURCES";
  if (lower === "reading" || /^reading\s+[a-z]+$/.test(lower)) return { kind: "READING", areaKind: null, areaCode: null, heading: text, line };
  if (lower === "summary") return { kind: "SUMMARY", areaKind: null, areaCode: null, heading: text, line };
  if (lower === "financials") return { kind: "FINANCIALS", areaKind: null, areaCode: null, heading: text, line };
  if (lower === "data notes") return { kind: "NOTES", areaKind: null, areaCode: null, heading: text, line };
  const area = text.match(/^(pillar|enabler)\s+(\S+)$/i);
  if (area) {
    const code = area[2];
    if (!AREA_CODE.test(code)) {
      diagnostics.push({ line, severity: "error", rule: "heading-area-code", message: `"${code}" is not an area code.`, hint: "Use the area's code from the app, e.g. # Pillar M&A or # Enabler GUEST." });
      return null;
    }
    return { kind: "AREA", areaKind: area[1].toUpperCase() as "PILLAR" | "ENABLER", areaCode: code, heading: text, line };
  }
  diagnostics.push({
    line,
    severity: "error",
    rule: "heading-unknown",
    message: `Unknown section "# ${text}".`,
    hint: "Sections are: # Sources, # Reading, # Summary, # Financials, # Pillar <code>, # Enabler <code>, # Data notes.",
  });
  return null;
}

const sectionId = (section: Pick<BriefSection, "kind" | "areaCode">) => (section.kind === "AREA" ? `AREA:${(section.areaCode ?? "").toUpperCase()}` : section.kind);

/**
 * Parses and checks a brief on its own. Errors block a preview; warnings are
 * shown but do not. Line numbers are 1-based and point at the line to change.
 */
export function lintReviewBrief(text: string): LintResult {
  const diagnostics: Diagnostic[] = [];
  const brief: ReviewBrief = { period: null, preparedBy: null, dataAsOf: null, meetingDate: null, sources: null, sections: [] };
  const done = (): LintResult => {
    diagnostics.sort((a, b) => a.line - b.line || (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
    return { brief, diagnostics, ok: !diagnostics.some((d) => d.severity === "error") };
  };

  if (new TextEncoder().encode(text).length > REVIEW_BRIEF_MAX_BYTES) {
    diagnostics.push({ line: 1, severity: "error", rule: "file-size", message: `The brief is larger than ${REVIEW_BRIEF_MAX_BYTES / 1000} KB.` });
    return done();
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((raw, index) => {
    if (HTML.test(raw)) diagnostics.push({ line: index + 1, severity: "error", rule: "no-html", message: "HTML is not allowed in a brief.", hint: "Write plain text; the review renders it safely as text." });
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw)) diagnostics.push({ line: index + 1, severity: "error", rule: "control-character", message: "This line contains a control character." });
  });
  const joined = lines.join("\n");
  for (const tag of joined.matchAll(HTML_ACROSS_LINES)) {
    diagnostics.push({ line: joined.slice(0, tag.index).split("\n").length, severity: "error", rule: "no-html", message: "HTML is not allowed in a brief (a tag split across lines).", hint: "Write plain text; the review renders it safely as text." });
  }

  // Front matter.
  let i = 0;
  if (lines[0]?.trim() !== "---") {
    diagnostics.push({ line: 1, severity: "error", rule: "front-matter", message: "The brief must start with front matter between --- lines.", hint: "---\nperiod: YYYY-MM\nprepared_by: …\ndata_as_of: YYYY-MM-DD\n---" });
  } else {
    i = 1;
    const seen = new Set<string>();
    for (; i < lines.length && lines[i].trim() !== "---"; i++) {
      const raw = lines[i];
      if (!raw.trim()) continue;
      const m = raw.match(/^([a-z_]+)\s*:\s*(.*)$/);
      if (!m) {
        diagnostics.push({ line: i + 1, severity: "error", rule: "front-matter", message: "Front matter lines are written key: value." });
        continue;
      }
      const [, key, value] = m;
      if (!(FRONT_MATTER_KEYS as readonly string[]).includes(key)) {
        diagnostics.push({ line: i + 1, severity: "error", rule: "front-matter-key", message: `Unknown front matter key "${key}".`, hint: `Keys are: ${FRONT_MATTER_KEYS.join(", ")}.` });
        continue;
      }
      if (seen.has(key)) diagnostics.push({ line: i + 1, severity: "error", rule: "front-matter-duplicate", message: `"${key}" is given twice.` });
      seen.add(key);
      const v = value.trim();
      if (key === "period") {
        if (!PERIOD_PATTERN.test(v)) diagnostics.push({ line: i + 1, severity: "error", rule: "period", message: `"${v}" is not a month.`, hint: "Write the month as YYYY-MM, e.g. 2026-10." });
        else brief.period = v;
      } else if (key === "prepared_by") {
        if (v.length > 120) diagnostics.push({ line: i + 1, severity: "error", rule: "front-matter-length", message: "prepared_by is longer than 120 characters." });
        brief.preparedBy = v || null;
      } else {
        if (v && !validDay(v)) diagnostics.push({ line: i + 1, severity: "error", rule: "day", message: `"${v}" is not a day.`, hint: "Write days as YYYY-MM-DD." });
        else if (key === "data_as_of") brief.dataAsOf = v || null;
        else brief.meetingDate = v || null;
      }
    }
    if (i >= lines.length) diagnostics.push({ line: 1, severity: "error", rule: "front-matter", message: "The front matter is never closed with ---." });
    if (!brief.period && !diagnostics.some((d) => d.rule === "period")) diagnostics.push({ line: 1, severity: "error", rule: "period", message: "The front matter has no period.", hint: "Add period: YYYY-MM." });
    i += 1;
  }

  // Body.
  let current: BriefSection | "SOURCES" | null = null;
  let lastItem: BriefItem | null = null;
  let lastSource: BriefSource | null = null;
  let pendingPopulation: { population: string; line: number } | null = null;
  let table: { population: string; columns: (FigureColumn | "label" | "key" | null)[]; rows: FigureRow[]; line: number; headerSeen: boolean; separatorSeen: boolean } | null = null;
  const seenSections = new Map<string, number>();
  const closeTable = () => {
    if (table && current && current !== "SOURCES") current.tables.push({ population: table.population, rows: table.rows, line: table.line });
    table = null;
  };

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const line = i + 1;
    const trimmed = raw.trim();
    if (!trimmed) {
      lastItem = null;
      closeTable();
      continue;
    }

    const heading = raw.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeTable();
      lastItem = null;
      lastSource = null;
      if (pendingPopulation) diagnostics.push({ line: pendingPopulation.line, severity: "error", rule: "figures-no-table", message: "figures: is not followed by a table." });
      pendingPopulation = null;
      if (heading[1].length !== 1) {
        diagnostics.push({ line, severity: "error", rule: "heading-level", message: "Sections use a single #.", hint: "Write # Summary, not ## Summary." });
        current = null;
        continue;
      }
      const section = sectionFor(heading[2], line, diagnostics);
      if (section === "SOURCES") {
        if (brief.sources) diagnostics.push({ line, severity: "error", rule: "section-duplicate", message: "# Sources is given twice." });
        brief.sources = brief.sources ?? [];
        current = "SOURCES";
        continue;
      }
      if (!section) {
        current = null;
        continue;
      }
      const id = sectionId(section);
      if (seenSections.has(id)) diagnostics.push({ line, severity: "error", rule: "section-duplicate", message: `"# ${section.heading}" is given twice (first on line ${seenSections.get(id)}).` });
      seenSections.set(id, line);
      current = { ...section, status: null, sourceKeys: [], items: [], tables: [] };
      brief.sections.push(current);
      continue;
    }

    if (current === null) {
      diagnostics.push({ line, severity: "error", rule: "outside-section", message: "Text before the first section, or in an unknown section.", hint: "Put it under one of the # sections." });
      continue;
    }

    if (current === "SOURCES") {
      const entry = raw.match(/^-\s+\[([^\]]*)\]\s*(.*)$/);
      if (entry) {
        const [, key, written] = entry;
        // One line is enough: "- [S1] Title https://…" (or an r2 key or app run
        // after the title). The kind is read from the location.
        const inline = inlineSourceLocation(written);
        const title = inline ? inline.title : written;
        if (!SOURCE_KEY.test(key)) diagnostics.push({ line, severity: "error", rule: "source-key", message: `"${key}" is not a source key.`, hint: "Number sources S1, S2, …" });
        if (!title.trim()) diagnostics.push({ line, severity: "error", rule: "source-title", message: `Source ${key} has no title.` });
        if (title.length > 300) diagnostics.push({ line, severity: "error", rule: "source-title", message: `Source ${key}'s title is longer than 300 characters.` });
        if (brief.sources!.some((s) => s.key === key)) diagnostics.push({ line, severity: "error", rule: "source-duplicate", message: `Source ${key} is defined twice.` });
        lastSource = { key, title: title.trim(), kind: inline?.kind ?? null, location: inline?.location ?? null, retrieved: null, covers: null, line };
        brief.sources!.push(lastSource);
        if (inline) checkSourceLocation(lastSource, line, diagnostics);
        continue;
      }
      const field = raw.match(/^\s+(?:-\s+)?([a-z][a-z0-9_]*)\s*:\s*(.*)$/);
      if (field && lastSource) {
        const [, key, value] = field;
        const v = value.trim();
        if (!(SOURCE_FIELD_KEYS as readonly string[]).includes(key)) {
          diagnostics.push({ line, severity: "error", rule: "source-field", message: `Unknown source field "${key}".`, hint: `Fields are: ${SOURCE_FIELD_KEYS.join(", ")}.` });
        } else if (key === "retrieved") {
          if (!validDay(v)) diagnostics.push({ line, severity: "error", rule: "day", message: `"${v}" is not a day.`, hint: "Write days as YYYY-MM-DD." });
          else lastSource.retrieved = v;
        } else if (key === "covers") {
          if (v.length > 1000) diagnostics.push({ line, severity: "error", rule: "source-field", message: "covers is longer than 1,000 characters." });
          lastSource.covers = v || null;
        } else {
          if (lastSource.kind) diagnostics.push({ line, severity: "error", rule: "source-location", message: `Source ${lastSource.key} has more than one location.`, hint: "Give exactly one of link, sharepoint, r2, app or note." });
          lastSource.kind = key as SourceKind;
          lastSource.location = v || null;
          checkSourceLocation(lastSource, line, diagnostics);
        }
        continue;
      }
      diagnostics.push({ line, severity: "error", rule: "source-format", message: "Sources are written - [S1] Title, optionally followed by its link, with indented field: value lines under each if needed." });
      continue;
    }

    // Section body.
    if (!trimmed.startsWith("|")) closeTable();
    const meta = raw.match(/^(status|sources|figures)\s*:\s*(.*)$/i);
    if (meta) {
      lastItem = null;
      const key = meta[1].toLowerCase();
      const value = meta[2].trim();
      if (key === "status") {
        if (current.kind !== "AREA" || current.areaKind !== "PILLAR") diagnostics.push({ line, severity: "error", rule: "status-placement", message: "Only a # Pillar section has a status." });
        else if (current.status !== null) diagnostics.push({ line, severity: "error", rule: "status-duplicate", message: "This section already has a status." });
        else if (value.toLowerCase() !== "calculated" && !isApprovedPillarStatus(value)) {
          diagnostics.push({ line, severity: "error", rule: "status-word", message: `"${value}" does not start with a status word.`, hint: "Start with Ahead, On track, On goal or Behind (wording may follow, e.g. Ahead · CAC off track), or write calculated." });
        } else if (value.length > 80) diagnostics.push({ line, severity: "error", rule: "status-length", message: "The status is longer than 80 characters." });
        else current.status = value;
      } else if (key === "sources") {
        const keys = value.split(/[,\s]+/).filter(Boolean);
        if (keys.length === 0) diagnostics.push({ line, severity: "error", rule: "sources-empty", message: "sources: lists no source keys." });
        for (const k of keys) {
          if (!SOURCE_KEY.test(k)) diagnostics.push({ line, severity: "error", rule: "source-key", message: `"${k}" is not a source key.`, hint: "Cite sources by key, e.g. sources: S1, S3." });
          else if (current.sourceKeys.includes(k)) diagnostics.push({ line, severity: "warning", rule: "source-cited-twice", message: `${k} is cited twice.` });
          else current.sourceKeys.push(k);
        }
      } else {
        if (current.kind !== "AREA" && current.kind !== "FINANCIALS" && current.kind !== "SUMMARY") diagnostics.push({ line, severity: "error", rule: "figures-placement", message: "Figures belong under # Summary, # Financials or an area section." });
        if (!value) diagnostics.push({ line, severity: "error", rule: "figures-population", message: "figures: needs the population the table's figures belong to.", hint: "e.g. figures: Finance reported" });
        pendingPopulation = { population: value, line };
      }
      continue;
    }

    if (trimmed.startsWith("|")) {
      lastItem = null;
      const cells = splitRow(trimmed);
      if (!table) {
        if (!pendingPopulation) {
          diagnostics.push({ line, severity: "error", rule: "table-no-population", message: "A figure table needs a figures: <population> line right above it." });
          pendingPopulation = { population: "", line };
        }
        table = { population: pendingPopulation.population, columns: [], rows: [], line, headerSeen: false, separatorSeen: false };
        pendingPopulation = null;
      }
      if (!table.headerSeen) {
        table.headerSeen = true;
        table.columns = cells.map((header) => {
          const h = header.toLowerCase();
          if (h === "metric") return "label";
          if (h === "key") return "key";
          const column = figureColumn(header, brief.period);
          if (!column) {
            const months = monthNamesFor(brief.period);
            diagnostics.push({
              line,
              severity: "error",
              rule: "table-column",
              message: `"${header}" is not a figure column.`,
              hint: `Columns are Metric, Key, then ${months[0] ? `${months[0][0].toUpperCase()}${months[0].slice(1)}, ${months[0][0].toUpperCase()}${months[0].slice(1)} budget, ${months[0][0].toUpperCase()}${months[0].slice(1)} PY, ` : "the month, its budget and PY, "}YTD, YTD budget, YTD PY, TTM and As of. Goals are not figures; they live on the measure.`,
            });
          }
          return column;
        });
        if (!table.columns.includes("key")) diagnostics.push({ line, severity: "error", rule: "table-key-column", message: "A figure table needs a Key column with each metric's key.", hint: "Use list_review_metrics to look up keys." });
        const seen = new Set<string>();
        for (const column of table.columns) {
          if (column && typeof column === "object") {
            const id = `${column.timeBasis}/${column.comparisonBasis}`;
            if (seen.has(id)) diagnostics.push({ line, severity: "error", rule: "table-column-duplicate", message: `Two columns hold the same figure (${column.header}).` });
            seen.add(id);
          }
        }
        continue;
      }
      if (!table.separatorSeen) {
        if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
          table.separatorSeen = true;
          continue;
        }
        diagnostics.push({ line, severity: "error", rule: "table-separator", message: "The header row must be followed by a |---|---| line." });
        table.separatorSeen = true;
      }
      if (cells.length !== table.columns.length) {
        diagnostics.push({ line, severity: "error", rule: "table-row-width", message: `This row has ${cells.length} cells; the header has ${table.columns.length}.` });
        continue;
      }
      let label: string | null = null;
      let metricKey = "";
      const rowCells: FigureCell[] = [];
      cells.forEach((cell, index) => {
        const column = table!.columns[index];
        if (column === "label") label = cell || null;
        else if (column === "key") metricKey = cell;
        else if (column && !DASHES.has(cell.toLowerCase())) {
          const parsed = parseFigure(cell);
          if (!parsed) diagnostics.push({ line, severity: "error", rule: "figure-value", message: `"${cell}" is not one figure.`, hint: "Write one number with its unit: $34.8M, 12.4%, +0.5 pt, 3,340, 3.9x. Split a cell that holds two figures into two metrics." });
          else rowCells.push({ column, text: cell, parsed });
        }
      });
      if (!METRIC_KEY.test(metricKey)) {
        diagnostics.push({ line, severity: "error", rule: "figure-key", message: metricKey ? `"${metricKey}" is not a metric key.` : "This row has no metric key.", hint: "Use the key exactly as list_review_metrics gives it, e.g. FY27:M&A or user_review:cash_cac." });
        continue;
      }
      if (table.rows.some((row) => row.metricKey === metricKey)) diagnostics.push({ line, severity: "error", rule: "figure-key-duplicate", message: `${metricKey} appears twice in this table.` });
      if (rowCells.length === 0) diagnostics.push({ line, severity: "warning", rule: "figure-row-empty", message: `${metricKey} has no figures.` });
      table.rows.push({ label, metricKey, cells: rowCells, line });
      continue;
    }

    const item = raw.match(/^[-*]\s+(.*)$/);
    if (item) {
      lastItem = parseItem(item[1], line, diagnostics);
      if (lastItem) current.items.push(lastItem);
      continue;
    }
    if (/^\s+\S/.test(raw) && lastItem) {
      // A wrapped item continues on an indented line.
      lastItem.body = lastItem.body ? `${lastItem.body} ${trimmed}` : trimmed;
      if (lastItem.body.length > SO_WHAT_LIMITS.body) diagnostics.push({ line, severity: "error", rule: "item-length", message: `The item's text is longer than ${SO_WHAT_LIMITS.body} characters.` });
      continue;
    }
    diagnostics.push({ line, severity: "error", rule: "loose-text", message: "Text that is not an item, a table or a status/sources/figures line.", hint: "Start the line with - to make it an item, or indent it to continue the item above." });
  }
  closeTable();
  if (pendingPopulation) diagnostics.push({ line: pendingPopulation.line, severity: "error", rule: "figures-no-table", message: "figures: is not followed by a table." });

  // Whole-file rules.
  const sources = brief.sources ?? [];
  if (sources.length > BRIEF_MAX_SOURCES) diagnostics.push({ line: 1, severity: "error", rule: "source-count", message: `More than ${BRIEF_MAX_SOURCES} sources.` });
  for (const source of sources) {
    // A title alone is a valid source: it is kept as a note with no location.
    if (!source.kind) source.kind = "note";
    if (source.kind === "note") diagnostics.push({ line: source.line, severity: "warning", rule: "source-no-location", message: `Source ${source.key} has no link or file${source.location ? ", only a note" : ""}.`, hint: "Put its https link, SharePoint link or uploaded r2 key after the title, if it has one." });
  }
  const defined = new Set(sources.map((s) => s.key));
  const cited = new Set<string>();
  let rows = 0;
  for (const section of brief.sections) {
    for (const key of section.sourceKeys) {
      cited.add(key);
      if (!defined.has(key)) diagnostics.push({ line: section.line, severity: "error", rule: "source-undefined", message: `"# ${section.heading}" cites ${key}, which # Sources does not define.` });
    }
    const hasContent = section.items.length > 0 || section.tables.length > 0 || section.status !== null;
    if (!hasContent) diagnostics.push({ line: section.line, severity: "warning", rule: "section-empty", message: `"# ${section.heading}" is empty; applying it clears that section.` });
    if (hasContent && section.kind !== "NOTES" && section.sourceKeys.length === 0) {
      diagnostics.push({ line: section.line, severity: "warning", rule: "section-uncited", message: `"# ${section.heading}" cites no sources.`, hint: "Add sources: S1, … under the heading." });
    }
    if (section.items.length > SO_WHAT_LIMITS.perScope) diagnostics.push({ line: section.line, severity: "error", rule: "item-count", message: `"# ${section.heading}" has ${section.items.length} items; the most is ${SO_WHAT_LIMITS.perScope}.` });
    for (const t of section.tables) rows += t.rows.length;
  }
  if (rows > BRIEF_MAX_FIGURE_ROWS) diagnostics.push({ line: 1, severity: "error", rule: "figure-count", message: `More than ${BRIEF_MAX_FIGURE_ROWS} figure rows.` });
  for (const source of sources) {
    if (!cited.has(source.key)) diagnostics.push({ line: source.line, severity: "warning", rule: "source-uncited", message: `Source ${source.key} is not cited by any section.` });
  }
  if (brief.sections.length === 0) diagnostics.push({ line: 1, severity: "error", rule: "no-sections", message: "The brief has no sections." });
  return done();
}

/** "Title https://…" → the title and its location, when the line ends with one. */
function inlineSourceLocation(written: string): { title: string; kind: SourceKind; location: string } | null {
  const match = written.match(/^(.*?)\s*(?:—|-|\|)?\s*<?(https:\/\/\S+?|review-sources\/\S+|(?:import|extraction)-run:[A-Za-z0-9_-]+)>?\s*$/);
  if (!match || !match[1].trim()) return null;
  const location = match[2];
  let kind: SourceKind = "link";
  if (location.startsWith(R2_SOURCE_PREFIX)) kind = "r2";
  else if (/^(import|extraction)-run:/.test(location)) kind = "app";
  else {
    try {
      if (/(^|\.)sharepoint\.com$/i.test(new URL(location).hostname)) kind = "sharepoint";
    } catch {
      // checkSourceLocation reports the bad URL.
    }
  }
  return { title: match[1].trim(), kind, location };
}

function checkSourceLocation(source: BriefSource, line: number, diagnostics: Diagnostic[]) {
  const v = source.location ?? "";
  const fail = (message: string, hint?: string) => diagnostics.push({ line, severity: "error", rule: "source-location", message, hint });
  if (!v) return fail(`Source ${source.key}'s ${source.kind} is empty.`);
  if (v.length > 2000) return fail("The location is longer than 2,000 characters.");
  if (source.kind === "link" || source.kind === "sharepoint") {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      return fail(`"${v}" is not a URL.`);
    }
    if (url.protocol !== "https:") return fail("Links must use https.");
    if (url.username || url.password) return fail("Links must not carry a user name or password.");
    if (source.kind === "sharepoint" && !/(^|\.)sharepoint\.com$/i.test(url.hostname)) return fail(`"${url.hostname}" is not a SharePoint host.`, "Use link: for other sites.");
    if (source.kind === "link" && /(^|\.)sharepoint\.com$/i.test(url.hostname)) {
      diagnostics.push({ line, severity: "warning", rule: "source-kind", message: "This is a SharePoint link.", hint: "Write it as sharepoint: so it is labelled as one." });
    }
  } else if (source.kind === "r2") {
    if (!v.startsWith(R2_SOURCE_PREFIX) || v.includes("..") || !/^[A-Za-z0-9._/-]+$/.test(v)) {
      return fail(`"${v}" is not a review source file key.`, `Upload the file on Admin › Review brief and use the key it shows (it starts with ${R2_SOURCE_PREFIX}).`);
    }
  } else if (source.kind === "app") {
    if (!APP_SOURCE_REF.test(v)) return fail(`"${v}" is not an app reference.`, "Use import-run:<id> for an SI import or extraction-run:<id> for a KPI ingestion run.");
  }
}

/** The review so-what scope a section writes, for an area the code as the app stores it. */
export function sectionScope(section: BriefSection, areaCode?: string): string {
  if (section.kind === "AREA") return areaCode ?? section.areaCode ?? "";
  return section.kind;
}

/** Diagnostics as the lines a terminal or MCP client shows. */
export function formatDiagnostics(diagnostics: readonly Diagnostic[], file = "brief"): string {
  return diagnostics.map((d) => `${file}:${d.line}: ${d.severity} [${d.rule}] ${d.message}${d.hint ? `\n    fix: ${d.hint}` : ""}`).join("\n");
}
