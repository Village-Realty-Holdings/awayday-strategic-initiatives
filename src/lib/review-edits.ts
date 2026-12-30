import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { getActivePlan } from "@/lib/active-plan";
import { PUBLICATION_APPROVED, PUBLICATION_SUPERSEDED } from "@/lib/kpi";
import { getReviewPlan } from "@/lib/review-data";
import { MANUAL_MEASURE_IDENTITY, MANUAL_SOURCE_CATEGORY } from "@/lib/review-kpi";
import { selectPrimaryMeasure } from "@/lib/primary-measure";
import { parseStatus } from "@/lib/initiatives";
import { canEdit } from "@/lib/roles";
import { futureMonthError, initiativeOwnerMatches, isApprovedPillarStatus, isoDay, normalizeSoWhats, parseIsoDay, PERIOD_PATTERN, reviewSoWhatScopeList } from "@/lib/review-model";
import { recordSiUpdate } from "@/lib/si-updates";
import { planMonthlyValues, saveMonthlyValues } from "@/lib/monthly-values";
import { retiredUpdateError } from "@/lib/retirement";
import { appNow } from "@/lib/clock";
import { recordManualInput, type ManualParts } from "@/lib/review-manual-input";
import { CHART_POINTS_PREFIX, chartPointsFor, chartPointsKey, parseChartPoints } from "@/lib/review-chart-points";
import { parseNumber, TREND_CHART_SPECS } from "@/lib/review-report";
import { chartMonths, getReviewedReport } from "@/lib/review-report-data";
import { isActualCell, isCellTone, isTableCell, parseTableCells, tableCellsKey, type CellTone, type StoredCell } from "@/lib/review-table-cells";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Monthly review edits, shared by Edit Mode's server actions and the MCP
// endpoint. Callers authenticate (cookie session or MCP OAuth token) and pass the
// actor; everything after that (permission, the published-month lock, plan
// membership, audit and revalidation) happens here, so the two can't drift.
// ---------------------------------------------------------------------------

export type Actor = { id: string; name: string; role?: string | null };

/** `message`: what the form says instead of "Saved". */
export type EditResult = { ok: true; message?: string } | { ok: false; error: string };

export const LOCKED: { ok: false; error: string } = { ok: false, error: "This month is published. Unpublish it on the review editor to make changes." };
const FORBIDDEN: { ok: false; error: string } = { ok: false, error: "Only admins and editors can change the review." };
const UNKNOWN_MONTH: { ok: false; error: string } = { ok: false, error: "Unknown review month." };

export function revalidateReview() {
  revalidatePath("/", "layout");
}

function validPeriod(id: string | null | undefined): id is string {
  return Boolean(id && PERIOD_PATTERN.test(id));
}

/** See futureMonthError: `started` is whether the month's review is stored. */
const notStarted = (actor: Actor, id: string, started: boolean): { ok: false; error: string } | null => {
  const error = futureMonthError(id, { started, admin: actor.role === "admin" });
  return error ? { ok: false, error } : null;
};

const trimmed = (v: string | null | undefined, max: number) => v?.trim().slice(0, max) || null;

// ---------------------------------------------------------------------------
// Review details
// ---------------------------------------------------------------------------

/** Each field: undefined leaves it as it is, null (or blank) clears it. Days are YYYY-MM-DD. */
export type ReviewDetailsInput = {
  periodId: string;
  preparedBy?: string | null;
  meetingDate?: string | null;
  updatesDueDate?: string | null;
  dataAsOf?: string | null;
};

