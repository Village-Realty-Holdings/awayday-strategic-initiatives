import { parseNumber } from "@/lib/review-format";
import { parseFigure, type ReviewBrief } from "@/lib/review-brief";
import type { BriefPlan, BriefState, PlanSoWhat, PlannedFigure } from "@/lib/review-brief-plan";
import { FINANCIALS_SCOPE, NOTES_SCOPE, READING_SCOPE, SUMMARY_SCOPE } from "@/lib/review-model";

// What the monthly review shows now, next to a brief, section by section. Pure:
// it reads a brief, the stored state and the plan the apply path already makes,
// so the comparison and an apply can never disagree about what differs.

export const COMPARE_STATUSES = ["matches", "differs", "missing-in-review", "missing-in-brief"] as const;
export type CompareStatus = (typeof COMPARE_STATUSES)[number];
export const COMPARE_STATUS_LABEL: Record<CompareStatus, string> = {
  matches: "Matches",
  differs: "Differs",
  "missing-in-review": "Only in the brief",
  "missing-in-brief": "Only in the review",
};

export type CompareRow = {
  id: string;
  section: string;
  kind: "text" | "status" | "figure";
  label: string;
  review: string | null;
  brief: string | null;
  status: CompareStatus;
  /** Brief source keys the section cites. */
  sources: string[];
  /** The fixed source the stored figure came from (an import or another document). */
  fixedSource: string | null;
  /** For a differing figure: the gap in the brief's unit, e.g. "+$0.1M". */
  gap: string | null;
};

/** A note from a fixed data source on one section, e.g. "12 figures match the October import". */
export type SectionNote = { section: string; source: string; status: CompareStatus; text: string };

export type BriefComparison = {
  period: string;
  rows: CompareRow[];
  notes: SectionNote[];
  sections: string[];
  /** Filter options: brief source keys with titles, then fixed sources. */
  sourceOptions: { value: string; label: string }[];
  counts: Record<CompareStatus, number>;
};

const SCOPE_HEADING: Record<string, string> = {
  [READING_SCOPE]: "Reading",
  [SUMMARY_SCOPE]: "Summary",
  [FINANCIALS_SCOPE]: "Financials",
  [NOTES_SCOPE]: "Data notes",
};

const itemsText = (items: PlanSoWhat[]) => (items.length ? items.map((i) => `${i.headline}${i.body ? ` ${i.body}` : ""}`).join("\n") : null);

/** The gap between a stored value and the brief's figure, in the brief's own unit and precision ("+$0.1M"). */
export function figureGap(stored: string, brief: string): string | null {
  const a = parseFigure(stored)?.value ?? parseNumber(stored);
  const parsed = parseFigure(brief);
  if (a == null || !parsed) return null;
  const gap = parsed.value - a;
  const decimals = brief.match(/\d+(?:\.(\d+))?/)?.[1]?.length ?? 0;
  const sign = gap > 0 ? "+" : gap < 0 ? "−" : "";
  const abs = Math.abs(gap);
  const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (parsed.unit === "usd") {
    const scaleChar = brief.match(/\d\s*([kmb])\b/i)?.[1]?.toUpperCase() ?? "";
    const scale = scaleChar === "M" ? 1e6 : scaleChar === "K" ? 1e3 : scaleChar === "B" ? 1e9 : 1;
    return `${sign}$${fmt(abs / scale)}${scaleChar}`;
  }
  if (parsed.unit === "percent" || parsed.unit === "points") return `${sign}${fmt(abs)} pt`;
  if (parsed.unit === "multiple") return `${sign}${fmt(abs)}x`;
  return `${sign}${fmt(abs)}`;
}

function figureSource(figure: PlannedFigure): string | null {
  if (!figure.existing) return null;
  if (figure.existing.fromBrief) return "An earlier brief";
  return figure.existing.source ?? "Another document";
}

function textStatus(review: string | null, brief: string | null, same: boolean): CompareStatus {
  if (!review) return brief ? "missing-in-review" : "matches";
  if (!brief) return "missing-in-brief";
  return same ? "matches" : "differs";
}

