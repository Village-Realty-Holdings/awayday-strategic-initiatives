import { lintReviewBrief } from "@/lib/review-brief";
import { formatMetricValue } from "@/lib/review-format";
import { DETAILS_SCOPE } from "@/lib/review-model";
import { matchesAtPrecision, type BriefPlan, type BriefState, type PlanSoWhat } from "@/lib/review-brief-plan";
import type { ParsedValue } from "@/lib/review-brief";

// ---------------------------------------------------------------------------
// The fields of a month's review that submitted sources can state, and each
// source version's candidate value per field (Resources). Pure: callers load
// the stored state, the versions' plans and the decisions.
//
// Field keys: detail:<preparedBy|dataAsOf|meetingDate>, section:<scope> (the
// section's so-whats), status:<AREA CODE>, figure:<fact id>.
// A field is "decided" once an admin chose a version for it; "conflict" when
// the sources state different values; otherwise "waiting".
//
// "SI App" is a source too: the figure the app's automatic imports loaded
// (Finance loads, extractions; anything not from a review brief or a submitted
// source). It is a candidate wherever a submitted source states the same figure,
// so a file that disagrees with the automatic data shows as a conflict, and an
// admin can switch a figure back to it.
// ---------------------------------------------------------------------------

export type FieldKind = "detail" | "section" | "status" | "figure";
export type FieldState = "decided" | "waiting" | "conflict";

export type VersionPlan = { versionId: string; sourceId: string; title: string; /** The Resource's rank (1 = first). */ priority: number; version: number; fileName: string; values: string; plan: BriefPlan; createdAt: Date };
export type Candidate = {
  versionId: string;
  sourceId: string;
  title: string;
  version: number;
  fileName: string;
  display: string;
  /** A figure's stored number (plain), to compare at the precision a file states it. */
  raw: string | null;
  sameAsCurrent: boolean;
  where: string;
  createdAt: Date;
  /** The source's rank in the Resources priority list (1 = first; SI App at its setting). */
  rank: number;
};
/** versionId null: the admin chose SI App. */
export type Decision = { field: string; versionId: string | null; value: string; decidedBy: string | null; decidedAt: Date };

/** The SI App candidate's id (a decision for it stores no version). */
export const SI_APP = "si-app";
export const SI_APP_TITLE = "SI App";

/** A figure loaded by the app's automatic imports, for the month. */
export type AppFigure = { factId: string; observationId: string; kpiId: string; raw: string; document: string | null; at: Date; approved: boolean };

/** Two candidates state the same value: figures at the coarser of their precisions, everything else as written. */
export function sameValue(a: Pick<Candidate, "display" | "raw">, b: Pick<Candidate, "display" | "raw">): boolean {
  if (a.display === b.display) return true;
  if (a.raw === null || b.raw === null) return false;
  const cell = (c: Pick<Candidate, "display" | "raw">) => ({ text: c.display, parsed: { value: Number(c.raw) } as ParsedValue });
  return matchesAtPrecision(a.raw, cell(b)) || matchesAtPrecision(b.raw, cell(a));
}

export type FieldRow = {
  key: string;
  kind: FieldKind;
  group: string;
  label: string;
  current: string | null;
  /** Where the stored value came from, when known (the document a figure was loaded from). */
  currentSource: string | null;
  /** The review section the field is shown in (DETAILS, READING, SUMMARY, FINANCIALS, NOTES or an area code), when known. */
  scope: string | null;
  candidates: Candidate[];
  decision: Decision | null;
  state: FieldState;
  /** The candidate priority proposes: the highest-ranked source that states a value (ties: the newest). */
  pick: Candidate | null;
  /** The sources state different values for this field. */
  contested: boolean;
};

const DETAIL_LABEL = { preparedBy: "Prepared by", dataAsOf: "Data as of", meetingDate: "Meeting date" } as const;

