// The monthly review as a slide deck: every line of text the "Download deck"
// button puts on a slide, worked out from the same plan, period and report the
// review page renders. Pure and serialisable, so the page builds it on the server
// and hands it to the button; `review-deck-pptx.ts` only lays it out.
//
// Nothing here is new wording or a new figure. Values go through the shared
// formatter, statuses use the page's own vocabulary (KPI_STATUS_META,
// STATUS_META), and the fallbacks ("TBD", "—", "No value loaded for this month.")
// are the ones the page shows.

import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewedReport } from "@/lib/review-report-data";
import type { ExecCard } from "@/lib/review-report";
import { approvedStatusWords, execCardBasisText, fy27CellText, goalCellText, pillarMeasureLabel, pillarShortName, splitTargetColumns } from "@/lib/review-report";
import { fmtDay, fmtLong, NOT_CONFIGURED_LABEL, type Rag, type ReviewArea, type ReviewMeasure, type ReviewSecondaryFigure, type ReviewSi, type SoWhat } from "@/lib/review-model";
import { formatMetricValue, goalYearFor } from "@/lib/review-format";
import { KPI_STATUS_META, ragToStatus, type KpiStatus } from "@/lib/kpi-status";
import { statusDisplay } from "@/lib/initiatives";
import { retiredLabel } from "@/lib/retirement";

/** A status pill's colour: green up, red down, teal on, orange watch, grey none. */
export type DeckTone = "up" | "down" | "on" | "watch" | "none";
export type DeckStatus = { tone: DeckTone; label: string };
export type DeckSoWhat = { tone: "pos" | "neg" | "watch" | "note"; head: string; body: string | null };

export type DeckKpi = { label: string; scope: string; basis: string; value: string; note: string };

export type DeckStanding = { pillar: string; measure: string; month: string; ytd: string; goal: string; fy27: string; status: DeckStatus };

export type DeckSi = {
  name: string;
  status: DeckStatus;
  lead: string;
  sponsor: string;
  pct: string;
  updated: boolean;
  retired: string | null;
  /** Metric, Baseline, Now, Target, Stretch, Progress. */
  metrics: string[][];
  goingFor: string | null;
  /** [day, title] for the next three open milestones with a date. */
  milestones: [string, string][];
  latest: string;
  next: string;
};

export type DeckArea = {
  name: string;
  kicker: string;
  owners: string;
  status: DeckStatus;
  measure: { label: string; value: string | null; lines: string[]; target: string };
  objective: string | null;
  soWhats: DeckSoWhat[];
  sis: DeckSi[];
};

export type DeckModel = {
  fileName: string;
  /** The month as the page names it: "October 2026". */
  label: string;
  title: string;
  monthName: string;
  draft: boolean;
  /** "Highly Confidential", with "Draft · " in front while the month is unpublished. */
  confidential: string;
  cover: { eyebrow: string; lead: string; details: string[]; mission: string | null; goal: string | null };
  kpis: DeckKpi[];
  summary: DeckSoWhat[];
  /** Whether the standings table has the 2026 goal column (it is dropped from January 2027). */
  showGoal: boolean;
  /** The note under the standings table, as the page words it for the goal year. */
  standingsNote: string;
  /** Shown in place of the summary so-whats when none are written. */
  noSummary: string;
  standings: DeckStanding[];
  reading: { head: string; body: string | null }[];
  areas: DeckArea[];
};

const RAG_TONE: Record<Rag, DeckTone> = { GREEN: "up", AMBER: "on", RED: "down", GREY: "none" };

const KPI_TONE: Record<KpiStatus, DeckTone> = {
  ahead: "up",
  on_goal: "on",
  on_track: "on",
  behind: "down",
  under_budget: "watch",
  needs_attention: "watch",
  floor_breached: "watch",
  no_data: "none",
};

const SI_TONE: Record<string, DeckTone> = { COMPLETE: "up", ON_TRACK: "on", AT_RISK: "watch", OFF_TRACK: "down" };

const SO_WHAT_TONE: Record<string, DeckSoWhat["tone"]> = { POSITIVE: "pos", NEGATIVE: "neg", WARNING: "watch", NEUTRAL: "note" };

function valueText(measure: Pick<ReviewMeasure, "name" | "displayFormat" | "unit">, value: string | null | undefined): string | null {
  if (value === null || value === undefined || `${value}`.trim() === "") return null;
  return formatMetricValue({ name: measure.name, displayFormat: measure.displayFormat ?? null, unit: measure.unit ?? null }, value);
}