/** The month's header: prepared by, meeting date, updates due and data as of. */
export async function updateReviewDetails(actor: Actor, input: ReviewDetailsInput): Promise<EditResult> {
  if (!canEdit(actor.role)) return FORBIDDEN;
  const id = input.periodId;
  if (!validPeriod(id)) return UNKNOWN_MONTH;
  const existing = await prisma.reviewPeriod.findUnique({
    where: { id },
    select: { status: true, preparedBy: true, meetingDate: true, updatesDueDate: true, dataAsOf: true },
  });
  if (existing?.status === "PUBLISHED") return LOCKED;
  const early = notStarted(actor, id, existing !== null);
  if (early) return early;
  const day = (v: string | null | undefined, current: Date | null | undefined) => (v === undefined ? (current ?? null) : parseIsoDay(v));
  const fields = {
    preparedBy: input.preparedBy === undefined ? (existing?.preparedBy ?? null) : trimmed(input.preparedBy, 120),
    meetingDate: day(input.meetingDate, existing?.meetingDate),
    updatesDueDate: day(input.updatesDueDate, existing?.updatesDueDate),
    dataAsOf: day(input.dataAsOf, existing?.dataAsOf),
  };
  await prisma.reviewPeriod.upsert({ where: { id }, create: { id, ...fields }, update: fields });
  const days = (p: typeof fields) => ({ preparedBy: p.preparedBy, meetingDate: isoDay(p.meetingDate), updatesDueDate: isoDay(p.updatesDueDate), dataAsOf: isoDay(p.dataAsOf) });
  await audit(actor.id, existing ? "UPDATE" : "CREATE", "ReviewPeriod", id, { before: existing ? days(existing) : undefined, after: days(fields) });
  // The values typed here are this person's manual input (a Resource naming them).
  const typed = days(fields);
  await recordManualInput(actor, id, {
    details: {
      preparedBy: input.preparedBy !== undefined ? typed.preparedBy : undefined,
      dataAsOf: input.dataAsOf !== undefined ? typed.dataAsOf : undefined,
      meetingDate: input.meetingDate !== undefined ? typed.meetingDate : undefined,
    },
  });
  revalidateReview();
  return { ok: true };
}

/** The review brief's heading for a so-what scope (Reading, Summary, Financials, Pillar <code>, Enabler <code>). */
export function briefHeading(scope: string, areas: readonly { code: string; kind: string }[]): string {
  const fixed: Record<string, string> = { READING: "Reading", SUMMARY: "Summary", FINANCIALS: "Financials", NOTES: "Data notes" };
  if (fixed[scope]) return fixed[scope];
  return `${areas.find((a) => a.code === scope)?.kind === "ENABLER" ? "Enabler" : "Pillar"} ${scope}`;
}

// ---------------------------------------------------------------------------
// So-whats
// ---------------------------------------------------------------------------

/**
 * Replace the so-whats of one scope (the summary or one area of the active
 * plan) for the month. `items` are `{ scope, headline, body }`; rows for any
 * other scope are dropped. Saving creates the month as a draft if it isn't stored.
 */
