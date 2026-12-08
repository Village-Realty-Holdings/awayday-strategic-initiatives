import { Fragment, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ReviewPeriod, ReviewPlan } from "@/lib/review-data";
import type { ReviewedReport } from "@/lib/review-report-data";
import { approvedStatusWords, areaMatches, BRAND_CHURN_AREA, chartAreaCode, fy27CellText, goalCellText, pillarMeasureLabel, pillarShortName, splitTargetColumns, type TrendChart } from "@/lib/review-report";
import { addDaysIso, DETAILS_SCOPE, FINANCIALS_SCOPE, fmtLong, NOT_CONFIGURED_LABEL, ragLabel, ragTone, NOTES_SCOPE, READING_SCOPE, STATUS_GAP_TEXT, SUMMARY_SCOPE, type Rag, type ReviewArea, type ReviewMeasure, type ReviewMilestone, type ReviewSecondaryFigure, type SoWhat } from "@/lib/review-model";
import { AsksByLeaderToggle } from "./asks-by-leader";
import { DataTable } from "./data-table";
import type { ReviewDraft } from "@/lib/plan-draft-edits";
import { DraftNotice } from "@/components/draft-notice";
import { AreaEditor, type AreaDraft, ChartPointsEditor, MeasureValueEditor, PlanHeaderEditor, ReviewDetailsEditor, SiUpdateEditor, SoWhatsEditor, TableCellsEditor } from "./edit-dialogs";
import { Editable, EditModeBar, EditModeProvider, EditModeToggle, EditOnly } from "./edit-mode";
import { DraftHistoryButton } from "./draft-history-button";
import { AssistantButton, ChatToggle, ReviewChatRoot, SuggestFor } from "./review-chat";
import { PeriodSwitcher } from "./period-switcher";
import { NoDataNote, SectionTitle } from "./preview";
import { PageHeader } from "@/components/shell/page-header";
import { SiCard } from "./si-charter-dialog";
import { SoWhatList, soWhatItems, toneForRag, toneForStatuses } from "./so-whats";
import { ExecSummary, PopulationCard, ReportSectionTable } from "./report-sections";
import { PillarScorecardDetails } from "./pillar-scorecard";
import { PillarMetricTable } from "./pillar-metric-table";
import { BriefSources, CitedSources } from "./review-sources";
import type { ReviewSourceEntry } from "@/lib/review-data";
import { DEFAULT_PILLAR_LAYOUT, type PillarLayout } from "@/lib/review-layout";
import { TrendChartCard } from "./trend-chart";
import { BrandChurnTable } from "./brand-churn-table";
import { PeriodStatusBadge } from "./status";
import { DownloadDeckButton } from "./download-deck-button";
import { buildReviewDeck } from "@/lib/review-deck";
import { KpiGauge } from "./kpi-gauge";
import { KpiStatusBadge, MixedPerformanceChip } from "./kpi-status-badge";
import { inferGaugeFormat, looksLikeDifferentQuantity, suggestDomain, type GaugeSpec } from "@/lib/kpi-gauge";
import { isMixed, resolveDirection, ragToStatus, summarizeStatuses, KPI_STATUS_META, type KpiStatus, type StatusTone } from "@/lib/kpi-status";
import { formatMetricValue, markerMatchesKind, metricKind, parseNumber, parseTargetMarkers, primaryGoalMarker, targetMarkerLabel, goalYearFor, type GoalYear } from "@/lib/review-format";
import { SummaryGantt } from "./summary-gantt";
import { AREA_SHORT_LABEL } from "@/lib/si-label";

/** Short section-link names, as the reviewed monthly report words them. */
const JUMP_LABEL = AREA_SHORT_LABEL;

