// Compares a linted review brief with what is stored and works out exactly what
// applying it would change. `planReviewBrief` is pure (state in, plan out) so
// every rule is testable without a database; review-brief-apply.ts loads the
// state, re-plans at apply time and refuses if anything moved since the preview.
//
// Rules a plan enforces:
// - A section in the brief replaces that section's so-whats and citations; a
//   section the brief leaves out is not touched. # Sources replaces the month's
//   source list.
// - A figure is identified the way KpiObservation identifies facts: metric,
//   month, time basis, comparison basis and population. A figure that matches
//   the stored one at the precision the brief writes it is left alone, so a
//   rounded "$34.8M" never overwrites a more precise stored value.
// - A figure that differs from one loaded from another document is a conflict.
//   It is written only when the applier accepts it by its id, and the stored
//   figure is superseded, never deleted.

import { createHash } from "node:crypto";
import { metricKind, parseNumber, type MetricKind } from "@/lib/review-format";
import { NOTES_SCOPE, READING_SCOPE, SUMMARY_SCOPE, FINANCIALS_SCOPE, type SoWhatToneValue } from "@/lib/review-model";
import { isAttachedKind } from "@/lib/review-source-kinds";
import { APP_SOURCE_REF, lintReviewBrief, parseFigure, type BriefSection, type Diagnostic, type FigureCell, type ReviewBrief, type SourceKind } from "@/lib/review-brief";

export const BRIEF_SOURCE_CATEGORY = "REVIEW_BRIEF";
export const briefSourceRef = (period: string) => `review-brief:${period}`;

export type PlanArea = { id: string; code: string; kind: "VALUE_DRIVER" | "ENABLER" };
export type PlanMetric = { id: string; metricKey: string; name: string; unit: string | null; displayFormat: string | null };
export type PlanPopulation = { reportingScope: string; entityScope: string; label: string };
export type PlanObservation = {
  id: string;
  kpiId: string;
  value: string;
  timeBasis: string | null;
  comparisonBasis: string | null;
  reportingScope: string | null;
  entityScope: string | null;
  entityId: string | null;
  publicationState: string;
  sourceRef: string | null;
  sourceCategory: string | null;
  sourceDocumentName: string | null;
  revision: number;
};
export type PlanSoWhat = { headline: string; body: string | null; tone: SoWhatToneValue | null };
export type PlanSource = { key: string; title: string; kind: string; location: string | null; retrieved: string | null; covers: string | null };

/** Everything the planner compares the brief with, for the brief's month. */
export type BriefState = {
  period: string;
  published: boolean;
  details: { preparedBy: string | null; dataAsOf: string | null; meetingDate: string | null };
  areas: PlanArea[];
  soWhats: Record<string, PlanSoWhat[]>;
  citations: Record<string, string[]>;
  statuses: Record<string, string | null>;
  sources: PlanSource[];
  metrics: PlanMetric[];
  populations: PlanPopulation[];
  /** Approved observations for the brief's metrics and month, plus the brief's own rows in any state. */
  observations: PlanObservation[];
  /** R2 keys uploaded for this month, and app references that resolve. */
  sourceFiles: string[];
  appRefs: string[];
};

export type FigureAction = "create" | "revise" | "unchanged" | "conflict";

export type PlannedFigure = {
  /** Stable id of the fact; a conflict is accepted by this id. */
  id: string;
  metricKey: string;
  kpiId: string;
  label: string;
  section: string;
  line: number;
  population: string;
  reportingScope: string;
  entityScope: string;
  timeBasis: string;
  comparisonBasis: string;
  column: string;
  text: string;
  value: string;
  action: FigureAction;
  /** The stored figure it matches, revises or would replace. */
  existing: { id: string; value: string; source: string | null; fromBrief: boolean } | null;
};

export type PlannedSection = {
  scope: string;
  heading: string;
  line: number;
  before: PlanSoWhat[];
  after: PlanSoWhat[];
  citationsBefore: string[];
  citationsAfter: string[];
  changed: boolean;
};

export type BriefPlan = {
  ok: boolean;
  period: string | null;
  diagnostics: Diagnostic[];
  details: { field: "preparedBy" | "dataAsOf" | "meetingDate"; before: string | null; after: string | null }[];
  sections: PlannedSection[];
  statuses: { areaId: string; areaCode: string; before: string | null; after: string | null }[];
  sources: { changed: boolean; before: PlanSource[]; after: PlanSource[] | null };
  figures: PlannedFigure[];
  counts: { create: number; revise: number; unchanged: number; conflict: number };
  /** Changes nothing when applied. */
  empty: boolean;
  /** Fingerprint of the brief and every stored value compared; apply refuses when it differs. */
  planHash: string;
};