export async function setSoWhats(actor: Actor, input: { periodId: string; scope: string; items: unknown }): Promise<EditResult> {
  if (!canEdit(actor.role)) return FORBIDDEN;
  const { periodId: id, scope } = input;
  if (!validPeriod(id) || !scope) return UNKNOWN_MONTH;
  const existing = await prisma.reviewPeriod.findUnique({
    where: { id },
    select: { status: true, soWhats: { where: { scope }, orderBy: { order: "asc" }, select: { headline: true, tone: true } } },
  });
  if (existing?.status === "PUBLISHED") return LOCKED;
  const early = notStarted(actor, id, existing !== null);
  if (early) return early;
  const plan = await getReviewPlan(id);
  // The summary, the financial bridge and one scope per area of the active plan.
  // A scope outside that list is refused rather than stored where nothing reads it.
  if (!reviewSoWhatScopeList(plan.areas.map((a) => a.code)).includes(scope)) return { ok: false, error: "That is not a section of the active plan." };
  const soWhats = normalizeSoWhats(input.items, [scope]);

  await prisma.$transaction([
    prisma.reviewPeriod.upsert({ where: { id }, create: { id, preparedBy: actor.name }, update: {} }),
    prisma.reviewSoWhat.deleteMany({ where: { periodId: id, scope } }),
    prisma.reviewSoWhat.createMany({ data: soWhats.map((s) => ({ periodId: id, ...s })) }),
  ]);
  // Headlines and tones are both recorded: a tone decides how an item is read.
  await audit(actor.id, "UPDATE", "ReviewSoWhat", `${id}:${scope}`, {
    before: existing?.soWhats.map((s) => ({ headline: s.headline, tone: s.tone })) ?? [],
    after: soWhats.map((s) => ({ headline: s.headline, tone: s.tone })),
  });
  if (soWhats.length) await recordManualInput(actor, id, { sections: [{ heading: briefHeading(scope, plan.areas), items: soWhats }] });
  revalidateReview();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// SI updates
// ---------------------------------------------------------------------------

/**
 * An SI's update for the month (status, latest progress, what next), stored as
 * a new InitiativeUpdate like the ones leads save in Inbox. Admins, editors and
 * the SI's own lead may save one. An unknown status is stored as none.
 *
 * The review shows the month's newest update whole, so a field left out
 * (undefined) keeps what the month's newest update says: "set it to On track"
 * keeps the progress and next steps already written. Null or blank clears it.
 * `pctComplete` is only for an SI whose lead enters its percent themselves.
 */
export async function addSiUpdate(
  actor: Actor,
  input: { periodId: string; initiativeId: string; status?: string | null; update?: string | null; pathForward?: string | null; pctComplete?: number },
): Promise<EditResult> {
  const id = input.periodId;
  if (!validPeriod(id)) return UNKNOWN_MONTH;
  const initiative = await prisma.initiative.findUnique({ where: { id: input.initiativeId }, select: { id: true, ownerUserId: true, teamLead: true, retiredAt: true } });
  if (!initiative) return { ok: false, error: "That SI no longer exists." };
  if (!canEdit(actor.role) && !initiativeOwnerMatches({ ownerUserId: initiative.ownerUserId ?? null, teamLead: initiative.teamLead ?? null }, actor)) {
    return { ok: false, error: "Only admins, editors and the SI's lead can update it." };
  }
  const review = await prisma.reviewPeriod.findUnique({ where: { id }, select: { status: true } });
  if (review?.status === "PUBLISHED") return LOCKED;
  const early = notStarted(actor, id, review !== null);
  if (early) return early;
  // A retired SI takes updates only for months it was live in.
  const retired = retiredUpdateError(initiative.retiredAt, id, appNow());
  if (retired) return { ok: false, error: retired };
  const values = input.pctComplete === undefined ? null : await planMonthlyValues(initiative.id, id, { pct: input.pctComplete }, { pctRequired: false });
  if (values && !values.ok) return values;
  const kept =
    input.status === undefined || input.update === undefined || input.pathForward === undefined
      ? await prisma.initiativeUpdate.findFirst({ where: { initiativeId: initiative.id, reportingPeriod: id }, orderBy: { createdAt: "desc" }, select: { status: true, update: true, pathForward: true } })
      : null;
  const status = parseStatus(input.status === undefined ? kept?.status : input.status);
  const created = await recordSiUpdate({
    initiativeId: initiative.id,
    status,
    update: input.update === undefined ? (kept?.update ?? null) : trimmed(input.update, 10_000),
    pathForward: input.pathForward === undefined ? (kept?.pathForward ?? null) : trimmed(input.pathForward, 10_000),
    reportingPeriod: id,
    updatedBy: actor.name,
  });
  await audit(actor.id, "CREATE", "InitiativeUpdate", created.id, { after: { initiativeId: initiative.id, status, reportingPeriod: id } });
  const saved = values ? await saveMonthlyValues(actor, id, values.readings) : null;
  revalidateReview();
  if (saved && !saved.ok) return { ok: false, error: `The update was saved, but not its % complete: ${saved.error}` };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Pillar measure value and status
// ---------------------------------------------------------------------------

export type PillarMeasureInput = {
  periodId: string;
  areaId: string;
  /** undefined leaves the value alone; null or blank clears the hand-typed value. */
  value?: string | null;
  /** undefined leaves the status alone; "calculated" goes back to the status worked out from value and target. */
  status?: string | null;
};

/**
 * A pillar's measure value for the month, typed in by hand. Stored as an
 * approved KpiObservation on the area's KPI under MANUAL_MEASURE_IDENTITY, with
 * every value kept in KpiObservationRevision. Saving again revises it; a blank
 * value supersedes it. A value loaded from a document is never overwritten.
 *
 * Pillars can also have their status set by hand for the month.
 */
export async function setPillarMeasure(actor: Actor, input: PillarMeasureInput): Promise<EditResult> {
  const saved = await savePillarMeasure(actor, input);
  return saved.ok ? { ok: true } : saved;
}

/** setPillarMeasure, saying also whether the value or the status changed. */
export async function savePillarMeasure(actor: Actor, input: PillarMeasureInput): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }> {
  if (!canEdit(actor.role)) return FORBIDDEN;
  const id = input.periodId;
  if (!validPeriod(id)) return UNKNOWN_MONTH;
  const review = await prisma.reviewPeriod.findUnique({ where: { id }, select: { status: true } });
  if (review?.status === "PUBLISHED") return LOCKED;
  // A value or a status here stores the month (its review row, or an observation): the same rule as every other write.
  const early = notStarted(actor, id, review !== null);
  if (early) return early;
  const plan = await getActivePlan();
  const area = await prisma.strategicArea.findUnique({
    where: { id: input.areaId },
    // Every KPI the pillar owns. The measure value is written to the KPI with
    // the active measure mapping — the same persisted rule the review reads —
    // never to whichever KPI happens to come first in a name-ordered list.
    select: { planVersionId: true, kind: true, code: true, kpis: { select: { id: true, name: true, metricKey: true, measureMapping: { select: { active: true } } } } },
  });
  if (!plan || !area || area.planVersionId !== plan.id) return { ok: false, error: "That pillar is not in the active plan." };
  const statusField = input.status || null;
  if (statusField && area.kind === "ENABLER") return { ok: false, error: "Only pillars can have a status set by hand." };
  // A status is one of the approved status words, optionally followed by the
  // reviewer's own wording ("Ahead · CAC off track"). The status word is what
  // the review colours; the wording is stored and shown as it was written.
  if (statusField && statusField !== "calculated" && !isApprovedPillarStatus(statusField)) return { ok: false, error: "Unknown status." };
  if (statusField && statusField.length > 80) return { ok: false, error: "That status is too long." };

  const manual: ManualParts = {};
  let changed = false;
  if (input.value !== undefined) {
    // A value needs a primary measure to belong to. No mapping, or two, is a
    // neutral configuration gap: refuse the write rather than guess the KPI.
    const selection = selectPrimaryMeasure(area.kpis);
    if (selection.status === "missing") return { ok: false, error: "This pillar has no primary measure. Choose one on Admin > Measure mappings." };
    if (selection.status === "ambiguous") return { ok: false, error: "This pillar has more than one primary measure. Leave exactly one mapping active on Admin > Measure mappings." };
    const value = trimmed(input.value, 60);
    const saved = await saveMeasureValue(actor, selection.kpi.id, id, value);
    if (!saved.ok) return saved;
    changed = saved.changed;
    if (value) manual.figures = [{ heading: `Pillar ${area.code}`, metric: selection.kpi.name, key: selection.kpi.metricKey, value }];
  }
  if (statusField) changed = (await saveMeasureStatus(actor, input.areaId, id, statusField === "calculated" ? null : statusField)) || changed;
  if (statusField && statusField !== "calculated") manual.sections = [{ heading: `Pillar ${area.code}`, status: statusField }];
  // What was typed is this person's manual input (a Resource naming them).
  if (manual.figures || manual.sections) await recordManualInput(actor, id, manual);
  return { ok: true, changed };
}

/** True when it changed. */
async function saveMeasureStatus(actor: Actor, areaId: string, id: string, status: string | null): Promise<boolean> {
  const where = { periodId_strategicAreaId: { periodId: id, strategicAreaId: areaId } };
  const before = await prisma.reviewPillarStatus.findUnique({ where, select: { id: true, status: true } });
  if ((before?.status ?? null) === status) return false;
  if (status) {
    await prisma.reviewPeriod.upsert({ where: { id }, create: { id, preparedBy: actor.name }, update: {} });
    const row = await prisma.reviewPillarStatus.upsert({
      where,
      create: { periodId: id, strategicAreaId: areaId, status, updatedBy: actor.name },
      update: { status, updatedBy: actor.name },
      select: { id: true },
    });
    await audit(actor.id, before ? "UPDATE" : "CREATE", "ReviewPillarStatus", row.id, { before: { status: before?.status ?? null }, after: { status, periodId: id, areaId } });
  } else {
    await prisma.reviewPillarStatus.delete({ where });
    await audit(actor.id, "DELETE", "ReviewPillarStatus", before!.id, { before: { status: before!.status, periodId: id, areaId } });
  }
  revalidateReview();
  return true;
}

async function saveMeasureValue(actor: Actor, kpiId: string, id: string, value: string | null): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }> {
  const { sourceRef, ...identity } = MANUAL_MEASURE_IDENTITY;
  const result = await prisma.$transaction(async (tx): Promise<EditResult & { before?: string | null; observationId?: string }> => {
    const approved = await tx.kpiObservation.findFirst({
      where: { kpiId, reportingPeriod: id, publicationState: PUBLICATION_APPROVED, ...identity },
      select: { id: true, value: true, sourceRef: true, sourceDocumentName: true },
    });
    if (approved && approved.sourceRef !== sourceRef) {
      const from = approved.sourceDocumentName ? ` from ${approved.sourceDocumentName}` : "";
      return { ok: false, error: `This month's value was loaded${from}. Change it at the source.` };
    }
    if (!value) {
      if (approved) await tx.kpiObservation.update({ where: { id: approved.id }, data: { publicationState: PUBLICATION_SUPERSEDED, supersededAt: new Date() } });
      return { ok: true, before: approved?.value ?? null, observationId: approved?.id };
    }
    if (approved?.value === value) return { ok: true };

    // The manual row for this month, approved or cleared earlier.
    const existing = approved ?? (await tx.kpiObservation.findFirst({ where: { kpiId, reportingPeriod: id, sourceRef, ...identity }, select: { id: true, value: true } }));
    const now = new Date();
    const fields = { value, observedAt: now, refreshedAt: now, quality: "VALID", publicationState: PUBLICATION_APPROVED, supersededAt: null };
    const row = existing
      ? await tx.kpiObservation.update({ where: { id: existing.id }, data: { ...fields, revision: { increment: 1 } }, select: { id: true, revision: true } })
      : await tx.kpiObservation.create({
          data: { kpiId, reportingPeriod: id, sourceRef, ...identity, ...fields, sourceCategory: MANUAL_SOURCE_CATEGORY, valueDerivation: "REPORTED", evidence: `Entered on the review by ${actor.name}` },
          select: { id: true, revision: true },
        });
    await tx.kpiObservationRevision.create({
      data: {
        observationId: row.id,
        revision: row.revision,
        value,
        reportingScope: identity.reportingScope,
        comparisonBasis: identity.comparisonBasis,
        timeBasis: identity.timeBasis,
        entityId: identity.entityId,
        sourceDocumentId: sourceRef,
        sourceCategory: MANUAL_SOURCE_CATEGORY,
        valueDerivation: "REPORTED",
        evidence: `Entered on the review by ${actor.name}`,
        observedAt: now,
      },
    });
    return { ok: true, before: existing?.value ?? null, observationId: row.id };
  });
  if (!result.ok) return result;
  if (result.observationId) {
    await audit(actor.id, "UPDATE", "KpiObservation", result.observationId, { before: { value: result.before }, after: { kpiId, reportingPeriod: id, value } });
    revalidateReview();
  }
  return { ok: true, changed: Boolean(result.observationId) };
}