function anchor(area: ReviewArea): string {
  return `${area.kind === "ENABLER" ? "enabler" : "pillar"}-${area.code.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

/** The review's pillar RAG as badge tones: green ahead, amber on track, red behind. */
const PILLAR_TONE: Record<Rag, StatusTone> = { GREEN: "good", AMBER: "warn", RED: "crit", GREY: "neutral" };

/**
 * A measure's value through the one shared formatter (review-format.ts), so the
 * headline reads "$34.8M", "3,340", "12.4%", "+4.1%" or "+0.8 pt" rather than the
 * stored observation string ("34800000", "3340", "12.4", "4.1", "0.8").
 *
 * The declared format — the measure mapping's, else the definition's — decides
 * how the figure is stated; the measure's name only settles the quantity when
 * neither declares one. No formatting logic lives here.
 */
export function measureValueText(measure: ReviewMeasure | null | undefined): string | null {
  if (!measure) return null;
  const value = measure.value;
  if (value === null || value === undefined || `${value}`.trim() === "") return null;
  return formatMetricValue({ name: measure.name, displayFormat: measure.displayFormat ?? null, unit: measure.unit ?? null }, value);
}

/**
 * The hover text on a measure's value: its basis, and for editors and admins
 * where the value came from (a document, typed in on the review, or worked out
 * from imported metrics). Plain text in a title attribute, never markup.
 */
export function measureValueTitle(measure: ReviewMeasure | null | undefined, showSource: boolean): string | undefined {
  const basis = measure?.origin?.status.basis;
  const value = measure?.value ? measure.origin?.value : undefined;
  const source = showSource && value ? `Source: ${[value.summary, ...value.details].join(" · ")}` : null;
  const text = [basis, source].filter(Boolean).join("\n");
  return text || undefined;
}

/** A second basis figure (ex-OTA / reported) formatted the same way. */
export function secondaryValueText(figure: ReviewSecondaryFigure): string {
  return formatMetricValue({ name: figure.name, displayFormat: figure.displayFormat, unit: figure.unit }, figure.value);
}

export function MeasureStatus({ area, className }: { area: ReviewArea; className?: string }) {
  // The measure's own status (a hand-set owner status wins over the calculated
  // one) expressed in the shared KPI vocabulary, so the house, the tables and
  // the scorecards all say the same words.
  const measure = area.measure;
  const status = measure ? ragToStatus(measure.rag) : "no_data";
  // The pillar RAG is green / amber / red, and "on track" is the amber one: the
  // badge follows the same colour as the pillar's own house card.
  const tone = measure ? PILLAR_TONE[measure.rag] : "neutral";
  // October is judged against the 2026 goal. When that goal (or the measure's
  // direction or reporting basis) is not configured, the pillar says so instead
  // of showing a status borrowed from an FY27 figure. A status set by hand is
  // an explicit approval and is shown as such.
  const gap = measure?.statusGap ?? null;
  if (measure && gap && !measure.statusOverride) {
    return <KpiStatusBadge status={status} tone={tone} label={NOT_CONFIGURED_LABEL} title={STATUS_GAP_TEXT[gap]} className={className} />;
  }
  // An approved status may carry the reviewer's own wording ("Ahead · CAC off
  // track"). The status word still sets the colour; the wording is shown as it
  // was approved so the combined statement survives instead of collapsing into
  // its first half.
  const wording = measure?.statusWording ?? null;
  if (measure && wording && measure.statusOverride) {
    return <KpiStatusBadge status={status} tone={tone} label={wording} title={`${wording} — ${KPI_STATUS_META[status].meaning}`} className={className} />;
  }
  return <KpiStatusBadge status={status} tone={tone} className={className} />;
}

/** One line of "Where the pillars stand": a pillar's measure, or its second basis on the line below. */
export type PillarTableLine = {
  id: string;
  pillar: string;
  measure: string;
  month: string;
  ytd: string;
  goal: string;
  fy27: string;
  status: ReactNode;
};

/**
 * The pillars table as the reviewed report lays it out: each pillar with a
 * loaded measure, its month and YTD figures, the 2026 goal and FY27 budget /
 * stretch its target text states, and the status word of its approved status.
 * A second basis (ex-OTA / reported) is its own line under the pillar, with the
 * status the approved wording gives that basis. Areas with nothing loaded are
 * left out. Every figure is a loaded value; nothing is typed in code.
 */
export function pillarTableLines(areas: readonly ReviewArea[], scorecards: ReviewedReport["scorecards"]): PillarTableLine[] {
  const lines: PillarTableLine[] = [];
  for (const area of areas) {
    const measure = area.measure;
    const ytd = measureValueText(measure);
    if (!measure || ytd === null) continue;
    const month = measure.basis !== "MONTHLY" && measure.monthValue ? formatMetricValue({ name: measure.name, displayFormat: measure.displayFormat ?? null, unit: measure.unit ?? null }, measure.monthValue) : "—";
    const target = splitTargetColumns(measure.target);
    const wording = measure.statusOverride ? measure.statusWording : null;
    const words = approvedStatusWords(wording);
    const title = (status: KpiStatus) => (wording ? `${wording} — ${KPI_STATUS_META[status].meaning}` : undefined);
    lines.push({
      id: area.code,
      pillar: pillarShortName(area.name),
      measure: pillarMeasureLabel(measure.name),
      month: measure.basis === "MONTHLY" ? ytd : month,
      ytd: measure.basis === "MONTHLY" ? "—" : `${ytd}${measure.basisLabel && measure.basisLabel !== "YTD" ? ` · ${measure.basisLabel}` : ""}`,
      goal: goalCellText(target.goal2026) ?? "—",
      fy27: fy27CellText(target.fy27) ?? "—",
      status: words.primary ? (
        <KpiStatusBadge status={words.primary} tone={PILLAR_TONE[measure.rag]} label={KPI_STATUS_META[words.primary].label} title={title(words.primary)} />
      ) : (
        <MeasureStatus area={area} />
      ),
    });
    for (const figure of measure.secondary ?? []) {
      const row = scorecards[area.code]?.rows.find((r) => r.metricName === figure.name);
      const fromScorecard = (cell: "month" | "ytd") => row?.columns?.[cell].display ?? null;
      const basis = (figure.basis ?? "YTD").toUpperCase();
      const shown = secondaryValueText(figure);
      const status = words.secondary;
      lines.push({
        id: `${area.code}-${figure.kpiId}`,
        pillar: "",
        measure: pillarMeasureLabel(figure.name),
        month: fromScorecard("month") ?? (basis === "MONTHLY" ? shown : "—"),
        ytd: fromScorecard("ytd") ?? (basis === "YTD" ? shown : "—"),
        goal: "—",
        fy27: "—",
        status: status ? <KpiStatusBadge status={status} label={KPI_STATUS_META[status].label} title={title(status)} /> : "—",
      });
    }
  }
  return lines;
}

/** The measure's status in the shared vocabulary, for tones and so-whats. */
function measureStatus(area: ReviewArea): KpiStatus {
  return area.measure ? ragToStatus(area.measure.rag) : "no_data";
}

/**
 * A gauge from an area's own measure, or null when there is nothing numeric to
 * plot. The domain is derived from the value and its target; the status is the
 * area's approved status, never a fresh judgement.
 */
export function measureGauge(area: ReviewArea, year: GoalYear = "2026"): GaugeSpec | null {
  const value = parseNumber(area.measure?.value ?? null);
  // The definitions state their own targets, sometimes several ("23% budget;
  // 28% stretch"). Every labelled figure the definition supplies becomes a
  // marker; nothing is added that the definition does not say.
  const stated = parseTargetMarkers(area.measure?.target);
  // One yardstick only. A definition's prose can name several figures — the 2026
  // goal, an FY27 budget and an FY27 stretch — and older wording also carried a
  // "$26M total" planning figure that is not a second goal. The gauge plots the
  // one goal the review judges against (the 2026 goal, when the text names it) and
  // keeps every budget and stretch marker; a second goal marker is never drawn.
  const goal = primaryGoalMarker(stated, undefined, year);
  // The measure's own declared quantity decides what the gauge can plot. A count
  // measure's goal line can mention a percentage ("YTD budget 2,608 (+28%)"), and
  // reading that prose as the measure's unit would print 3,340 as a percentage.
  // A marker in another quantity is not a comparison, so it is left off.
  const kind = metricKind({ name: area.measure?.name ?? area.name, displayFormat: area.measure?.displayFormat ?? null, unit: area.measure?.unit ?? null });
  const comparable = stated.filter((marker) => kind === "number" || markerMatchesKind(marker, kind));
  const primary = primaryGoalMarker(comparable, undefined, year) ?? goal;
  // Budgets and stretches stay as context; the only goal drawn is the one judged
  // against, so a 2027 month does not plot the 2026 goal.
  const markers = comparable.filter((marker) => (marker.style !== "goal" && !(year === "FY27" && marker.reference === "2026")) || marker.id === primary?.id);
  if (value == null || markers.length === 0) return null;
  // A level plotted against growth percentages is not a comparison: no gauge is
  // better than one whose axis mixes two quantities.
  if (
    looksLikeDifferentQuantity({
      actual: value,
      targets: markers.map((m) => m.value),
      actualText: area.measure?.value,
      targetText: area.measure?.target,
    })
  ) {
    return null;
  }
  // The approved mapping's own direction wins; the name is only a fallback for
  // a measure with no mapping.
  const reading = resolveDirection(area.measure?.higherIsBetter, area.measure?.name);
  const domain = suggestDomain([value, ...markers.map((m) => m.value)]);
  return {
    min: domain.min,
    max: domain.max,
    actual: value,
    targets: markers.map((m) => ({ id: m.id, label: targetMarkerLabel(m), value: m.value, style: m.style })),
    // An explicit "<" on a target always wins. Otherwise the declared direction
    // decides; when nothing states one, the gauge says so and stays neutral
    // instead of implying that higher is good.
    direction: markers.some((m) => m.lowerIsBetter) ? "lower" : reading.known ? reading.direction : "unknown",
    // The declared quantity wins over the target prose; the prose is only a
    // fallback for a measure that declares no format at all.
    format: kind === "number" ? inferGaugeFormat(area.measure?.value, area.measure?.target) : { kind },
  };
}

/**
 * Count-based mixed-performance chip for an area, from its detailed scorecard.
 *
 * Only rows a verdict was actually reached for are counted. A measure with no
 * 2026 goal, or whose only stored figure is a monthly number the annual goal
 * cannot judge, has no verdict — it is neither "behind" nor "missing data", so
 * counting it produced labels like "All 1 measure behind · 7 not loaded" beside
 * a pillar the review had approved as ahead. The chip is shown only when the
 * judged measures genuinely disagree; the pillar's own status badge carries the
 * verdict otherwise.
 */
export function areaStatusSummary(scorecard: ReviewedReport["scorecards"][string] | undefined) {
  if (!scorecard) return null;
  const judged = scorecard.rows.filter((row) => !row.expectedOnly && row.status !== "no_data");
  if (judged.length < 2) return null;
  const summary = summarizeStatuses(
    judged.map((row): KpiStatus => ragToStatus(row.status === "ahead" ? "GREEN" : row.status === "on_track" ? "AMBER" : "RED")),
  );
  return isMixed(summary) ? summary : null;
}

function eyebrow(area: ReviewArea): string {
  return area.kind === "VALUE_DRIVER" ? `Pillar ${area.number}` : "Enabler";
}

/** The area's own fields in Edit Mode; areas synthesised from a plan without StrategicArea rows have none to edit. */
function EditableArea({ area, periodId, periodLabel, draft, className, children }: { area: ReviewArea; draft?: AreaDraft; periodId: string; periodLabel: string; className?: string; children: ReactNode }) {
  if (!area.id) return <div className={className}>{children}</div>;
  return (
    <Editable
      label={area.name}
      className={className}
      editor={<AreaEditor areaId={area.id} eyebrow={eyebrow(area)} name={area.name} goal={area.goal} owner={area.owner} measure={area.measure} periodId={periodId} periodLabel={periodLabel} isPillar={area.kind === "VALUE_DRIVER"} draft={draft} />}
    >
      {children}
    </Editable>
  );
}

/** The month's measure value in Edit Mode, when the area has a KPI definition to hold it. */
function EditableMeasure({ area, periodId, periodLabel, children }: { area: ReviewArea; periodId: string; periodLabel: string; children: ReactNode }) {
  const measure = area.measure;
  if (!area.id || !measure?.kpiId) return <div>{children}</div>;
  return (
    <Editable
      label={`${area.name} measure`}
      periodLocked
      editor={<MeasureValueEditor areaId={area.id} periodId={periodId} periodLabel={periodLabel} name={measure.name} target={measure.target} value={measure.value} source={measure.source} origin={measure.origin} isPillar={area.kind === "VALUE_DRIVER"} statusOverride={measure.statusOverride ?? null} approvedStatus={measure.approvedStatus ?? null} />}
    >
      {children}
    </Editable>
  );
}

function AreaSection({
  area,
  soWhats,
  periodId,
  periodLabel,
  monthName,
  scorecard,
  extra,
  layout,
  cited,
  sources,
  showSource = false,
  draft,
}: {
  area: ReviewArea;
  draft?: AreaDraft;
  soWhats: SoWhat[];
  periodId: string;
  periodLabel: string;
  monthName: string;
  scorecard: ReviewedReport["scorecards"][string] | undefined;
  /** Pillar-specific evidence the reviewed report shows after the so-whats (a trend chart, brand churn). */
  extra?: ReactNode;
  layout: PillarLayout;
  /** Source keys the month's brief cites for this section, and the month's sources. */
  cited?: string[];
  sources?: ReviewSourceEntry[];
  /** Editors and admins see where the measure's value came from on hover. */
  showSource?: boolean;
}) {
  const isPillar = area.kind === "VALUE_DRIVER";
  const gauge = measureGauge(area, goalYearFor(periodId));
  const summary = areaStatusSummary(scorecard);
  return (
    <Card id={anchor(area)} data-review-scope={area.code} className="scroll-mt-20 gap-0 p-5">
      {area.id && <SuggestFor label={area.name} heading={`# ${isPillar ? "Pillar" : "Enabler"} ${area.code}`} />}
      <EditableArea area={area} periodId={periodId} periodLabel={periodLabel} draft={draft}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-micro font-semibold uppercase tracking-eyebrow text-ink-faint">
              {isPillar ? `Pillar ${area.number}` : "Enabler"} · {area.name}
            </p>
            <h3 className="mt-1 text-lg font-semibold text-ink">{area.name}</h3>
            {area.ownerLine && <p className="mt-1 text-xs text-ink-muted">{area.ownerLine}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <MeasureStatus area={area} />
            {summary && <MixedPerformanceChip summary={summary} />}
          </div>
        </div>
      </EditableArea>

      {layout === "report" ? (
        <>
          {area.measure && (
            <EditableMeasure area={area} periodId={periodId} periodLabel={periodLabel}>
              <p className="mt-3 text-xs text-ink-muted" data-pillar-headline>
                <span className="font-semibold text-ink">{area.measure.name || "Measure not set"}</span>
                {area.measure.value
                  ? ` · ${measureValueText(area.measure) ?? ""} ${area.measure.basisLabel ?? monthName}`
                  : " · no value loaded for this month"}
              </p>
            </EditableMeasure>
          )}
          <PillarMetricTable scorecard={scorecard} monthName={monthName} />
        </>
      ) : (
        <>
          {(area.measure || area.goal) && (
            <div className="mt-4 grid gap-4 border-y border-border/70 py-4 md:grid-cols-[minmax(0,16rem)_1fr]">
              <EditableMeasure area={area} periodId={periodId} periodLabel={periodLabel}>
                <p className="text-note text-ink-faint">Measure · {area.measure?.name || "not set"}</p>
                <p
                  className="tabular text-3xl font-semibold tracking-tight text-ink"
                  title={measureValueTitle(area.measure, showSource)}
                  data-pillar-value={area.measure?.value ?? ""}
                  data-pillar-basis={area.measure?.basis ?? undefined}
                >
                  {measureValueText(area.measure) ?? "—"}
                </p>
                {area.measure?.value && (
                  <p className="mt-0.5 text-xs text-ink-faint" data-pillar-basis-label={area.measure.basisLabel ?? undefined}>
                    {area.measure.basisLabel ?? monthName}
                  </p>
                )}
                {area.measure?.secondary?.map((figure) => (
                  <p key={figure.kpiId} className="mt-0.5 text-xs text-ink-muted" data-pillar-secondary={figure.label}>
                    {secondaryValueText(figure)} {figure.label} · {figure.basisLabel}
                  </p>
                ))}
                {area.measure?.monthValue && area.measure.basis !== "MONTHLY" && (
                  <p className="mt-0.5 text-xs text-ink-muted" data-pillar-month>
                    {area.measure.monthLabel ?? monthName}{" "}
                    {formatMetricValue({ name: area.measure.name, displayFormat: area.measure.displayFormat ?? null, unit: area.measure.unit ?? null }, area.measure.monthValue)}
                  </p>
                )}
                {area.measure?.value && area.measure.source === "manual" && <p className="mt-1 text-xs text-ink-faint">Entered by hand.</p>}
                {area.measure?.value && area.measure.source === "derived" && <p className="mt-1 text-xs text-ink-faint">Calculated from {area.measure.inputs?.join(" and ")}.</p>}
                {!area.measure?.value && <p className="mt-1 text-xs text-ink-faint">No value loaded for this month.</p>}
                {area.measure?.statusOverride && <p className="mt-1 text-xs text-ink-faint">Status set by hand. Calculated: {ragLabel(area.measure.calculatedRag ?? "GREY")}.</p>}
                {area.measure?.statusGap && !area.measure.statusOverride && (
                  <p className="mt-1 text-xs text-ink-faint">{STATUS_GAP_TEXT[area.measure.statusGap]}</p>
                )}
                {area.measure?.primary === "missing" && (
                  <p className="mt-1 text-xs text-ink-faint">Primary measure not configured. Choose one on Admin › Measure mappings; no status is claimed until then.</p>
                )}
                {area.measure?.primary === "ambiguous" && (
                  <p className="mt-1 text-xs text-ink-faint">
                    More than one measure is mapped, so no primary is shown: {area.measure.ambiguousKpis?.join(", ")}. Leave one mapping active.
                  </p>
                )}
              </EditableMeasure>
              <EditableArea area={area} periodId={periodId} periodLabel={periodLabel} draft={draft}>
                <dl className="grid gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="font-semibold text-ink">Target</dt>
                    <dd className="mt-0.5 text-ink-muted">{area.measure?.target || "Not set"}</dd>
                  </div>
                  {area.goal && (
                    <div>
                      <dt className="font-semibold text-ink">Objective</dt>
                      <dd className="mt-0.5 text-ink-muted">{area.goal}</dd>
                    </div>
                  )}
                  {/*
                    FY27 planning sits beside the 2026 goal and is labelled as FY27.
                    The mapping carries it; without this line an unlabelled planning
                    total in the target text ("$26M total") read like a second goal.
                  */}
                  {area.measure?.origin?.status.context && !/\bfy\s*-?27\b/i.test(area.measure.target ?? "") && (
                    <div data-pillar-fy27>
                      <dt className="font-semibold text-ink">FY27 planning</dt>
                      <dd className="mt-0.5 text-ink-muted">{area.measure.origin.status.context}</dd>
                    </div>
                  )}
                </dl>
              </EditableArea>
              {gauge && (
                <div className="md:col-span-2">
                  <KpiGauge
                    spec={gauge}
                    status={measureStatus(area)}
                    caption={`${area.measure?.name ?? area.name}, ${monthName}. Markers are the targets the definition states; the value and its status come from the approved observation for this period.`}
                  />
                  <p className="mt-1 text-note text-ink-faint">
                    {monthName} actual against the targets the definition states
                    {area.measure?.origin?.status.basis ? ` · ${area.measure.origin.status.basis}` : ""}. The range is derived from those values, not stored.
                  </p>
                </div>
              )}
            </div>
          )}

          <PillarScorecardDetails scorecard={scorecard} monthName={monthName} />
        </>
      )}

      <AreaSoWhats area={area} soWhats={soWhats} periodId={periodId} />
      <CitedSources keys={cited} sources={sources ?? []} />

      {extra && <div className="mt-4 flex flex-col gap-4">{extra}</div>}

      <div className="mt-5">
        <p className="mb-2 text-xs font-semibold text-ink">Strategic initiatives · click a card to open its charter</p>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {area.sis.map((si) => (
            <Editable key={si.id} label={`${si.name} update`} periodLocked className="flex flex-col" editor={<SiUpdateEditor periodId={periodId} periodLabel={periodLabel} si={si} />}>
              <SiCard si={si} />
            </Editable>
          ))}
          {area.sis.length === 0 && <p className="text-xs text-ink-faint">No strategic initiatives in this area.</p>}
        </div>
      </div>
    </Card>
  );
}