export function compareReviewBrief(brief: ReviewBrief, state: BriefState, plan: BriefPlan): BriefComparison {
  const rows: CompareRow[] = [];
  const briefScopes = new Set(plan.sections.map((s) => s.scope));

  // Text: each brief section against what the review shows for it.
  for (const s of plan.sections) {
    const review = itemsText(s.before);
    const text = itemsText(s.after);
    const status = textStatus(review, text, JSON.stringify(s.before) === JSON.stringify(s.after));
    rows.push({ id: `text:${s.scope}`, section: s.heading, kind: "text", label: "So-whats", review, brief: text, status, sources: s.citationsAfter, fixedSource: null, gap: null });
  }
  // Review sections the brief leaves out.
  const areaByCode = new Map(state.areas.map((a) => [a.code, a]));
  for (const [scope, items] of Object.entries(state.soWhats)) {
    if (briefScopes.has(scope) || items.length === 0) continue;
    const area = areaByCode.get(scope);
    const heading = SCOPE_HEADING[scope] ?? (area ? `${area.kind === "VALUE_DRIVER" ? "Pillar" : "Enabler"} ${area.code}` : scope);
    rows.push({ id: `text:${scope}`, section: heading, kind: "text", label: "So-whats", review: itemsText(items), brief: null, status: "missing-in-brief", sources: state.citations[scope] ?? [], fixedSource: null, gap: null });
  }

  // Statuses for the pillars the brief rates.
  for (const section of brief.sections) {
    if (section.kind !== "AREA" || section.status === null) continue;
    const area = state.areas.find((a) => a.code.toLowerCase() === (section.areaCode ?? "").toLowerCase());
    if (!area) continue;
    const next = section.status.toLowerCase() === "calculated" ? null : section.status;
    const current = state.statuses[area.id] ?? null;
    rows.push({
      id: `status:${area.code}`,
      section: section.heading,
      kind: "status",
      label: "Status",
      review: current ?? "Calculated",
      brief: next ?? "Calculated",
      status: current === next ? "matches" : "differs",
      sources: section.sourceKeys,
      fixedSource: null,
      gap: null,
    });
  }

  // Figures, with the fixed source each stored value came from.
  const citedBy = new Map(plan.sections.map((s) => [s.heading, s.citationsAfter]));
  for (const f of plan.figures) {
    const status: CompareStatus = f.action === "unchanged" ? "matches" : f.action === "create" ? "missing-in-review" : "differs";
    rows.push({
      id: `figure:${f.id}`,
      section: f.section,
      kind: "figure",
      label: `${f.label} · ${f.column}`,
      review: f.existing?.value ?? null,
      brief: f.text,
      status,
      sources: citedBy.get(f.section) ?? [],
      fixedSource: figureSource(f),
      gap: status === "differs" && f.existing ? figureGap(f.existing.value, f.text) : null,
    });
  }

  // Section notes from fixed sources: how many of the section's figures each
  // source backs, and which differ.
  const notes: SectionNote[] = [];
  const groups = new Map<string, { section: string; source: string; matches: number; differs: CompareRow[] }>();
  for (const row of rows) {
    if (row.kind !== "figure" || !row.fixedSource) continue;
    const key = JSON.stringify([row.section, row.fixedSource]);
    const group = groups.get(key) ?? { section: row.section, source: row.fixedSource, matches: 0, differs: [] };
    if (row.status === "matches") group.matches++;
    else if (row.status === "differs") group.differs.push(row);
    groups.set(key, group);
  }
  for (const g of groups.values()) {
    if (g.differs.length) {
      const detail = g.differs
        .slice(0, 3)
        .map((r) => `${r.label}: ${r.review} stored, ${r.brief} in the brief${r.gap ? ` (${r.gap})` : ""}`)
        .join("; ");
      const more = g.differs.length > 3 ? `; ${g.differs.length - 3} more` : "";
      notes.push({ section: g.section, source: g.source, status: "differs", text: `From ${g.source}: ${g.differs.length} figure${g.differs.length === 1 ? " differs" : "s differ"} from the brief. ${detail}${more}.` });
    }
    if (g.matches) notes.push({ section: g.section, source: g.source, status: "matches", text: `From ${g.source}: ${g.matches} figure${g.matches === 1 ? " matches" : "s match"} the brief.` });
  }

  const briefSources = plan.sources.after ?? plan.sources.before;
  const fixed = [...new Set(rows.map((r) => r.fixedSource).filter((s): s is string => Boolean(s)))].sort();
  const counts = Object.fromEntries(COMPARE_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])) as Record<CompareStatus, number>;
  return {
    period: state.period,
    rows,
    notes,
    sections: [...new Set(rows.map((r) => r.section))],
    sourceOptions: [...briefSources.map((s) => ({ value: s.key, label: `${s.key} ${s.title}` })), ...fixed.map((s) => ({ value: `fixed:${s}`, label: s }))],
    counts,
  };
}

export type CompareFilter = { section?: string; source?: string; status?: string };

/** Rows and notes that pass the filters. `source` is a brief key (S1) or fixed:<source name>. */
export function filterComparison(c: Pick<BriefComparison, "rows" | "notes">, filter: CompareFilter) {
  const fixed = filter.source?.startsWith("fixed:") ? filter.source.slice("fixed:".length) : null;
  const sectionOk = (s: string) => !filter.section || s === filter.section;
  const statusOk = (s: CompareStatus) => !filter.status || s === filter.status;
  return {
    rows: c.rows.filter((r) => sectionOk(r.section) && statusOk(r.status) && (!filter.source || (fixed ? r.fixedSource === fixed : r.sources.includes(filter.source)))),
    // Notes come from fixed sources, so a brief-source filter hides them.
    notes: c.notes.filter((n) => sectionOk(n.section) && statusOk(n.status) && (!filter.source || n.source === fixed)),
  };
}