// ---------------------------------------------------------------------------
// Chart points
// ---------------------------------------------------------------------------

/** One changed point. `value` is what was typed (blank takes the typed point off); `was` the typed value the form showed. */
const chartPointInput = z.array(z.object({ series: z.string(), period: z.string(), value: z.string().max(40), was: z.number().nullable() })).max(200);

const CHART_CHANGED: { ok: false; error: string } = { ok: false, error: "Someone else changed this chart. Reload the page and try again." };

/**
 * Points of a trend chart, typed in by hand for this review month (and the
 * months after it). They change the chart only: the loaded figures, and
 * everything else that reads them, stay as they are.
 */
export async function setChartPoints(actor: Actor, input: { periodId: string; chartId: string; points: unknown }): Promise<EditResult> {
  if (!canEdit(actor.role)) return FORBIDDEN;
  const id = input.periodId;
  if (!validPeriod(id)) return UNKNOWN_MONTH;
  const review = await prisma.reviewPeriod.findUnique({ where: { id }, select: { status: true } });
  if (review?.status === "PUBLISHED") return LOCKED;
  const early = notStarted(actor, id, review !== null);
  if (early) return early;
  // A later month's review starts from these points, so a published one would change with them.
  const published = await prisma.reviewPeriod.findFirst({ where: { id: { gt: id }, status: "PUBLISHED" }, select: { id: true } });
  if (published) return { ok: false, error: "A later month is published and its charts use these points. Unpublish it to change them." };

  const spec = TREND_CHART_SPECS.find((s) => s.id === input.chartId);
  const parsed = chartPointInput.safeParse(input.points);
  if (!spec || !parsed.success) return { ok: false, error: "That chart can't be edited." };
  const months = chartMonths(id);
  const changes: { series: string; period: string; value: number | null; was: number | null }[] = [];
  for (const p of parsed.data) {
    const series = spec.series.find((s) => s.key === p.series);
    if (!series || !months.includes(p.period)) return { ok: false, error: "That chart can't be edited." };
    const text = p.value.trim();
    const value = text ? parseNumber(text) : null;
    if (text && (value === null || Math.abs(value) > 1e12)) return { ok: false, error: `${series.label}, ${p.period}: "${text}" is not a number. Type it like $136.4M or 90.7.` };
    changes.push({ series: p.series, period: p.period, value, was: p.was });
  }
  if (changes.length === 0) return { ok: true, message: "Nothing changed." };

  const key = chartPointsKey(id);
  const now = new Date().toISOString();
  let saved: { ok: true; before: unknown; after: unknown; changed: boolean } | { ok: false; error: string };
  try {
    saved = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.setting.findMany({ where: { key: { startsWith: CHART_POINTS_PREFIX } }, select: { key: true, value: true } });
        const shown = chartPointsFor(id, rows)[spec.id] ?? {};
        const earlier = chartPointsFor(id, rows.filter((r) => r.key !== key))[spec.id] ?? {};
        const own = parseChartPoints(rows.find((r) => r.key === key)?.value);
        const chart = (own[spec.id] ??= {});
        const before: Record<string, number | null> = {};
        const after: Record<string, number | null> = {};
        for (const c of changes) {
          const current = shown[c.series]?.[c.period]?.value ?? null;
          if (current !== c.was) return CHART_CHANGED;
          if (current === c.value) continue;
          const points = (chart[c.series] ??= {});
          // Blank with nothing typed in an earlier month needs no record: the loaded figure shows again.
          if (c.value === null && (earlier[c.series]?.[c.period]?.value ?? null) === null) delete points[c.period];
          else points[c.period] = { value: c.value, by: actor.name, at: now };
          before[`${c.series} ${c.period}`] = current;
          after[`${c.series} ${c.period}`] = c.value;
        }
        if (Object.keys(after).length === 0) return { ok: true, before, after, changed: false };
        const value = JSON.stringify(own);
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
        return { ok: true, before, after, changed: true };
      },
      { isolationLevel: "Serializable" },
    );
  } catch (e) {
    if ((e as { code?: string }).code === "P2034") return CHART_CHANGED;
    throw e;
  }
  if (!saved.ok) return saved;
  if (!saved.changed) return { ok: true, message: "Nothing changed." };
  await audit(actor.id, "UPDATE", "Setting", key, { before: { chart: spec.id, points: saved.before }, after: { chart: spec.id, points: saved.after } });
  revalidateReview();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Financials table cells