function secondaryText(figure: ReviewSecondaryFigure): string {
  return formatMetricValue({ name: figure.name, displayFormat: figure.displayFormat, unit: figure.unit }, figure.value);
}

/** The pillar's status as MeasureStatus words it on the page. */
export function areaStatus(area: ReviewArea): DeckStatus {
  const measure = area.measure;
  if (!measure) return { tone: "none", label: KPI_STATUS_META.no_data.label };
  const tone = RAG_TONE[measure.rag];
  if (measure.statusGap && !measure.statusOverride) return { tone, label: NOT_CONFIGURED_LABEL };
  if (measure.statusWording && measure.statusOverride) return { tone, label: measure.statusWording };
  return { tone, label: KPI_STATUS_META[ragToStatus(measure.rag)].label };
}

const soWhats = (items: readonly SoWhat[]): DeckSoWhat[] =>
  items.map((item) => ({ tone: SO_WHAT_TONE[item.tone ?? "NEUTRAL"] ?? "note", head: item.headline, body: item.body }));

/** An exec card as the Summary shows it: the reviewed comparison, else the calculated one, else the page's own note. */
export function deckKpi(card: ExecCard, monthName: string): DeckKpi {
  const identity = { label: card.title, scope: card.scopeLabel, basis: execCardBasisText(card, monthName) };
  if (!card.value) return { ...identity, value: "—", note: `No observation for this identity. Expected: ${card.expected}.` };
  const reviewed = card.reviewed?.lines ?? [];
  const note =
    reviewed.length > 0
      ? reviewed.map((line) => line.text).join(" · ")
      : card.delta.display
        ? `${card.delta.display} ${card.deltaLabel}`
        : "No comparison recorded for this month.";
  return { ...identity, value: card.value, note };
}

/**
 * "Where the pillars stand", line for line as pillarTableLines lays it out on
 * the page, with each status as words and a tone instead of a badge.
 */
export function deckStandings(areas: readonly ReviewArea[], scorecards: ReviewedReport["scorecards"]): DeckStanding[] {
  const lines: DeckStanding[] = [];
  for (const area of areas) {
    const measure = area.measure;
    const ytd = measure ? valueText(measure, measure.value) : null;
    if (!measure || ytd === null) continue;
    const month = measure.basis !== "MONTHLY" ? (valueText(measure, measure.monthValue) ?? "—") : "—";
    const target = splitTargetColumns(measure.target);
    const words = approvedStatusWords(measure.statusOverride ? measure.statusWording : null);
    lines.push({
      pillar: pillarShortName(area.name),
      measure: pillarMeasureLabel(measure.name),
      month: measure.basis === "MONTHLY" ? ytd : month,
      ytd: measure.basis === "MONTHLY" ? "—" : `${ytd}${measure.basisLabel && measure.basisLabel !== "YTD" ? ` · ${measure.basisLabel}` : ""}`,
      goal: goalCellText(target.goal2026) ?? "—",
      fy27: fy27CellText(target.fy27) ?? "—",
      status: words.primary ? { tone: RAG_TONE[measure.rag], label: KPI_STATUS_META[words.primary].label } : areaStatus(area),
    });
    for (const figure of measure.secondary ?? []) {
      const row = scorecards[area.code]?.rows.find((r) => r.metricName === figure.name);
      const fromScorecard = (cell: "month" | "ytd") => row?.columns?.[cell].display ?? null;
      const basis = (figure.basis ?? "YTD").toUpperCase();
      const shown = secondaryText(figure);
      lines.push({
        pillar: "",
        measure: pillarMeasureLabel(figure.name),
        month: fromScorecard("month") ?? (basis === "MONTHLY" ? shown : "—"),
        ytd: fromScorecard("ytd") ?? (basis === "YTD" ? shown : "—"),
        goal: "—",
        fy27: "—",
        status: words.secondary ? { tone: KPI_TONE[words.secondary], label: KPI_STATUS_META[words.secondary].label } : { tone: "none", label: "—" },
      });
    }
  }
  return lines;
}

const pctText = (progress: number | null) => (progress == null ? "—" : `${Math.round(progress * 100)}%`);