function AreaSoWhats({ area, soWhats, periodId }: { area: ReviewArea; soWhats: SoWhat[]; periodId: string }) {
  const editor = <SoWhatsEditor periodId={periodId} scope={area.code} scopeLabel={area.name} items={soWhats} />;
  if (soWhats.length === 0) {
    return (
      <EditOnly>
        <Editable label={`${area.name} so-whats`} periodLocked wide className="mt-4" editor={editor}>
          <p className="rounded-lg border border-dashed border-border px-3 py-2 pr-20 text-xs text-ink-faint">No so-whats for this section. Click to add some.</p>
        </Editable>
      </EditOnly>
    );
  }
  return (
    <Editable label={`${area.name} so-whats`} periodLocked wide className="mt-4" editor={editor}>
      <p className="mb-2 text-xs font-semibold text-ink">So what</p>
      <SoWhatList items={soWhatItems(soWhats)} tone={toneForRag(area.measure?.rag)} />
    </Editable>
  );
}

/**
 * The commentary under the financial tables — the reviewed report's "so what in
 * the bridge" items. Its own scope, so it is never confused with a pillar's
 * commentary. Tones come from the stored value, item by item; nothing is
 * inferred from the wording.
 */
function FinancialSoWhats({ items, periodId, monthName }: { items: SoWhat[]; periodId: string; monthName: string }) {
  const editor = <SoWhatsEditor periodId={periodId} scope={FINANCIALS_SCOPE} scopeLabel="financial bridge" items={items} />;
  if (items.length === 0) {
    return (
      <EditOnly>
        <Editable label="financial bridge so-whats" periodLocked wide editor={editor}>
          <p className="rounded-lg border border-dashed border-border px-3 py-2 pr-20 text-xs text-ink-faint">
            No finance so-whats for this month. Click to add some.
          </p>
        </Editable>
      </EditOnly>
    );
  }
  return (
    <Editable label="financial bridge so-whats" periodLocked wide editor={editor}>
      <Card className="h-full gap-0 p-5">
        <p className="mb-2 text-xs font-semibold text-ink">So what in the bridge ({monthName} vs budget)</p>
        <SoWhatList items={soWhatItems(items)} />
      </Card>
    </Editable>
  );
}