// ---------------------------------------------------------------------------

/** One changed cell. Blank text takes the typed cell off; `was` is the typed text and tone the form showed. */
const tableCellInput = z
  .array(z.object({ metric: z.string(), cell: z.string(), text: z.string().max(40), tone: z.string().nullable(), was: z.object({ text: z.string(), tone: z.string().nullable() }).nullable() }))
  .max(600);

const TABLE_CHANGED: { ok: false; error: string } = { ok: false, error: "Someone else changed this table. Reload the page and try again." };
const BAD_TABLE: { ok: false; error: string } = { ok: false, error: "That table can't be edited." };

/**
 * Cells of a Financials table, typed in by hand for this review month. They
 * change what the table shows and nothing else: the loaded figures, and the
 * cards, scorecards and statuses that read them, stay as they are.
 */
export async function setTableCells(actor: Actor, input: { periodId: string; sectionId: string; cells: unknown }): Promise<EditResult> {
  if (!canEdit(actor.role)) return FORBIDDEN;
  const id = input.periodId;
  if (!validPeriod(id)) return UNKNOWN_MONTH;
  const review = await prisma.reviewPeriod.findUnique({ where: { id }, select: { status: true } });
  if (review?.status === "PUBLISHED") return LOCKED;
  const early = notStarted(actor, id, review !== null);
  if (early) return early;

  const parsed = tableCellInput.safeParse(input.cells);
  if (!parsed.success) return BAD_TABLE;
  if (parsed.data.length === 0) return { ok: true, message: "Nothing changed." };
  const section = (await getReviewedReport(id)).sections.find((s) => s.id === input.sectionId);
  if (!section) return BAD_TABLE;
  const metrics = new Set([...section.rows.filter((row) => !row.borrowedFrom), ...(section.unlisted ?? [])].map((row) => row.metricKey));

  const key = tableCellsKey(id);
  const now = new Date().toISOString();
  let saved: { ok: true; before: unknown; after: unknown; changed: boolean } | { ok: false; error: string };
  try {
    saved = await prisma.$transaction(
      async (tx) => {
        const row = await tx.setting.findUnique({ where: { key }, select: { value: true } });
        const own = parseTableCells(row?.value);
        const rows = (own[section.id] ??= {});
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        for (const c of parsed.data) {
          if (!metrics.has(c.metric) || !isTableCell(c.cell)) return BAD_TABLE;
          const text = c.text.trim();
          const tone: CellTone | null = !isActualCell(c.cell) && isCellTone(c.tone) ? c.tone : null;
          const cells = (rows[c.metric] ??= {});
          const current: StoredCell | undefined = cells[c.cell];
          if ((current?.text ?? null) !== (c.was?.text ?? null) || (current?.tone ?? null) !== (c.was?.tone ?? null)) return TABLE_CHANGED;
          if (text ? current?.text === text && current.tone === tone : !current) continue;
          if (text) cells[c.cell] = { text, tone, by: actor.name, at: now };
          else delete cells[c.cell];
          if (Object.keys(cells).length === 0) delete rows[c.metric];
          before[`${c.metric} ${c.cell}`] = current ? { text: current.text, tone: current.tone } : null;
          after[`${c.metric} ${c.cell}`] = text ? { text, tone } : null;
        }
        if (Object.keys(after).length === 0) return { ok: true, before, after, changed: false };
        const value = JSON.stringify(own);
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
        return { ok: true, before, after, changed: true };
      },
      { isolationLevel: "Serializable" },
    );
  } catch (e) {
    if ((e as { code?: string }).code === "P2034") return TABLE_CHANGED;
    throw e;
  }
  if (!saved.ok) return saved;
  if (!saved.changed) return { ok: true, message: "Nothing changed." };
  await audit(actor.id, "UPDATE", "Setting", key, { before: { table: section.id, cells: saved.before }, after: { table: section.id, cells: saved.after } });
  revalidateReview();
  return { ok: true };
}
