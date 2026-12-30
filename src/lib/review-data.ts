import { cache } from "react";
import type { InitiativeMeasure, InitiativeMeasureReading } from "@/generated/prisma/client";
import { formatMeasureValue, latestReading, measureFigure, measureRag, measureUpdatedInPeriod, metricRows, OWN_PCT_KIND, pctSettingMeasure, shownProgress } from "@/lib/measures";
import { prisma } from "@/lib/prisma";
import { getActivePlan } from "@/lib/active-plan";
import { retiredWithinReview, reviewPeriodInitiativeWhere } from "@/lib/retirement";
import { PUBLICATION_APPROVED } from "@/lib/kpi";
import { deriveMeasure, formatDerivedMeasure, mappingInputKeys, mappingRag, measureOrigin, parseMeasureNumber, plainNumberRag, statusGap } from "@/lib/kpi-measure-mapping";
import { ambiguousMeasureNames, selectPrimaryMeasure } from "@/lib/primary-measure";
import { MANUAL_SOURCE_CATEGORY, measureValue, type KpiRow } from "@/lib/review-kpi";
import { goalQuantityFor, isPlanningFigure, metricKind, pairedBasisName, pairedCounterpartNames, parseTargetMarkers, primaryGoalMarker, goalYearFor, goalYearLabel, quantityOfKind, ratingKind, sameQuantity } from "@/lib/review-format";
import {
  FINANCIALS_SCOPE,
  READING_SCOPE,
  NOTES_SCOPE,
  PILLAR_STATUS_RAG,
  parseApprovedPillarStatus,
  DEFAULT_MONTH_SETTING_KEY,
  defaultPeriod,
  isoDay,
  parseDefaultMonth,
  periodLabel,
  periodMonthName,
  reviewBasisLabel,
  reviewPeriods,
  shortCode,
  splitNames,
  synthesiseAreas,
  SUMMARY_SCOPE,
  updatePeriods,
  type ReviewArea,
  type ReviewSecondaryFigure,
  type ReviewSiMetric,
  type ReviewPeriodStatus,
  type ReviewSi,
  type SoWhat,
} from "@/lib/review-model";

export type ReviewPlan = {
  id: string | null;
  code: string | null;
  title: string | null;
  sourceFileName: string | null;
  /** Strategy-house roof, edited on Admin > Plan versions. */
  mission: string | null;
  goal: string | null;
  values: string[];
  /** True when the plan has no StrategicArea rows and areas come from cimDriver. */
  synthesised: boolean;
  areas: ReviewArea[];
};

export type ReviewPeriod = {
  id: string;
  label: string;
  monthName: string;
  /** True when Strategy has saved this month (a ReviewPeriod row exists). */
  stored: boolean;
  /** DRAFT until Strategy publishes; a month with no row is a draft. */
  status: ReviewPeriodStatus;
  preparedBy: string | null;
  meetingDate: string | null;
  updatesDueDate: string | null;
  /** The stored override, else the newest observedAt among the period's KPI values (ISO days). */
  dataAsOf: string | null;
  /** Newest observedAt among the period's KPI values, ignoring the override. */
  observedAsOf: string | null;
  /** The data-as-of Strategy typed in, if any. */
  dataAsOfOverride: string | null;
  sources: string[];
  /** How to read the month (the reviewed report's "Reading <month>" box), in order. */
  reading: SoWhat[];
  /** The month's data notes (bases, restatements, disagreements between packs), in order. */
  notes: SoWhat[];
  /** The sources the month's review brief listed, in order. */
  reviewSources: ReviewSourceEntry[];
  /** Source keys each section cites, by so-what scope (READING, SUMMARY, FINANCIALS, NOTES or an area code). */
  citations: Record<string, string[]>;
  /** The summary so-whats, in order. */
  summary: SoWhat[];
  /** The financial bridge so-whats (the commentary under the financial tables), in order. */
  financials: SoWhat[];
  /** So-whats per StrategicArea code, in order. */
  areaSoWhats: Record<string, SoWhat[]>;
};