/**
 * How to read the month — the reviewed report's "Reading October" box: the
 * event, basis or restatement that qualifies every figure below it. Each note is
 * a short bold lead followed by its text, as plain text; nothing is coloured,
 * because a note qualifies the numbers rather than judging them.
 */
export function ReadingNotes({ items, periodId, monthName }: { items: SoWhat[]; periodId: string; monthName: string }) {
  const editor = <SoWhatsEditor periodId={periodId} scope={READING_SCOPE} scopeLabel="reading notes" items={items} />;
  if (items.length === 0) {
    return (
      <EditOnly>
        <Editable label="reading notes" periodLocked wide editor={editor}>
          <p className="rounded-lg border border-dashed border-border px-3 py-2 pr-20 text-xs text-ink-faint">
            No notes on how to read {monthName}. Click to add some.
          </p>
        </Editable>
      </EditOnly>
    );
  }
  return (
    <Editable label="reading notes" periodLocked wide editor={editor}>
      <section aria-label={`Reading ${monthName}`} data-reading-notes className="rounded-lg border border-warn/40 border-l-4 border-l-warn bg-warn-soft/60 px-5 py-4 pr-20">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-warn">Reading {monthName}</p>
        <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-ink">
          {items.map((note) => (
            <li key={note.id}>
              <strong className="font-semibold">{note.headline}</strong>
              {note.body ? ` ${note.body}` : null}
            </li>
          ))}
        </ul>
      </section>
    </Editable>
  );
}