const normalise = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const sameSoWhats = (a: PlanSoWhat[], b: PlanSoWhat[]) => JSON.stringify(a) === JSON.stringify(b);

const UNITS: Record<MetricKind, readonly FigureCell["parsed"]["unit"][]> = {
  currency: ["usd"],
  percent: ["percent"],
  points: ["points"],
  count: ["number"],
  number: ["number", "multiple"],
};
const UNIT_EXAMPLE: Record<MetricKind, string> = { currency: "$34.8M", percent: "12.4%", points: "+0.5 pt", count: "3,340", number: "4.64 or 3.9x" };

/** True when `stored` reads the same as the brief's text at the precision the brief writes it. */
export function matchesAtPrecision(stored: string, cell: Pick<FigureCell, "text" | "parsed">): boolean {
  // Stored values may be plain numbers or display text ("+0.8 pt", "$34.8M").
  const value = parseFigure(stored)?.value ?? parseNumber(stored);
  if (value == null) return false;
  const digits = cell.text.match(/\d+(?:\.(\d+))?/);
  const decimals = digits?.[1]?.length ?? 0;
  const scaleMatch = cell.text.match(/\d\s*([kmb])/i);
  const scale = scaleMatch ? (scaleMatch[1].toLowerCase() === "b" ? 1e9 : scaleMatch[1].toLowerCase() === "m" ? 1e6 : 1e3) : 1;
  const round = (n: number) => Math.round((n / scale) * 10 ** decimals);
  return round(value) === round(cell.parsed.value);
}

function resolvePopulation(text: string, populations: readonly PlanPopulation[]): PlanPopulation | null {
  const raw = text.trim();
  const pair = raw.match(/^([A-Z0-9_]+)\s*[|/]\s*([A-Z0-9_]+)$/);
  if (pair) return populations.find((p) => p.reportingScope === pair[1] && p.entityScope === pair[2]) ?? null;
  const key = normalise(raw);
  const matches = populations.filter((p) => normalise(p.label) === key);
  return matches.length === 1 ? matches[0] : null;
}

function sectionScopeFor(section: BriefSection, area: PlanArea | null): string | null {
  if (section.kind === "READING") return READING_SCOPE;
  if (section.kind === "SUMMARY") return SUMMARY_SCOPE;
  if (section.kind === "FINANCIALS") return FINANCIALS_SCOPE;
  if (section.kind === "NOTES") return NOTES_SCOPE;
  return area?.code ?? null;
}

const factId = (metricKey: string, f: { timeBasis: string; comparisonBasis: string; reportingScope: string; entityScope: string }) =>
  `${metricKey}|${f.timeBasis}|${f.comparisonBasis}|${f.reportingScope}|${f.entityScope}`;