/** A source as the review brief listed it. `href` is set only for a location a browser can open safely. */
export type ReviewSourceEntry = {
  key: string;
  title: string;
  kind: string;
  location: string | null;
  href: string | null;
  retrieved: string | null;
  covers: string | null;
};

/** Where a source opens: https links as given, an uploaded file through the app's guarded download route. */
export function sourceHref(kind: string, location: string | null, fileIds: ReadonlyMap<string, string>): string | null {
  if (!location) return null;
  if (kind === "link" || kind === "sharepoint") {
    try {
      const url = new URL(location);
      return url.protocol === "https:" ? url.toString() : null;
    } catch {
      return null;
    }
  }
  if (kind === "r2") {
    const id = fileIds.get(location);
    return id ? `/api/review-sources/${id}` : null;
  }
  return null;
}

type InitiativeMeasureWithReadings = InitiativeMeasure & { readings: InitiativeMeasureReading[] };

const OBSERVATION_SELECT = {
  kpiId: true,
  value: true,
  reportingPeriod: true,
  observedAt: true,
  refreshedAt: true,
  quality: true,
  publicationState: true,
  revision: true,
  reportingScope: true,
  comparisonBasis: true,
  timeBasis: true,
  entityScope: true,
  entityId: true,
  authorityRank: true,
  sourceDocumentName: true,
  sourceCategory: true,
  sourceLocation: true,
  evidence: true,
} as const;

const currentObservationWhere = {
  publicationState: PUBLICATION_APPROVED,
  quality: { notIn: ["INVALID", "UNAVAILABLE"] },
};

/** The period's current rows for each metric a mapping reads, plus the metrics' names. */
export async function loadMappingInputs(keys: readonly string[], period: string) {
  const defs = keys.length
    ? await prisma.kpiDefinition.findMany({
        where: { metricKey: { in: [...keys] } },
        select: { metricKey: true, name: true, observations: { where: { ...currentObservationWhere, reportingPeriod: period }, select: OBSERVATION_SELECT } },
      })
    : [];
  return {
    rows: new Map(defs.map((d) => [d.metricKey, d.observations as KpiRow[]])),
    names: new Map(defs.map((d) => [d.metricKey, d.name])),
  };
}

/**
 * The percent the SI's lead entered, when that is what sets percent complete.
 * A published month shows it by that month's own entries, so choosing it or
 * leaving it later doesn't change a month already reviewed.
 */
function ownPctMetric(measures: InitiativeMeasureWithReadings[], through: string | null): ReviewSiMetric | null {
  const own = measures.find((m) => m.kind === OWN_PCT_KIND);
  const latest = own && latestReading(own.readings, through);
  if (!own || !latest) return null;
  if (own.target == null && !(through && measureUpdatedInPeriod({ readings: [latest] }, through))) return null;
  return { id: own.id, name: "% complete, entered by the lead", progress: latest.value / 100, baseline: null, latest: `${latest.value}%`, target: null, stretch: null, setsPct: true, rag: "GREY", own: true };
}