export function ReviewView({
  plan,
  period,
  periods,
  home,
  report,
  today,
  canAuthor = false,
  canEdit = false,
  aiAvailable = false,
  pillarLayout = DEFAULT_PILLAR_LAYOUT,
  draft = null,
  history = null,
}: {
  plan: ReviewPlan;
  period: ReviewPeriod;
  periods: string[];
  /** The month `/` shows; the switcher links it to `/`. */
  home: string;
  report: ReviewedReport;
  today: string;
  /** Admins (Strategy) get the full editor, where months are published. */
  canAuthor?: boolean;
  /** Admins and editors get Edit Mode. */
  canEdit?: boolean;
  /** AI is configured and on: admins get the review assistant in Edit Mode. */
  aiAvailable?: boolean;
  /** How pillar and enabler figures are laid out (Admin › Reference, or `?layout=`). */
  pillarLayout?: PillarLayout;
  /** The plan draft, for editors while it is on: what is unpublished, and the pillar values its forms edit. */
  draft?: ReviewDraft | null;
  /** The plan draft's lists, for Edit Mode's History and changes; null while the draft is off. */
  history?: ReactNode;
}) {
  const held = draft && draft.planId === plan.id ? draft : null;
  const areaDraft = (a: ReviewArea): AreaDraft | undefined => {
    const shown = held && Object.hasOwn(held.areas, a.code) ? held.areas[a.code] : undefined;
    return held && shown ? { planCode: held.planCode, shown, max: held.max } : undefined;
  };
  const pillars = plan.areas.filter((a) => a.kind === "VALUE_DRIVER");
  const enablers = plan.areas.filter((a) => a.kind === "ENABLER");
  const sis = plan.areas.flatMap((a) => a.sis);
  const windowStart = addDaysIso(today, -30);
  const windowEnd = addDaysIso(today, 60);
  const milestones: ReviewMilestone[] = sis
    .flatMap((s) => s.milestones)
    .filter((m) => !m.done && m.date && m.date >= windowStart && m.date <= windowEnd)
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const pillarLines = pillarTableLines(plan.areas, report.scorecards);
  const goalYear = goalYearFor(period.id);
  const statusTbd = sis.every((s) => !s.status);
  const hasTrend = report.charts.some((chart) => chart.series.some((series) => series.points.length > 0));
  // Charts and brand churn sit where the reviewed report puts them: the lender
  // EBITDA history in the financials, TRevPAR and brand churn in their pillars.
  const drawnCharts = report.charts.filter((chart) => chart.series.some((series) => series.points.length > 0));
  const financeCharts: TrendChart[] = [];
  const areaCharts = new Map<string, TrendChart[]>();
  // An editor also gets the charts with no points yet, in Edit Mode, so the first point can be added.
  for (const chart of canEdit ? report.charts : drawnCharts) {
    const code = chartAreaCode(chart.id, pillars);
    if (code) areaCharts.set(code, [...(areaCharts.get(code) ?? []), chart]);
    else financeCharts.push(chart);
  }
  const chartCard = (chart: TrendChart): ReactNode => {
    const card = <TrendChartCard chart={chart} />;
    const editable =
      canEdit && chart.edit ? (
        <Editable label={`${chart.title} chart`} periodLocked wide editor={<ChartPointsEditor chart={chart} periodId={period.id} periodLabel={period.label} />}>
          {card}
        </Editable>
      ) : (
        card
      );
    return drawnCharts.includes(chart) ? <Fragment key={chart.id}>{editable}</Fragment> : <EditOnly key={chart.id}>{editable}</EditOnly>;
  };
  const hasBrandChurn = report.brandChurn.rows.length > 0;
  const churnAreaCode = hasBrandChurn ? (pillars.find((a) => areaMatches(a, BRAND_CHURN_AREA))?.code ?? null) : null;
  const brandChurnCard = hasBrandChurn && (
    <div id="churn" className="scroll-mt-20">
      <p className="mb-2 text-xs font-semibold text-ink">Brand-level owner churn · {period.monthName}</p>
      <Card className="gap-0 p-5">
        <BrandChurnTable churn={report.brandChurn} monthName={period.monthName} />
      </Card>
    </div>
  );
  const pillarExtra = (code: string): ReactNode => {
    const charts = areaCharts.get(code) ?? [];
    const churn = churnAreaCode === code ? brandChurnCard : null;
    if (charts.length === 0 && !churn) return null;
    return (
      <>
        {charts.map(chartCard)}
        {churn}
      </>
    );
  };
  // Section links: the pillars under their short names, then every enabler in
  // page order (Tech & AI, Talent, Finance, Marketing, Guest).
  const jump: [string, string][] = [
    ["#summary", "Summary"],
    ["#financials", "Financials"],
    ...pillars.map((a): [string, string] => [`#${anchor(a)}`, JUMP_LABEL[a.code] ?? a.name]),
    ...enablers.map((a): [string, string] => [`#${anchor(a)}`, JUMP_LABEL[a.code] ?? a.name]),
    ["#sources", "Sources"],
  ];

  const locked = period.status === "PUBLISHED";
  const houseEditor = plan.id ? <PlanHeaderEditor planId={plan.id} mission={plan.mission} goal={plan.goal} values={plan.values} /> : null;
  const roof = (
    <div className="strategy-house__roof">
      {plan.mission && <p>Mission · {plan.mission}</p>}
      {plan.goal && <p>{plan.goal}</p>}
    </div>
  );
  const values = plan.values.length > 0 && <div className="strategy-house__values">{plan.values.join(" · ")}</div>;

  // The month's details sit in the page header, under the lead, as on the reviewed report.
  const details = [
    plan.title ?? "No active plan",
    period.preparedBy ? `Prepared by ${period.preparedBy}` : null,
    period.meetingDate ? `ELT meeting ${fmtLong(period.meetingDate)}` : null,
    period.dataAsOf ? `Data as of ${fmtLong(period.dataAsOf)}` : "No figures loaded for this month",
    "Highly confidential",
  ].filter((text): text is string => text !== null);
  const detailsLine = (
    <div data-review-scope={DETAILS_SCOPE} className="min-w-0">
      <SuggestFor label="Review details" heading="the front matter: prepared_by, data_as_of, meeting_date" factsOnly />
      <Editable
        label="review details"
        periodLocked
        editor={
          <ReviewDetailsEditor
            periodId={period.id}
            periodLabel={period.label}
            preparedBy={period.preparedBy}
            meetingDate={period.meetingDate}
            updatesDueDate={period.updatesDueDate}
            dataAsOf={period.dataAsOfOverride}
            observedAsOf={period.observedAsOf}
          />
        }
      >
        <p className="flex flex-wrap gap-x-5 gap-y-1 pr-20">
          {details.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </p>
      </Editable>
    </div>
  );

  const page = (
    <div className="mx-auto flex max-w-page flex-col gap-8">
      <PageHeader
        eyebrow="Awayday · Monthly Strategy Review"
        title={`${period.label} Strategy Review`}
        description="Where each pillar stands, the SIs behind it, and what the ELT needs to decide next."
        meta={detailsLine}
        actions={
          <>
            <PeriodStatusBadge status={period.status} />
            <PeriodSwitcher periods={periods} current={period.id} home={home} />
            <DownloadDeckButton model={buildReviewDeck(plan, period, report)} />
            {canEdit && <EditModeToggle />}
            <AssistantButton />
          </>
        }
      />

      {held && <DraftNotice planCode={held.planCode} count={held.openChanges} className="-mt-4" />}

      <section aria-labelledby="where-to-go-title" className="-mt-4 grid gap-3 border-y border-border py-4 sm:grid-cols-[minmax(8rem,0.7fr)_1fr_1fr] sm:items-center sm:gap-6">
        <h2 id="where-to-go-title" className="text-sm font-semibold text-ink">Where to go</h2>
        <Link href="/" aria-current="page" className="group rounded-md p-2 -mx-2 hover:bg-surface-2">
          <span className="block text-sm font-semibold text-navy-deep">Strategy Review</span>
          <span className="mt-0.5 block text-xs text-ink-muted">See overall progress, pillar health, milestones and asks.</span>
        </Link>
        <Link href="/inbox" className="group rounded-md p-2 -mx-2 hover:bg-surface-2">
          <span className="block text-sm font-semibold text-navy-deep">Inbox</span>
          <span className="mt-0.5 block text-xs text-ink-muted">Update your initiatives and submit monthly progress.</span>
        </Link>
      </section>

      <nav aria-label="On this page" className="sticky top-0 z-10 -mx-2 flex gap-1 overflow-x-auto border-y border-border bg-bg/95 px-2 py-2 text-xs backdrop-blur">
        {jump.map(([href, label]) => (
          <a key={href} href={href} className="whitespace-nowrap rounded-md px-3 py-1.5 text-ink-muted hover:bg-surface-2 hover:text-ink">
            {label}
          </a>
        ))}
      </nav>

      {statusTbd && <p className="-mt-4 text-xs text-ink-faint">No SI has a status yet. Owners set it in Inbox.</p>}

      <div data-review-scope={READING_SCOPE} className="scroll-mt-20">
        <SuggestFor label="Reading notes" heading="# Reading" />
        <ReadingNotes items={period.reading} periodId={period.id} monthName={period.monthName} />
        <CitedSources keys={period.citations[READING_SCOPE]} sources={period.reviewSources} />
      </div>

      <section id="house" className="strategy-house scroll-mt-20" aria-label="Strategy house">
        {houseEditor ? <Editable label="strategy house" editor={houseEditor}>{roof}</Editable> : roof}
        <div className="strategy-house__pillars" style={{ "--house-cols": Math.max(1, pillars.length) } as CSSProperties}>
          {pillars.map((a) => {
            const tone = a.measure ? ragTone(a.measure.rag) : null;
            const houseSummary = areaStatusSummary(report.scorecards[a.code]);
            return (
              <EditableArea key={a.code} area={a} periodId={period.id} periodLabel={period.label} draft={areaDraft(a)} className="flex flex-col">
                <a
                  href={`#${anchor(a)}`}
                  className={`strategy-house__pillar flex-1 ${tone ? `strategy-house__pillar--${tone}` : ""}`}
                  data-house-pillar={a.code}
                  data-house-tone={tone ?? undefined}
                >
                  <span className="text-sm font-semibold text-ink">{a.number} · {a.name}</span>
                  {a.ownerLine && <span className="mt-0.5 text-note text-ink-faint">{a.ownerLine}</span>}
                  <span className="mt-1.5 text-note leading-4 text-ink-muted">{a.measure?.name || "Measure not set"}</span>
                  {a.measure?.primary === "ambiguous" && <span className="text-nano text-ink-faint">Primary measure ambiguous</span>}
                  {a.measure?.primary === "missing" && <span className="text-nano text-ink-faint">Primary measure not selected</span>}
                  <span className="flex flex-wrap items-baseline gap-1.5">
                    <span
                      className="tabular text-2xl font-semibold leading-tight text-ink"
                      title={measureValueTitle(a.measure, canEdit)}
                      data-pillar-value={a.measure?.value ?? ""}
                      data-pillar-basis={a.measure?.basis ?? undefined}
                      data-pillar-display={measureValueText(a.measure) ?? undefined}
                    >
                      {measureValueText(a.measure) ?? "—"}
                    </span>
                    {/* The basis the figure is read on: YTD, LTM or the month's
                        own name. A YTD observation is never captioned "October". */}
                    <span className="text-nano text-ink-faint" data-pillar-basis-label={a.measure?.basisLabel ?? undefined}>
                      {a.measure?.basisLabel ?? period.monthName}
                    </span>
                  </span>
                  {a.measure?.secondary?.map((figure) => (
                    <span key={figure.kpiId} className="text-note leading-4 text-ink-muted" data-pillar-secondary={figure.label}>
                      {secondaryValueText(figure)} {figure.label} · {figure.basisLabel}
                    </span>
                  ))}
                  {a.measure?.monthValue && a.measure.basis !== "MONTHLY" && (
                    <span className="text-note leading-4 text-ink-muted" data-pillar-month>
                      {a.measure.monthLabel ?? period.monthName}{" "}
                      {formatMetricValue({ name: a.measure.name, displayFormat: a.measure.displayFormat ?? null, unit: a.measure.unit ?? null }, a.measure.monthValue)}
                    </span>
                  )}
                  {a.measure?.target && <span className="text-note leading-4 text-ink-muted">Target {a.measure.target}</span>}
                  <span className="mt-1 flex flex-wrap items-center gap-1">
                    <MeasureStatus area={a} />
                    {houseSummary && <MixedPerformanceChip summary={houseSummary} />}
                  </span>
                  <span className="strategy-house__si-list">
                    {a.sis.map((si) => <span key={si.id}>{si.name}</span>)}
                  </span>
                </a>
              </EditableArea>
            );
          })}
        </div>
        {enablers.length > 0 && (
          <div className="strategy-house__enablers" style={{ "--house-cols": enablers.length } as CSSProperties}>
            {enablers.map((a) => (
              <EditableArea key={a.code} area={a} periodId={period.id} periodLabel={period.label} draft={areaDraft(a)} className="flex flex-col">
                <a href={`#${anchor(a)}`} className="flex-1">
                  <span className="font-semibold text-ink">{a.name}</span>
                  {a.ownerLine && <span className="block text-note text-ink-muted">{a.ownerLine}</span>}
                  <span className="strategy-house__si-list">
                    {a.sis.map((si) => <span key={si.id}>{si.name}</span>)}
                  </span>
                </a>
              </EditableArea>
            ))}
          </div>
        )}
        {values && (houseEditor ? <Editable label="strategy house values" editor={houseEditor}>{values}</Editable> : values)}
      </section>

      {/* Review order from the Strategy team's Tool feedback (Nov 2026): the house
          introduces the plan, then the Summary (headline cards, their so-whats and
          where each pillar stands), then the financials and the pillars. */}
      <section id="summary" data-review-scope={SUMMARY_SCOPE} className="scroll-mt-20">
        <SectionTitle>Summary · {period.monthName}</SectionTitle>
        <SuggestFor label="Summary" heading="# Summary" />
        <ExecSummary cards={report.execCards} monthName={period.monthName} />
        {/* The reviewed report puts its four "so what" bullets directly under the
            headline cards, and so does this page: the takeaways belong with the
            figures they are drawn from, not further down the page. */}
        <Editable
          label="summary so-whats"
          periodLocked
          wide
          className="mt-4"
          editor={<SoWhatsEditor periodId={period.id} scope={SUMMARY_SCOPE} scopeLabel="summary" items={period.summary} />}
        >
          {period.summary.length > 0 ? (
            <Card className="gap-0 p-5">
              <p className="mb-3 text-xs font-semibold text-ink">So what</p>
              <SoWhatList items={soWhatItems(period.summary)} tone={toneForStatuses(pillars.map(measureStatus))} />
            </Card>
          ) : (
            <NoDataNote>Strategy hasn&apos;t written the so-whats for {period.label} yet.</NoDataNote>
          )}
        </Editable>
        <CitedSources keys={period.citations[SUMMARY_SCOPE]} sources={period.reviewSources} />
        <p className="mt-2 text-note text-ink-faint">
          {report.counts.metricsWithValues > 0
            ? `${report.counts.metricsWithValues} reviewed metrics have a value for ${period.label}, across ${report.counts.populations} reporting ${report.counts.populations === 1 ? "population" : "populations"}. Each card names the population it belongs to; values are never carried across populations.`
            : `No reviewed-report observations are loaded for ${period.label}. The cards show the identity each one needs.`}
          {report.counts.unlinkedMetrics > 0
            ? ` ${report.counts.unlinkedMetrics} reviewed ${report.counts.unlinkedMetrics === 1 ? "metric is" : "metrics are"} not linked to a pillar yet, so they appear in the report tables but not in a scorecard.`
            : ""}
        </p>
        <h3 className="mb-3 mt-6 text-xs font-semibold text-ink">Where the pillars stand · {period.monthName}</h3>
        {pillarLines.length > 0 ? (
          <Card className="gap-0 p-5">
            <DataTable
              minWidth="40rem"
              columns={[
                { key: "pillar", label: "Pillar" },
                { key: "measure", label: "Measure", align: "left" },
                { key: "month", label: period.monthName.slice(0, 3), numeric: true },
                { key: "ytd", label: "YTD", numeric: true },
                // From January 2027 the 2026 goal no longer judges anything, so it is not shown.
                ...(goalYear === "2026" ? [{ key: "goal", label: "2026 goal", numeric: true }] : []),
                { key: "fy27", label: "FY27", numeric: true },
                { key: "status", label: "Status", align: "left" as const },
              ]}
              rows={pillarLines.map((line) => ({ id: line.id, cells: { ...line } }))}
            />
            <p className="mt-2 text-note text-ink-faint">
              {goalYear === "FY27"
                ? "Pillar status is judged against the FY27 budget; FY27 shows budget / stretch from the target each measure states."
                : "Pillar status is judged against the 2026 goal; FY27 shows budget / stretch from the target each measure states."}
            </p>
          </Card>
        ) : (
          <NoDataNote>No pillar measure has a value for {period.label} yet.</NoDataNote>
        )}
      </section>

      {/* The reviewed report's financials: the Base Business P&L in P&L order, the
          KPI tables, then the lender EBITDA history beside the bridge so-whats. */}
      <section id="financials" data-review-scope={FINANCIALS_SCOPE} className="scroll-mt-20">
        <SectionTitle>{period.monthName} financials</SectionTitle>
        <SuggestFor label="Financials" heading="# Financials" />
        {[...report.sections]
          .sort((x, y) => Number(y.kind === "base-business") - Number(x.kind === "base-business"))
          .map((section) => {
            const title = section.kind === "base-business" ? "Base Business P&L" : "Operating, unit economics and other reviewed KPIs";
            const card = (
            <PopulationCard
              key={section.id}
              title={title}
              scopeLabel={section.scopeLabel}
              description={
                section.kind === "base-business"
                  ? "User-reviewed strategy report, Base Business only. Not directly comparable with Awayday consolidated totals."
                  : "User-reviewed strategy report. Source definitions and reporting populations vary by metric; each metric keeps its own identity."
              }
            >
              <ReportSectionTable section={section} monthName={period.monthName} />
            </PopulationCard>
            );
            return canEdit ? (
              <Editable key={section.id} label={title} periodLocked wide editor={<TableCellsEditor section={section} title={title} periodId={period.id} periodLabel={period.label} />}>
                {card}
              </Editable>
            ) : (
              card
            );
          })}
        {report.sections.length === 0 && (
          <p className="mt-4 rounded-lg border border-dashed border-border px-4 py-3 text-xs text-ink-muted">
            No user-reviewed report tables are loaded for {period.label}.
          </p>
        )}
        <div className={`mt-4 grid gap-4 ${financeCharts.some((chart) => drawnCharts.includes(chart)) ? "xl:grid-cols-2" : ""}`}>
          {financeCharts.map(chartCard)}
          <div>
            <FinancialSoWhats items={period.financials} periodId={period.id} monthName={period.monthName} />
            <CitedSources keys={period.citations[FINANCIALS_SCOPE]} sources={period.reviewSources} />
          </div>
        </div>

        {!hasTrend && (
          <p className="mt-3 text-note text-ink-faint">
            Historical series are not loaded for {period.label}. Expected identity: one approved actual per month — LTM for the LTM Pro Forma Lender EBITDA, year
            to date for Base Business Adjusted EBITDA, and monthly for AwayDNA TRevPAR. They appear here and in the TRevPAR pillar once those observations exist.
          </p>
        )}
        {!hasBrandChurn && (
          <p className="mt-1 text-note text-ink-faint">
            Brand-level churn is not loaded: no reviewed churn observation carries a brand in its entityId for {period.label}.
          </p>
        )}
      </section>

      {hasBrandChurn && !churnAreaCode && (
        <section className="scroll-mt-20">{brandChurnCard}</section>
      )}

      <section id="pillars" className="flex scroll-mt-20 flex-col gap-4">
        <SectionTitle>Value creation pillars</SectionTitle>
        {pillars.map((a) => (
          <AreaSection
            showSource={canEdit}
            draft={areaDraft(a)}
            key={a.code}
            area={a}
            soWhats={period.areaSoWhats[a.code] ?? []}
            periodId={period.id}
            periodLabel={period.label}
            monthName={period.monthName}
            scorecard={report.scorecards[a.code]}
            extra={pillarExtra(a.code)}
            layout={pillarLayout}
            cited={period.citations[a.code]}
            sources={period.reviewSources}
          />
        ))}
        {pillars.length === 0 && <NoDataNote>The active plan has no value drivers.</NoDataNote>}
      </section>

      {enablers.length > 0 && (
        <section id="enablers" className="flex scroll-mt-20 flex-col gap-4">
          <SectionTitle>Enablers</SectionTitle>
          {enablers.map((a) => (
            <AreaSection
              showSource={canEdit}
              draft={areaDraft(a)}
              key={a.code}
              area={a}
              soWhats={period.areaSoWhats[a.code] ?? []}
              periodId={period.id}
              periodLabel={period.label}
              monthName={period.monthName}
              scorecard={report.scorecards[a.code]}
              layout={pillarLayout}
              cited={period.citations[a.code]}
              sources={period.reviewSources}
            />
          ))}
        </section>
      )}

      <section id="milestones" className="scroll-mt-20">
        <SectionTitle aside={<Link href="/timeline" className="text-navy hover:underline">Open full timeline</Link>}>Next 60 days</SectionTitle>
        <p className="mb-3 text-xs text-ink-muted">Milestones the ELT should hold. Amber dates have passed and need a status.</p>
        <SummaryGantt milestones={milestones} today={today} />
      </section>

      <section id="asks" className="scroll-mt-20">
        <SectionTitle aside={<Link href="/asks" className="text-navy hover:underline">Open full view</Link>}>Asks by leader</SectionTitle>
        <p className="mb-3 text-xs text-ink-muted">The same two asks for every SI: latest progress, what next. Click an SI to open its charter.</p>
        <AsksByLeaderToggle sis={sis} today={today} compact />
      </section>

      <Card id="sources" data-review-scope={NOTES_SCOPE} className="scroll-mt-20 gap-0 p-5">
        <SectionTitle
          aside={
            <Button asChild variant="secondary" size="sm">
              <Link href="/definitions">Metric definitions</Link>
            </Button>
          }
        >
          Sources
        </SectionTitle>
        <SuggestFor label="Data notes" heading="# Data notes" />
        <BriefSources sources={period.reviewSources} notes={period.notes} canDownload={canEdit} />
        <ul className="list-disc space-y-1.5 pl-4 text-xs text-ink-muted">
          {plan.sourceFileName && <li>{plan.sourceFileName} · pillars, targets, SIs and milestones</li>}
          {period.sources.map((s) => (
            <li key={s}>{s} · Finance figures for {period.label}</li>
          ))}
          {!plan.sourceFileName && period.sources.length === 0 && <li>No source documents recorded.</li>}
        </ul>
        <p className="mt-4 border-t border-border/70 pt-3 text-note text-ink-faint">Prepared by {period.preparedBy ? `Strategy (${period.preparedBy})` : "Strategy"} for ELT discussion. Highly confidential.</p>
      </Card>
    </div>
  );

  if (!canEdit) return page;
  const historyButton = history && <DraftHistoryButton>{history}</DraftHistoryButton>;
  return (
    <EditModeProvider locked={locked}>
      {canAuthor && aiAvailable ? (
        // Admins also get the review assistant: a chat that walks them through the month and suggests changes.
        <ReviewChatRoot periodId={period.id}>
          {page}
          <EditModeBar periodId={period.id} periodLabel={period.label} canPublish={canAuthor} extra={<>{historyButton}<ChatToggle /></>} />
        </ReviewChatRoot>
      ) : (
        <>
          {page}
          <EditModeBar periodId={period.id} periodLabel={period.label} canPublish={canAuthor} extra={historyButton} />
        </>
      )}
    </EditModeProvider>
  );
}