/** The plan for a brief against stored state. Lint errors and data errors both make it not ok. */
export function planReviewBrief(text: string, state: BriefState | null): BriefPlan {
  const lint = lintReviewBrief(text);
  const diagnostics: Diagnostic[] = [...lint.diagnostics];
  const brief: ReviewBrief = lint.brief;
  const err = (line: number, rule: string, message: string, hint?: string) => diagnostics.push({ line, severity: "error", rule, message, hint });

  const plan: Omit<BriefPlan, "planHash" | "ok" | "counts" | "empty"> = {
    period: brief.period,
    diagnostics,
    details: [],
    sections: [],
    statuses: [],
    sources: { changed: false, before: state?.sources ?? [], after: null },
    figures: [],
  };

  if (state && brief.period && state.period === brief.period) {
    if (state.published) err(1, "month-published", `${brief.period} is published.`, "Unpublish the month on the review editor before applying a brief.");

    // Details: only fields the front matter states.
    const details: [BriefPlan["details"][number]["field"], string | null][] = [];
    if (brief.preparedBy !== null) details.push(["preparedBy", brief.preparedBy]);
    if (brief.dataAsOf !== null) details.push(["dataAsOf", brief.dataAsOf]);
    if (brief.meetingDate !== null) details.push(["meetingDate", brief.meetingDate]);
    for (const [field, after] of details) {
      const before = state.details[field];
      if (before !== after) plan.details.push({ field, before, after });
    }

    // Sources.
    const fileKeys = new Set(state.sourceFiles);
    const appRefs = new Set(state.appRefs);
    if (brief.sources) {
      for (const source of brief.sources) {
        if (source.kind === "r2" && source.location && !fileKeys.has(source.location)) {
          err(source.line, "source-file-missing", `No file ${source.location} is uploaded for ${brief.period}.`, "Upload it on Admin › Review brief, then cite the key it shows.");
        }
        if (source.kind === "app" && source.location && APP_SOURCE_REF.test(source.location) && !appRefs.has(source.location)) {
          err(source.line, "source-app-missing", `${source.location} does not exist in the app.`);
        }
      }
      // A source the brief gives no link or file for keeps the file or link an
      // editor attached on Admin › Review brief, so re-applying a brief never drops one.
      const storedByKey = new Map(state.sources.map((s) => [s.key, s]));
      const after: PlanSource[] = brief.sources.map((s) => {
        const kind = s.kind ?? "note";
        const stored = storedByKey.get(s.key);
        const keep = kind === "note" && stored && isAttachedKind(stored.kind) && stored.location;
        return { key: s.key, title: s.title, kind: keep ? stored.kind : kind, location: keep ? stored.location : s.location, retrieved: s.retrieved, covers: s.covers };
      });
      plan.sources = { changed: JSON.stringify(after) !== JSON.stringify(state.sources), before: state.sources, after };
    }
    const definedKeys = new Set((brief.sources ?? state.sources).map((s) => s.key));

    // Sections, statuses and figures.
    const metricsByKey = new Map(state.metrics.map((m) => [m.metricKey, m]));
    const ownRef = briefSourceRef(brief.period);
    for (const section of brief.sections) {
      let area: PlanArea | null = null;
      if (section.kind === "AREA") {
        const code = normalise(section.areaCode ?? "");
        area = state.areas.find((a) => normalise(a.code) === code) ?? null;
        if (!area) {
          err(section.line, "area-unknown", `"${section.areaCode}" is not an area of the active plan.`, `Areas are: ${state.areas.map((a) => a.code).join(", ")}.`);
          continue;
        }
        const expected = section.areaKind === "PILLAR" ? "VALUE_DRIVER" : "ENABLER";
        if (area.kind !== expected) err(section.line, "area-kind", `${area.code} is ${area.kind === "VALUE_DRIVER" ? "a pillar" : "an enabler"}.`, `Write # ${area.kind === "VALUE_DRIVER" ? "Pillar" : "Enabler"} ${area.code}.`);
      }
      const scope = sectionScopeFor(section, area);
      if (!scope) continue;
      if (section.kind === "AREA" && [READING_SCOPE, SUMMARY_SCOPE, FINANCIALS_SCOPE, NOTES_SCOPE].includes(scope)) {
        err(section.line, "area-reserved", `The area code ${scope} is reserved for a review section.`);
        continue;
      }
      if (!brief.sources) for (const key of section.sourceKeys) if (!definedKeys.has(key)) err(section.line, "source-undefined", `"# ${section.heading}" cites ${key}, which the month's stored sources do not define.`);

      const before = state.soWhats[scope] ?? [];
      const after = section.items.map((item) => ({ headline: item.headline, body: item.body, tone: item.tone }));
      const citationsBefore = state.citations[scope] ?? [];
      const citationsAfter = [...section.sourceKeys];
      plan.sections.push({
        scope,
        heading: section.heading,
        line: section.line,
        before,
        after,
        citationsBefore,
        citationsAfter,
        changed: !sameSoWhats(before, after) || JSON.stringify(citationsBefore) !== JSON.stringify(citationsAfter),
      });

      if (area && section.status !== null) {
        const next = section.status.toLowerCase() === "calculated" ? null : section.status;
        const current = state.statuses[area.id] ?? null;
        if (current !== next) plan.statuses.push({ areaId: area.id, areaCode: area.code, before: current, after: next });
      }

      for (const table of section.tables) {
        const population = resolvePopulation(table.population, state.populations);
        if (!population) {
          err(table.line, "population-unknown", `"${table.population}" is not a population the app knows.`, `Use one of: ${state.populations.map((p) => p.label).join(", ")}.`);
          continue;
        }
        for (const row of table.rows) {
          const metric = metricsByKey.get(row.metricKey);
          if (!metric) {
            err(row.line, "metric-unknown", `No metric has the key "${row.metricKey}".`, "Look the key up with list_review_metrics; add the definition first if it does not exist.");
            continue;
          }
          const kind = metricKind(metric);
          for (const cell of row.cells) {
            if (!UNITS[kind].includes(cell.parsed.unit)) {
              err(row.line, "figure-unit", `${row.metricKey} is a ${kind} measure, but "${cell.text}" (${cell.column.header}) is written as ${cell.parsed.unit}.`, `Write it like ${UNIT_EXAMPLE[kind]}.`);
              continue;
            }
            const identity = {
              timeBasis: cell.column.timeBasis,
              comparisonBasis: cell.column.comparisonBasis,
              reportingScope: population.reportingScope,
              entityScope: population.entityScope,
            };
            const sameIdentity = (o: PlanObservation) =>
              o.kpiId === metric.id &&
              (o.timeBasis ?? "") === identity.timeBasis &&
              (o.comparisonBasis ?? "ACTUAL") === identity.comparisonBasis &&
              (o.reportingScope ?? "") === identity.reportingScope &&
              (o.entityScope ?? "") === identity.entityScope &&
              (o.entityId ?? null) === null;
            const approved = state.observations.find((o) => sameIdentity(o) && o.publicationState === "APPROVED") ?? null;
            const fromBrief = approved?.sourceRef === ownRef;
            const value = String(cell.parsed.value);
            let action: FigureAction;
            if (!approved) action = "create";
            else if (matchesAtPrecision(approved.value, cell)) action = "unchanged";
            else action = fromBrief ? "revise" : "conflict";
            const id = factId(row.metricKey, identity);
            if (plan.figures.some((f) => f.id === id)) {
              err(row.line, "figure-duplicate", `${row.metricKey} ${cell.column.header} for ${population.label} is given twice in the brief.`);
              continue;
            }
            plan.figures.push({
              id,
              metricKey: row.metricKey,
              kpiId: metric.id,
              label: row.label ?? metric.name,
              section: section.heading,
              line: row.line,
              population: population.label,
              ...identity,
              column: cell.column.header,
              text: cell.text,
              value,
              action,
              existing: approved ? { id: approved.id, value: approved.value, source: approved.sourceDocumentName, fromBrief } : null,
            });
          }
        }
      }
    }
  } else if (state && brief.period && state.period !== brief.period) {
    err(1, "period-mismatch", `The brief is for ${brief.period}, not ${state.period}.`);
  }

  diagnostics.sort((a, b) => a.line - b.line);
  const counts = { create: 0, revise: 0, unchanged: 0, conflict: 0 };
  for (const f of plan.figures) counts[f.action] += 1;
  const empty =
    plan.details.length === 0 &&
    plan.sections.every((s) => !s.changed) &&
    plan.statuses.length === 0 &&
    !plan.sources.changed &&
    counts.create + counts.revise + counts.conflict === 0;
  const ok = !diagnostics.some((d) => d.severity === "error") && state !== null;
  const planHash = createHash("sha256").update(JSON.stringify({ text, state, plan })).digest("hex");
  return { ...plan, ok, counts, empty, planHash };
}