/** The SI's metric rows in the charter's order, each as of the review month when it is published. */
function siMetrics(
  i: { valueType: string; progressActual: number | null; progressTarget: number | null; measures: InitiativeMeasureWithReadings[] },
  through: string | null,
): ReviewSiMetric[] {
  const own = i.valueType === "VALUE" ? ownPctMetric(i.measures, through) : null;
  const ordered = metricRows(i.measures).sort((a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime());
  const setter = own ? null : pctSettingMeasure(ordered, i);
  const rows = ordered.map((m): ReviewSiMetric => {
    const latest = latestReading(m.readings, through);
    return {
      id: m.id,
      name: m.name,
      progress: shownProgress(m, through),
      baseline: measureFigure(m.baseline, m.baselineText, m.unit),
      latest: latest ? formatMeasureValue(latest.value, m.unit) : null,
      target: measureFigure(m.target, m.targetText, m.unit),
      stretch: measureFigure(m.stretch, m.stretchText, m.unit),
      setsPct: setter?.id === m.id,
      rag: measureRag(latest?.value, m),
    };
  });
  return own ? [own, ...rows] : rows;
}

/** Every review period, newest first, and which of them are published. */
export const getReviewPeriodIndex = cache(async (): Promise<{ periods: string[]; published: string[] }> => {
  const [kpi, updates, stored] = await Promise.all([
    prisma.kpiObservation.findMany({ where: currentObservationWhere, select: { reportingPeriod: true }, distinct: ["reportingPeriod"] }),
    prisma.initiativeUpdate.findMany({ where: { reportingPeriod: { not: null } }, select: { reportingPeriod: true }, distinct: ["reportingPeriod"] }),
    prisma.reviewPeriod.findMany({ select: { id: true, status: true } }),
  ]);
  const periods = reviewPeriods([...kpi.map((k) => k.reportingPeriod), ...updates.map((u) => u.reportingPeriod), ...stored.map((p) => p.id)]);
  return { periods, published: stored.filter((p) => p.status === "PUBLISHED").map((p) => p.id) };
});

/** Period header (label, status, prepared by, dates, sources) and its so-whats. */
export const getReviewPeriod = cache(async (id: string): Promise<ReviewPeriod> => {
  const [rows, stored] = await Promise.all([
    // Values typed in on the review don't move "data as of": that dates the loaded figures.
    prisma.kpiObservation.findMany({
      where: { ...currentObservationWhere, reportingPeriod: id, OR: [{ sourceCategory: null }, { sourceCategory: { not: MANUAL_SOURCE_CATEGORY } }] },
      select: { observedAt: true, sourceDocumentName: true },
    }),
    prisma.reviewPeriod.findUnique({
      where: { id },
      include: {
        soWhats: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { id: true, scope: true, headline: true, body: true, tone: true } },
        sources: { orderBy: { order: "asc" }, select: { key: true, title: true, kind: true, location: true, retrieved: true, covers: true } },
        citations: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, sourceKey: true } },
        sourceFiles: { select: { id: true, storageKey: true } },
      },
    }),
  ]);
  const latest = rows.reduce<Date | null>((max, r) => (!max || r.observedAt > max ? r.observedAt : max), null);
  const sources = [...new Set(rows.map((r) => r.sourceDocumentName).filter((s): s is string => Boolean(s)))].sort();
  const reading: SoWhat[] = [];
  const notes: SoWhat[] = [];
  const summary: SoWhat[] = [];
  const financials: SoWhat[] = [];
  const areaSoWhats: Record<string, SoWhat[]> = {};
  for (const { scope, ...soWhat } of stored?.soWhats ?? []) {
    if (scope === SUMMARY_SCOPE) summary.push(soWhat);
    // The reading notes qualify the whole page, so they are their own section too.
    else if (scope === READING_SCOPE) reading.push(soWhat);
    else if (scope === NOTES_SCOPE) notes.push(soWhat);
    // The financial-bridge commentary is its own section, so it is never
    // mistaken for an area of the plan.
    else if (scope === FINANCIALS_SCOPE) financials.push(soWhat);
    else (areaSoWhats[scope] ??= []).push(soWhat);
  }
  return {
    id,
    label: periodLabel(id),
    monthName: periodMonthName(id),
    stored: Boolean(stored),
    status: stored?.status ?? "DRAFT",
    preparedBy: stored?.preparedBy ?? null,
    meetingDate: isoDay(stored?.meetingDate),
    updatesDueDate: isoDay(stored?.updatesDueDate),
    dataAsOf: isoDay(stored?.dataAsOf) ?? isoDay(latest),
    observedAsOf: isoDay(latest),
    dataAsOfOverride: isoDay(stored?.dataAsOf),
    sources,
    reading,
    notes,
    reviewSources: (stored?.sources ?? []).map((source) => ({
      key: source.key,
      title: source.title,
      kind: source.kind,
      location: source.location,
      href: sourceHref(source.kind, source.location, new Map((stored?.sourceFiles ?? []).map((f) => [f.storageKey, f.id]))),
      retrieved: isoDay(source.retrieved),
      covers: source.covers,
    })),
    citations: (stored?.citations ?? []).reduce<Record<string, string[]>>((acc, c) => ((acc[c.scope] ??= []).push(c.sourceKey), acc), {}),
    summary,
    financials,
    areaSoWhats,
  };
});