export function soWhatsText(items: readonly PlanSoWhat[]): string {
  return items.map((i) => `${i.tone ? `[${i.tone}] ` : ""}${i.headline}${i.body ? ` — ${i.body}` : ""}`).join("\n");
}

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function buildFieldRows(state: BriefState, versions: readonly VersionPlan[], decisions: readonly Decision[], app: readonly AppFigure[] = [], appRank = 0): FieldRow[] {
  const rows = new Map<string, FieldRow>();
  const row = (key: string, init: Omit<FieldRow, "key" | "candidates" | "decision" | "state" | "pick" | "contested">) => {
    let r = rows.get(key);
    if (!r) {
      r = { key, ...init, candidates: [], decision: null, state: "waiting", pick: null, contested: false };
      rows.set(key, r);
    }
    return r;
  };

  // Stored figures are shown the way the review formats them ($3.8M, not 3800000).
  const metrics = new Map(state.metrics.map((m) => [m.id, m]));
  const formatStored = (kpiId: string, value: string) => {
    const m = metrics.get(kpiId);
    return m ? formatMetricValue(m, value) : value;
  };

  for (const v of versions) {
    const add = (r: FieldRow, display: string, where: string) =>
      r.candidates.push({ versionId: v.versionId, sourceId: v.sourceId, title: v.title, version: v.version, fileName: v.fileName, display, raw: null, sameAsCurrent: display === (r.current ?? ""), where, createdAt: v.createdAt, rank: v.priority });
    const { brief } = lintReviewBrief(v.values);

    for (const field of ["preparedBy", "dataAsOf", "meetingDate"] as const) {
      const value = brief[field];
      if (value === null) continue;
      add(row(`detail:${field}`, { kind: "detail", group: "Details", label: DETAIL_LABEL[field], current: state.details[field], currentSource: null, scope: DETAILS_SCOPE }), value, "front matter");
    }
    for (const s of v.plan.sections) {
      const r = row(`section:${s.scope}`, { kind: "section", group: s.heading, label: "So-whats", current: soWhatsText(state.soWhats[s.scope] ?? []) || null, currentSource: null, scope: s.scope });
      add(r, soWhatsText(s.after), `"${s.heading}", line ${s.line}`);
    }
    for (const section of brief.sections) {
      if (section.kind !== "AREA" || section.status === null) continue;
      const area = state.areas.find((a) => normalise(a.code) === normalise(section.areaCode ?? ""));
      if (!area) continue;
      const value = section.status.toLowerCase() === "calculated" ? "" : section.status;
      add(row(`status:${area.code.toUpperCase()}`, { kind: "status", group: section.heading, label: "Status", current: state.statuses[area.id] ?? null, currentSource: null, scope: area.code }), value, `"${section.heading}", line ${section.line}`);
    }
    for (const f of v.plan.figures) {
      const r = row(`figure:${f.id}`, {
        kind: "figure",
        group: f.section,
        label: `${f.label} · ${f.column} · ${f.population}`,
        current: f.existing ? formatStored(f.kpiId, f.existing.value) : null,
        currentSource: f.existing?.source ?? null,
        // A figure is shown in the section of the brief it is stated under.
        scope: v.plan.sections.find((s) => s.heading === f.section)?.scope ?? null,
      });
      // Figures compare at the stated precision: "unchanged" means the source agrees with the stored value.
      r.candidates.push({ versionId: v.versionId, sourceId: v.sourceId, title: v.title, version: v.version, fileName: v.fileName, display: f.text, raw: f.value, sameAsCurrent: f.action === "unchanged", where: `"${f.section}", line ${f.line}`, createdAt: v.createdAt, rank: v.priority });
    }
  }

  // SI App: the automatic figure, first among the candidates, for every figure a file states.
  const appByFact = new Map(app.map((a) => [a.factId, a]));
  for (const r of rows.values()) {
    if (r.kind !== "figure") continue;
    const a = appByFact.get(r.key.slice("figure:".length));
    if (!a) continue;
    const display = formatStored(a.kpiId, a.raw);
    const current = r.current;
    r.candidates.unshift({
      versionId: SI_APP,
      sourceId: SI_APP,
      title: SI_APP_TITLE,
      version: 0,
      fileName: a.document ?? "automatic import",
      display,
      raw: a.raw,
      sameAsCurrent: a.approved || (current !== null && display === current),
      where: a.document ?? "automatic import",
      createdAt: a.at,
      rank: appRank,
    });
  }

  const byField = new Map(decisions.map((d) => [d.field, d]));
  for (const r of rows.values()) {
    r.decision = byField.get(r.key) ?? null;
    const disagree = r.candidates.some((c, i) => r.candidates.slice(i + 1).some((d) => !sameValue(c, d)));
    // A decided field reopens as a conflict when a source submitted (or an automatic load made) after the decision states another value.
    const chosen = r.decision ? (chosenCandidate(r) ?? { display: r.decision.value, raw: null }) : null;
    const newer = r.decision ? r.candidates.some((c) => c.createdAt > r.decision!.decidedAt && !sameValue(c, chosen!)) : false;
    r.state = r.decision && !newer ? "decided" : disagree || newer ? "conflict" : "waiting";
    r.contested = disagree;
    r.pick = [...r.candidates].sort((a, b) => a.rank - b.rank || b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  }
  return [...rows.values()];
}

/** The candidate a decision chose (SI App when it stores no version). */
export function chosenCandidate(r: Pick<FieldRow, "candidates" | "decision">): Candidate | undefined {
  if (!r.decision) return undefined;
  const id = r.decision.versionId ?? SI_APP;
  return r.candidates.find((c) => c.versionId === id);
}

/**
 * What priority proposes for the month: every field with no decision whose
 * highest-ranked source states a value the review doesn't show yet. contested:
 * other sources state something else (worth a look before accepting).
 */
export function priorityProposals(rows: readonly FieldRow[]): { field: string; versionId: string; contested: boolean; empty: boolean }[] {
  return rows
    .filter((r) => r.decision === null && r.pick !== null && !r.pick.sameAsCurrent)
    .map((r) => ({ field: r.key, versionId: r.pick!.versionId, contested: r.contested, empty: !r.current }));
}

/**
 * Fields exactly one source states a value for, with nothing chosen yet and a
 * value the review doesn't already show. They wait for "Use this" (ADR 0006,
 * default 1); "Accept all single-source values" takes them in one click.
 */
export function singleSourceProposals(rows: readonly FieldRow[]): { field: string; versionId: string; empty: boolean }[] {
  return rows
    .filter((r) => r.decision === null && r.candidates.length === 1 && !r.candidates[0].sameAsCurrent)
    .map((r) => ({ field: r.key, versionId: r.candidates[0].versionId, empty: !r.current }));
}

/** Decided fields a newer source disagrees with: they need an admin, not priority. */
export function reopenedFields(rows: readonly FieldRow[]): FieldRow[] {
  return rows.filter((r) => r.decision !== null && r.state === "conflict");
}

export function fieldCounts(rows: readonly FieldRow[]) {
  const counts = { decided: 0, waiting: 0, conflict: 0, total: rows.length };
  for (const r of rows) counts[r.state] += 1;
  return counts;
}

/** Restricts a version's plan to the chosen fields: nothing else is written, sources and citations stay as stored. */
export function planForFields(plan: BriefPlan, fields: ReadonlySet<string>, values: string, state: BriefState): BriefPlan {
  const { brief } = lintReviewBrief(values);
  const details = (["preparedBy", "dataAsOf", "meetingDate"] as const)
    .filter((f) => fields.has(`detail:${f}`) && brief[f] !== null && brief[f] !== state.details[f])
    .map((field) => ({ field, before: state.details[field], after: brief[field] }));
  const sections = plan.sections.map((s) => {
    const picked = fields.has(`section:${s.scope}`);
    const changed = picked && JSON.stringify(s.before) !== JSON.stringify(s.after);
    return { ...s, citationsAfter: s.citationsBefore, after: picked ? s.after : s.before, changed };
  });
  const statuses = plan.statuses.filter((s) => fields.has(`status:${s.areaCode.toUpperCase()}`));
  const figures = plan.figures.filter((f) => fields.has(`figure:${f.id}`));
  const counts = { create: 0, revise: 0, unchanged: 0, conflict: 0 };
  for (const f of figures) counts[f.action] += 1;
  const empty = details.length === 0 && sections.every((s) => !s.changed) && statuses.length === 0 && counts.create + counts.revise + counts.conflict === 0;
  return { ...plan, details, sections, statuses, figures, counts, empty, sources: { changed: false, before: plan.sources.before, after: null } };
}

// ---------------------------------------------------------------------------
// Source focus (the Sources panel in Edit Mode): for one source version, every
// field it states a value for, by whether the review uses it.
//   using — an admin chose this version for the field;
//   other — the review uses a different value (chosen from another version,
//           or stored before any choice); it can be switched to this version;
//   same  — the review already uses the same value, from elsewhere;
//   empty — the review has no value for the field yet (nothing stored, nothing
//           chosen): this version can fill it.
// ---------------------------------------------------------------------------

export type FocusGroup = "using" | "other" | "same" | "empty";
export const FOCUS_GROUPS = ["empty", "other", "using", "same"] as const satisfies readonly FocusGroup[];
export const emptyFocus = (): Record<FocusGroup, FocusItem[]> => ({ using: [], other: [], same: [], empty: [] });
export type FocusItem = {
  field: string;
  kind: FieldKind;
  group: string;
  label: string;
  scope: string | null;
  /** This version's value. */
  value: string;
  /** What the review uses now. */
  current: string | null;
  /** The version the review's value was chosen from, when one was chosen. */
  usedFrom: { versionId: string; title: string; version: number } | null;
  /** A source submitted after the choice disagrees with it. */
  reopened: boolean;
  /** Priority proposes this source's value for the field (nothing decided yet). */
  proposed: boolean;
  where: string;
};

export function sourceFocus(rows: readonly FieldRow[], versionId: string): Record<FocusGroup, FocusItem[]> {
  const out = emptyFocus();
  for (const r of rows) {
    const mine = r.candidates.find((c) => c.versionId === versionId);
    if (!mine) continue;
    const chosen = chosenCandidate(r);
    const item: FocusItem = {
      field: r.key,
      kind: r.kind,
      group: r.group,
      label: r.label,
      scope: r.scope,
      value: mine.display,
      current: r.decision ? r.decision.value : r.current,
      usedFrom: r.decision ? { versionId: r.decision.versionId ?? SI_APP, title: chosen?.title ?? "an earlier source", version: chosen?.version ?? 0 } : null,
      reopened: r.state === "conflict" && r.decision !== null,
      proposed: !r.decision && r.pick?.versionId === versionId && !mine.sameAsCurrent,
      where: mine.where,
    };
    const agrees = r.decision ? sameValue(mine, chosen ?? { display: r.decision.value, raw: null }) : mine.sameAsCurrent;
    // Before any choice, the review uses SI App wherever its automatic figure is the approved one.
    const usesApp = !r.decision && versionId === SI_APP && mine.sameAsCurrent;
    if ((r.decision && (r.decision.versionId ?? SI_APP) === versionId) || usesApp) out.using.push(item);
    else if (!r.decision && !r.current) out.empty.push(item);
    else if (agrees) out.same.push(item);
    else out.other.push(item);
  }
  return out;
}

/** How many of a version's fields fall in each group, per review section (for marking the page). */
export function focusByScope(focus: Record<FocusGroup, FocusItem[]>): Record<string, Record<FocusGroup, number>> {
  const out: Record<string, Record<FocusGroup, number>> = {};
  for (const group of FOCUS_GROUPS) {
    for (const item of focus[group]) {
      if (!item.scope) continue;
      out[item.scope] ??= { using: 0, other: 0, same: 0, empty: 0 };
      out[item.scope][group] += 1;
    }
  }
  return out;
}