/** A plain-text summary of a plan, for MCP clients and the terminal. */
export function describePlan(plan: BriefPlan): string {
  const lines: string[] = [];
  lines.push(plan.ok ? `Brief for ${plan.period}: ready to apply.` : `Brief for ${plan.period ?? "an unknown month"}: not ready — fix the errors below.`);
  for (const d of plan.diagnostics) lines.push(`  line ${d.line}: ${d.severity} [${d.rule}] ${d.message}${d.hint ? ` (fix: ${d.hint})` : ""}`);
  if (plan.ok && plan.empty) lines.push("Applying it changes nothing: everything already matches.");
  for (const d of plan.details) lines.push(`Details: ${d.field} ${d.before ?? "(blank)"} → ${d.after ?? "(blank)"}`);
  for (const s of plan.sections.filter((x) => x.changed)) lines.push(`Section ${s.heading}: ${s.before.length} → ${s.after.length} items; sources ${s.citationsBefore.join(", ") || "none"} → ${s.citationsAfter.join(", ") || "none"}`);
  for (const s of plan.statuses) lines.push(`Status ${s.areaCode}: ${s.before ?? "calculated"} → ${s.after ?? "calculated"}`);
  if (plan.sources.changed) lines.push(`Sources: ${plan.sources.before.length} → ${plan.sources.after?.length ?? 0}`);
  lines.push(`Figures: ${plan.counts.create} new, ${plan.counts.revise} revised, ${plan.counts.unchanged} unchanged, ${plan.counts.conflict} conflicts.`);
  for (const f of plan.figures.filter((x) => x.action === "conflict")) {
    lines.push(`  conflict ${f.id}: brief ${f.text}, stored ${f.existing?.value} from ${f.existing?.source ?? "another source"} — accept it to replace the stored figure.`);
  }
  lines.push(`planHash: ${plan.planHash}`);
  return lines.join("\n");
}

export type { SourceKind };