/**
 * The active plan, normalised for the review: areas (StrategicArea rows, or
 * synthesised from cimDriver when the plan has none) with their SIs, this
 * period's update, milestones, actions and ELT asks.
 */
export const getReviewPlan = cache(async (period: string): Promise<ReviewPlan> => {
  const plan = await getActivePlan();
  const planWhere = plan ? { planVersionId: plan.id } : {};
  const [version, areaRows, initiatives, review] = await Promise.all([
    plan ? prisma.planVersion.findUnique({ where: { id: plan.id }, select: { sourceFileName: true, mission: true, goal: true, values: true } }) : null,
    plan
      ? prisma.strategicArea.findMany({
          where: { planVersionId: plan.id },
          orderBy: [{ kind: "desc" }, { order: "asc" }],
          // Every KPI the area owns, in whatever order the database returns them.
          // The primary measure is chosen by its active mapping below, never by
          // this list's order or by the KPI's name.
          include: {
            pillarStatuses: { where: { periodId: period }, select: { status: true } },
            // `displayFormat` and `unit` describe how the figure is stated, so the
            // headline can format it with the one shared formatter.
            kpis: { select: { id: true, name: true, target: true, displayFormat: true, unit: true, measureMapping: true, observations: { where: currentObservationWhere, select: OBSERVATION_SELECT } } },
          },
        })
      : [],
    // SIs live for at least part of the month: one retired before the month
    // began is left out, one retired during it is shown and marked retired.
    prisma.initiative.findMany({
      where: { AND: [planWhere, reviewPeriodInitiativeWhere(period)] },
      orderBy: { code: "asc" },
      include: {
        updates: { orderBy: { createdAt: "desc" } },
        milestones: { orderBy: [{ dueAt: "asc" }, { order: "asc" }] },
        actionItems: { orderBy: [{ dueAt: "asc" }, { order: "asc" }] },
        eltRequests: { orderBy: { order: "asc" } },
        measures: { include: { readings: true } },
      },
    }),
    prisma.reviewPeriod.findUnique({ where: { id: period }, select: { status: true } }),
  ]);
  // A published month is final, so later values don't change it. A draft shows the latest.
  const valuesThrough = review?.status === "PUBLISHED" ? period : null;

  // Metrics the primary measures are mapped to, which aren't tied to an area
  // themselves. The mapping is the persisted declaration of the primary measure.
  const primaryMapping = (a: (typeof areaRows)[number]) => {
    const selection = selectPrimaryMeasure(a.kpis);
    const mapping = selection.status === "selected" ? selection.kpi.measureMapping : null;
    return mapping?.active ? mapping : null;
  };
  const inputKeys = [...new Set(areaRows.flatMap((a) => {
    const mapping = primaryMapping(a);
    return mapping ? mappingInputKeys(mapping) : [];
  }))];
  const { rows: inputRows, names: inputNames } = await loadMappingInputs(inputKeys, period);

  // Every KPI the plan's areas own, by name. The October review states two of its
  // primary measures on both bases ("… vs PY (Reported)" and "… vs PY (Ex-OTA)");
  // pairing them by the basis their own names state lets the card show the second
  // reviewed figure without any figure or definition being written into code.
  const kpisByName = new Map<string, (typeof areaRows)[number]["kpis"][number]>();
  for (const area of areaRows) for (const k of area.kpis) kpisByName.set(k.name.trim().toLowerCase(), k);
  // A primary's second basis is usually a reviewed definition the pillar does not
  // own yet, so it is loaded by the name the primary's own wording states:
  // "… vs PY (Ex-OTA)" beside "… vs PY (Reported)". The names come from the
  // primaries already selected — five in the October plan — so the lookup is one
  // bounded query, never a scan, and it runs at all only when a name pairs.
  const primaryNames = areaRows.flatMap((a) => {
    const selection = selectPrimaryMeasure(a.kpis);
    return selection.status === "selected" ? [selection.kpi.name] : [];
  });
  const counterpartNames = pairedCounterpartNames(primaryNames);
  const pairedKpis =
    counterpartNames.length === 0
      ? []
      : await prisma.kpiDefinition.findMany({
          where: { OR: counterpartNames.map((name) => ({ name: { equals: name, mode: "insensitive" as const } })) },
          select: { id: true, name: true, target: true, displayFormat: true, unit: true, measureMapping: true, observations: { where: currentObservationWhere, select: OBSERVATION_SELECT } },
        });
  // The area's own copy wins: it carries the same columns and is already the
  // definition the pillar is judged on.
  for (const k of pairedKpis) {
    const key = k.name.trim().toLowerCase();
    if (!kpisByName.has(key)) kpisByName.set(key, k);
  }

  const monthName = periodMonthName(period);
  const synthesised = areaRows.length === 0;
  type AreaSeed = Omit<ReviewArea, "sis" | "number"> & { match: (i: (typeof initiatives)[number]) => boolean };
  const seeds: AreaSeed[] = synthesised
    ? synthesiseAreas(initiatives.map((i) => i.cimDriver)).map((a) => ({
        id: null,
        code: a.code,
        name: a.name,
        kind: a.kind,
        goal: null,
        owner: null,
        ownerLine: null,
        measure: null,
        match: (i) => ((i.cimDriver && i.cimDriver.trim()) || "Other") === a.driver,
      }))
    : areaRows.map((a) => {
        // The primary measure is the KPI with an active measure mapping. A
        // pillar with no such mapping, or with more than one, gets a neutral
        // state rather than an alphabetical pick.
        const selection = selectPrimaryMeasure(a.kpis);
        const kpi = selection.status === "selected" ? selection.kpi : null;
        const mapping = kpi?.measureMapping?.active ? kpi.measureMapping : null;
        // The measure's own value, in the basis the mapping declares: a YTD
        // mapping must never show the month's figure beside a year-to-date
        // status. A metric with no mapping keeps the plain newest value.
        const obs = kpi ? measureValue(kpi.observations as KpiRow[], period, mapping?.timeBasis ?? null) : null;
        // The basis the headline actually reports on. The card states this basis,
        // so a YTD figure is never captioned with the month's name.
        const observedBasis = (obs?.timeBasis as string | null | undefined) ?? (mapping?.timeBasis ?? null);
        // The month's own figure for the same definition, population and basis —
        // shown beside a YTD or LTM headline as supporting context, never instead
        // of it. Nothing is derived: when the month's row is not stored, this is
        // null and the card says nothing about the month.
        const sameScopeAsObs = (row: KpiRow) =>
          (row.reportingScope ?? "") === (obs?.reportingScope ?? "") && (row.entityScope ?? "") === (obs?.entityScope ?? "");
        const monthlyObs =
          kpi && obs && observedBasis !== "MONTHLY"
            ? ((kpi.observations as KpiRow[]).find(
                (row) => row.reportingPeriod === period && (row.timeBasis ?? "YTD") === "MONTHLY" && (row.comparisonBasis ?? "ACTUAL") === "ACTUAL" && sameScopeAsObs(row),
              ) ?? null)
            : null;
        // The same measure on its other stated basis (ex-OTA beside reported, and
        // the reverse), from its own reviewed definition and observation. The
        // population, comparison basis and time basis must all match the figure
        // shown, so the two bases are never blended.
        const pair = kpi ? pairedBasisName(kpi.name) : null;
        const pairedKpi = pair ? kpisByName.get(pair.counterpart.trim().toLowerCase()) : undefined;
        const pairedObs =
          pairedKpi && obs
            ? (pairedKpi.observations as KpiRow[]).find(
                (row) =>
                  row.reportingPeriod === obs.reportingPeriod &&
                  (row.timeBasis ?? "YTD") === observedBasis &&
                  (row.comparisonBasis ?? "ACTUAL") === (obs.comparisonBasis ?? "ACTUAL") &&
                  sameScopeAsObs(row),
              )
            : undefined;
        const secondary: ReviewSecondaryFigure[] =
          pairedKpi && pairedObs && pair
            ? [
                {
                  kpiId: pairedKpi.id,
                  name: pairedKpi.name,
                  // The label names the *secondary* basis, not the primary's: a
                  // reported headline's counter-figure is labelled ex-OTA.
                  label: pair.counterpartLabel,
                  value: pairedObs.value,
                  basis: (pairedObs.timeBasis as string | null) ?? null,
                  basisLabel: reviewBasisLabel(pairedObs.timeBasis, monthName),
                  displayFormat: pairedKpi.displayFormat ?? null,
                  unit: pairedKpi.unit ?? null,
                },
              ]
            : [];
        // A value on the measure itself, typed in or published, wins over a calculated one.
        const calculated = mapping ? deriveMeasure(mapping, inputRows, period) : null;
        const derived = obs ? null : calculated;
        const source = obs ? (obs.sourceCategory === MANUAL_SOURCE_CATEGORY ? "manual" : "import") : derived ? "derived" : null;
        const value = obs?.value ?? (derived && mapping ? formatDerivedMeasure(derived.value, mapping) : null);
        // Only a selected measure's own target is shown. A neutral state keeps
        // the plan's declared target text, but never an unmapped KPI's target,
        // so two different measures are not put side by side.
        const target = kpi?.target ?? (selection.status === "missing" ? (a.kpiTarget ?? null) : null);
        // The reviewed report judges October against the pillar's **2026 goal**
        // and shows FY27 budget/stretch beside it. The mapping's own targetBudget
        // is FY27 planning data, so the definition's stated goal is used when it
        // is written in the measure's own quantity; otherwise NO status is
        // claimed. A goal labelled FY27, or one in a different quantity, is never
        // substituted — not even as a fallback.
        // A plain-number measure with its own FY27 budget and stretch is rated in
        // that scale, as a percentage measure is rated in percent.
        const statedKind = metricKind({ name: kpi?.name ?? a.kpiName ?? a.name, displayFormat: mapping?.displayFormat || kpi?.displayFormat || null, unit: kpi?.unit || null });
        const measureKind = ratingKind(statedKind, mapping);
        // Such a measure is banded by its budget and stretch, not by 10%.
        const banded = measureKind !== statedKind;
        // The measure's quantity is stated explicitly (display format first, the
        // name only as a fallback). A bare "number" states none, and then the
        // quantity is unknown: no goal can be shown to be comparable with it.
        const measuredIn = quantityOfKind(measureKind);
        const targetMarkers = parseTargetMarkers(target);
        // The month's planning year picks the figure: the 2026 goal for 2026
        // months, the FY27 budget for 2027 months (goalYearFor).
        const goalYear = goalYearFor(period);
        const rawGoal = primaryGoalMarker(targetMarkers, undefined, goalYear);
        const kindGoal = primaryGoalMarker(targetMarkers, measureKind, goalYear);
        // Target text that states only a figure equal to the mapping's own FY27
        // budget or stretch is FY27 planning data written without a label. It is
        // not a 2026 goal, so it may be displayed but never judged against: the
        // October status needs a figure the business has identified as the goal.
        // In an FY27 month the FY27 figure is the one judged against, so the check
        // applies only to 2026 months.
        const fy27Echo =
          goalYear === "2026" &&
          kindGoal !== null &&
          kindGoal.reference !== "2026" &&
          isPlanningFigure(kindGoal.value, [mapping?.targetBudget, mapping?.targetStretch]);
        const goal = kindGoal !== null && !fy27Echo ? kindGoal : null;
        const numericValue = derived?.value ?? parseMeasureNumber(obs?.value) ?? null;
        const comparable = goal !== null && (numericValue === null || sameQuantity(numericValue, goal.value));
        const goalRef = goal
          ? { value: goal.value, label: goal.reference === null ? "goal" : goalYearLabel(goalYear), quantity: goalQuantityFor(goal.unit, measuredIn) }
          : null;
        const reference = comparable ? goalRef : null;
        // A goal that exists but was refused for its quantity is a different
        // situation from one that was never stated; the review says which, so
        // "add a 2026 goal" and "state a goal in the measure's own units" are
        // not confused. statusGap is given the goal itself, not the accepted
        // reference, for exactly that reason.
        const quality = derived?.quality ?? obs?.quality ?? "VALID";
        const gap =
          mapping === null
            ? null
            : goal !== null
              ? statusGap(numericValue, mapping, quality, goalRef, measuredIn)
              : rawGoal === null || fy27Echo
                ? statusGap(numericValue, mapping, quality, null, measuredIn)
                : measuredIn === "unknown"
                  ? "goal-quantity-unknown"
                  : "goal-not-comparable";
        const calculatedRag = mapping
          ? banded
            ? plainNumberRag(numericValue, mapping, quality, reference, measuredIn)
            : mappingRag(numericValue, mapping, quality, reference, measuredIn)
          : "GREY";
        // Only pillars can have a status set by hand. The stored value may carry
        // the reviewer's own wording after the status word ("Ahead · CAC off
        // track"); the status word picks the colour and the wording is shown as
        // it was approved, so a combined statement keeps both halves.
        const stored = a.kind === "ENABLER" ? null : (a.pillarStatuses?.[0]?.status ?? null);
        const approved = parseApprovedPillarStatus(stored);
        const statusOverride = approved?.status ?? null;
        const rag = statusOverride ? PILLAR_STATUS_RAG[statusOverride] : calculatedRag;
        const origin = mapping
          ? measureOrigin({
              source,
              observation: obs,
              number: numericValue,
              calculatedValue: calculated && mapping ? formatDerivedMeasure(calculated.value, mapping) : null,
              // The approved status word wins the colour, so the origin must
              // carry it too: the "how the value was reached" line may not
              // describe "Ahead" beside an approved "Behind".
              rag,
              approvedLabel: approved?.wording ?? null,
              target,
              mapping,
              reference,
              gap,
              banded,
              rows: inputRows,
              names: inputNames,
              period,
            })
          : undefined;
        // A selected measure always shows. A neutral state still shows the
        // plan's declared measure name (or the ambiguity) so the gap is visible
        // instead of silently disappearing.
        const declaredName = kpi?.name ?? a.kpiName ?? null;
        const showMeasure = kpi !== null || declaredName !== null || selection.status === "ambiguous";
        return {
          id: a.id,
          code: a.code,
          name: a.name,
          kind: a.kind === "ENABLER" ? "ENABLER" : "VALUE_DRIVER",
          goal: a.goal,
          owner: a.owner,
          ownerLine: a.owner,
          measure: showMeasure
            ? {
                kpiId: kpi?.id ?? null,
                name: declaredName ?? "Primary measure ambiguous",
                value,
                target,
                rag,
                source,
                calculatedRag,
                statusGap: gap,
                statusOverride,
                approvedStatus: stored,
                statusWording: approved?.custom ? approved.wording : null,
                primary: selection.status,
                ...(selection.status === "ambiguous" ? { ambiguousKpis: ambiguousMeasureNames(selection) } : {}),
                // No mapping, or a mapping that states no direction: `undefined`
                // lets the measure's name speak; `null` means "declared unknown".
                higherIsBetter: mapping ? mapping.higherIsBetter : undefined,
                // The basis the headline reports on, the month's figure beside a
                // YTD/LTM headline, the declared format every renderer shares, and
                // the same measure on its other reviewed basis.
                basis: observedBasis,
                basisLabel: reviewBasisLabel(observedBasis, monthName),
                monthValue: monthlyObs?.value ?? null,
                monthLabel: monthName,
                // An empty string states nothing, so the definition's own
                // declaration is used rather than a blank mapping field.
                displayFormat: mapping?.displayFormat || kpi?.displayFormat || null,
                unit: kpi?.unit || null,
                ...(secondary.length > 0 ? { secondary } : {}),
                ...(origin ? { origin } : {}),
                ...(derived && mapping ? { inputs: mappingInputKeys(mapping).map((key) => inputNames.get(key) ?? key) } : {}),
              }
            : null,
          match: (i) => i.strategicAreaId === a.id,
        };
      });

  let pillarNumber = 0;
  const areas: ReviewArea[] = seeds.map(({ match, ...seed }) => {
    const sis: ReviewSi[] = initiatives.filter(match).map((i) => {
      const update = i.updates.find((u) => u.reportingPeriod === period) ?? null;
      return {
        id: i.id,
        code: i.code,
        shortCode: shortCode(i.code),
        name: i.name,
        areaCode: seed.code,
        areaName: seed.name,
        lead: i.teamLead,
        sponsor: i.secondaryLead,
        ownerUserId: i.ownerUserId,
        objective: i.valueWhenComplete,
        kpi: [i.quantMetric, i.quantTarget].filter(Boolean).join(": ") || null,
        goingFor: [i.quantMetric, i.quantTarget].filter(Boolean).join(": ") || i.valueWhenComplete,
        status: update?.status ?? i.status,
        metrics: siMetrics(i, valuesThrough),
        latestProgress: update?.update ?? null,
        whatNext: update?.pathForward ?? null,
        updatedThisPeriod: Boolean(update),
        updatedBy: update?.updatedBy ?? null,
        retiredOn: isoDay(retiredWithinReview(i.retiredAt, period)),
        retiredReason: retiredWithinReview(i.retiredAt, period) ? i.retiredReason : null,
        milestones: i.milestones.map((m) => ({
          id: m.id,
          siId: i.id,
          siCode: i.code,
          siName: i.name,
          areaCode: seed.code,
          title: m.title,
          owner: m.owner,
          date: isoDay(m.dueAt),
          done: Boolean(m.completedAt),
        })),
        actions: i.actionItems.map((a) => ({ id: a.id, siCode: i.code, kind: a.kind, title: a.title, owner: a.owner, date: isoDay(a.dueAt), done: a.status === "DONE" })),
        asks: i.eltRequests.map((r) => ({ id: r.id, siCode: i.code, request: r.request, kind: r.kind, status: r.status, raisedOn: isoDay(r.createdAt) ?? "" })),
      };
    });
    const ownerLine = seed.ownerLine ?? ([...new Set(sis.flatMap((s) => splitNames(s.lead)))].join(" / ") || null);
    return { ...seed, ownerLine, number: seed.kind === "VALUE_DRIVER" ? ++pillarNumber : null, sis };
  });

  return {
    id: plan?.id ?? null,
    code: plan?.code ?? null,
    title: plan?.title ?? null,
    sourceFileName: version?.sourceFileName ?? null,
    mission: version?.mission ?? null,
    goal: version?.goal ?? null,
    values: version?.values ?? [],
    synthesised,
    areas,
  };
});