export function deckSi(si: ReviewSi): DeckSi {
  const display = statusDisplay(si.status);
  const pct = si.metrics.find((m) => m.setsPct);
  return {
    name: si.name,
    status: { tone: si.status ? (SI_TONE[si.status] ?? "none") : "none", label: display.label },
    lead: si.lead ?? "TBD",
    sponsor: si.sponsor ?? "TBD",
    pct: pct ? pctText(pct.progress) : "—",
    updated: si.updatedThisPeriod,
    retired: si.retiredOn ? retiredLabel(new Date(`${si.retiredOn}T00:00:00.000Z`)) : null,
    metrics: si.metrics.map((m) => [m.name, m.baseline ?? "—", m.latest ?? "—", m.target ?? "—", m.stretch ?? "—", pctText(m.progress)]),
    goingFor: si.metrics.length === 0 ? si.goingFor : null,
    milestones: si.milestones
      .filter((m) => !m.done && m.date)
      .slice(0, 3)
      .map((m): [string, string] => [fmtDay(m.date), m.title]),
    latest: si.latestProgress ?? "TBD",
    next: si.whatNext ?? "TBD",
  };
}

export function deckArea(area: ReviewArea, monthName: string, items: readonly SoWhat[]): DeckArea {
  const measure = area.measure;
  const value = measure ? valueText(measure, measure.value) : null;
  const lines: string[] = [];
  if (measure && value) {
    lines.push(measure.basisLabel ?? monthName);
    for (const figure of measure.secondary ?? []) lines.push(`${secondaryText(figure)} ${figure.label} · ${figure.basisLabel}`);
    const month = measure.basis !== "MONTHLY" ? valueText(measure, measure.monthValue) : null;
    if (month) lines.push(`${measure.monthLabel ?? monthName} ${month}`);
  } else {
    lines.push("No value loaded for this month.");
  }
  return {
    name: area.name,
    kicker: `${area.kind === "VALUE_DRIVER" ? `Pillar ${area.number}` : "Enabler"} · ${area.name}`,
    owners: area.ownerLine ?? "",
    status: areaStatus(area),
    measure: { label: measure?.name || "Not set", value, lines, target: measure?.target || "Not set" },
    objective: area.goal,
    soWhats: soWhats(items),
    sis: area.sis.map(deckSi),
  };
}

export function buildReviewDeck(plan: ReviewPlan, period: ReviewPeriod, report: ReviewedReport): DeckModel {
  const title = `${period.label} Strategy Review`;
  const draft = period.status !== "PUBLISHED";
  const goalYear = goalYearFor(period.id);
  const pillars = plan.areas.filter((a) => a.kind === "VALUE_DRIVER");
  const enablers = plan.areas.filter((a) => a.kind === "ENABLER");
  return {
    fileName: `${title}.pptx`,
    label: period.label,
    title,
    monthName: period.monthName,
    draft,
    confidential: `${draft ? "Draft · " : ""}Highly Confidential`,
    cover: {
      eyebrow: "Awayday · Monthly Strategy Review",
      lead: "Where each pillar stands, the SIs behind it, and what the ELT needs to decide next.",
      details: [
        plan.title ?? "No active plan",
        period.preparedBy ? `Prepared by ${period.preparedBy}` : null,
        period.meetingDate ? `ELT meeting ${fmtLong(period.meetingDate)}` : null,
        period.dataAsOf ? `Data as of ${fmtLong(period.dataAsOf)}` : "No figures loaded for this month",
      ].filter((text): text is string => text !== null),
      mission: plan.mission ? `Mission · ${plan.mission}` : null,
      goal: plan.goal,
    },
    kpis: report.execCards.map((card) => deckKpi(card, period.monthName)),
    summary: soWhats(period.summary),
    showGoal: goalYear === "2026",
    standingsNote:
      goalYear === "FY27"
        ? "Pillar status is judged against the FY27 budget; FY27 shows budget / stretch from the target each measure states."
        : "Pillar status is judged against the 2026 goal; FY27 shows budget / stretch from the target each measure states.",
    noSummary: `Strategy hasn't written the so-whats for ${period.label} yet.`,
    standings: deckStandings(plan.areas, report.scorecards),
    reading: period.reading.map((item) => ({ head: item.headline, body: item.body })),
    areas: [...pillars, ...enablers].map((area) => deckArea(area, period.monthName, period.areaSoWhats[area.code] ?? [])),
  };
}