export function allSis(plan: ReviewPlan): ReviewSi[] {
  return plan.areas.flatMap((a) => a.sis);
}

/**
 * The requested period when it exists, otherwise the default month: the one an
 * admin set, else the last active month. The review (`/` and the pages beside
 * it) and SI updates (Inbox) use the same default; Inbox also lists last month.
 * `home` is that default, which the period switchers link to without a period.
 */
export async function resolvePeriod(
  requested?: string | null,
  fallback: "review" | "updates" = "review",
): Promise<{ id: string; periods: string[]; home: string; published: string[] }> {
  const [index, adminDefault] = await Promise.all([getReviewPeriodIndex(), getDefaultMonth()]);
  const published = index.published;
  const listed = fallback === "updates" ? updatePeriods(index.periods) : index.periods;
  // One rule for the review and Inbox: the admin's default month, else the last active month.
  const home = defaultPeriod(index.periods, adminDefault);
  const periods = listed.includes(home) ? listed : reviewPeriods([...listed, home]);
  return { id: requested && periods.includes(requested) ? requested : home, periods, home, published };
}

/** The admin-set default month (Admin → Strategy reference), or null when unset. */
export const getDefaultMonth = cache(async (): Promise<string | null> => {
  const row = await prisma.setting.findUnique({ where: { key: DEFAULT_MONTH_SETTING_KEY } });
  return parseDefaultMonth(row?.value);
});
