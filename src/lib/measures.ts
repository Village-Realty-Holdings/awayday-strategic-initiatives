// Pure rules for an initiative's KPIs and leading measures. No Prisma here, so
// the page, the server actions and the tests all share one definition.

import type { Rag } from "@/lib/review-model";

export const MEASURE_KINDS = ["KPI", "LEADING"] as const;
export const MEASURE_UNITS = ["PERCENT", "DOLLARS", "NUMBER", "DAYS"] as const;
export type MeasureUnit = (typeof MEASURE_UNITS)[number];

/**
 * The row that holds a percent complete the SI's lead enters themselves. Its
 * readings are the percents (0 to 100), one per entry, so each month keeps its
 * own. It has a target of 100 while it sets the percent and none while a metric
 * does. It isn't a metric, so it is never listed or offered as one.
 */
export const OWN_PCT_KIND = "OWN_PCT";
export const OWN_PCT_RULE = "Enter % complete as a whole number from 0 to 100.";

export const MEASURE_KIND_LABEL: Record<string, string> = { KPI: "KPI", LEADING: "Leading" };
export const MEASURE_UNIT_LABEL: Record<MeasureUnit, string> = { PERCENT: "%", DOLLARS: "$", NUMBER: "Number", DAYS: "Days" };

export type ReadingLite = { value: number; asOf: Date; createdAt: Date };
export type MeasureLite = {
  kind: string;
  baseline: number | null;
  target: number | null;
  order: number;
  createdAt: Date;
  readings: ReadingLite[];
};

/**
 * Parse a typed measure value. Accepts "$", "%", commas, an M/K suffix and a
 * sign, since a measure can legitimately be negative (a margin change, an NPS).
 * Null for blank or unreadable input; callers decide whether that is an error.
 */
export function parseMeasureValue(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const m = String(raw).replace(/[$,%\s]/g, "").match(/^([+-]?(?:\d+\.?\d*|\.\d+))([mMkK])?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const suffix = m[2]?.toLowerCase();
  return suffix === "m" ? n * 1_000_000 : suffix === "k" ? n * 1_000 : n;
}

export function formatMeasureValue(v: number | null | undefined, unit: string): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const sign = v < 0 ? "-" : "";
  if (unit === "PERCENT") return `${sign}${abs}%`;
  if (unit === "DOLLARS") return `${sign}$${abs}`;
  if (unit === "DAYS") return `${sign}${abs} ${abs === "1" ? "day" : "days"}`;
  return `${sign}${abs}`;
}

/** Plain text for an edit field, without the unit's symbol or thousands commas. */
export function measureValueInput(v: number | null): string {
  return v == null ? "" : String(v);
}

/** Newest first by as-of date, so a back-dated correction doesn't become the latest. */
export function sortReadings<T extends ReadingLite>(readings: T[]): T[] {
  return [...readings].sort((a, b) => b.asOf.getTime() - a.asOf.getTime() || b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Share of the way from baseline to target: can exceed 1, floored at 0 when the
 * measure has moved the wrong way. Null when it can't be worked out.
 */
export function measureProgress(m: Pick<MeasureLite, "baseline" | "target" | "readings">): number | null {
  const latest = sortReadings(m.readings)[0];
  if (!latest || m.baseline == null || m.target == null || m.target === m.baseline) return null;
  return Math.max(0, (latest.value - m.baseline) / (m.target - m.baseline));
}

/** The row holding the lead's own percent, while that is what sets percent complete. */
export function activeOwnPct<T extends Pick<MeasureLite, "kind" | "target">>(measures: T[]): T | null {
  return measures.find((m) => m.kind === OWN_PCT_KIND && m.target != null) ?? null;
}

/** An SI's metrics, without the row that holds the lead's own percent. */
export function metricRows<T extends Pick<MeasureLite, "kind">>(measures: T[]): T[] {
  return measures.filter((m) => m.kind !== OWN_PCT_KIND);
}

/** Whether a metric is tracked with numbers, so its latest value is asked for each month. */
export function isTracked(m: { baseline: number | null; target: number | null; stretch: number | null }): boolean {
  return m.baseline != null || m.target != null || m.stretch != null;
}

/** Whether a metric can set percent complete: a KPI with a start and a different target. */
export function canSetPct(m: Pick<MeasureLite, "kind" | "baseline" | "target">): boolean {
  return m.kind === "KPI" && m.baseline != null && m.target != null && m.baseline !== m.target;
}

/** A percent the lead typed: a whole number from 0 to 100, with or without "%". Null for anything else. */
export function parseOwnPct(raw: string | number | null | undefined): number | null {
  const m = String(raw ?? "").trim().match(/^(\d{1,3})\s*%?$/);
  const n = m ? Number(m[1]) : NaN;
  return n >= 0 && n <= 100 ? n : null;
}

/** The KPI that stands in for dollars: the first by order. Leading measures never qualify. */
export function primaryKpi<T extends Pick<MeasureLite, "kind" | "order" | "createdAt">>(measures: T[]): T | null {
  const kpis = measures.filter((m) => m.kind === "KPI");
  kpis.sort((a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime());
  return kpis[0] ?? null;
}

/** True when an initiative's percent comes from its dollar figures rather than a KPI. */
export function hasDollarProgress(actual: number | null, target: number | null): boolean {
  return actual != null && target != null && target > 0;
}

/**
 * A value initiative's percent complete: the lead's own percent when they enter
 * it, otherwise value created ÷ value to create when both are set, otherwise the
 * first KPI's progress. Null when none gives one.
 */
export function derivedPct(actual: number | null, target: number | null, measures: MeasureLite[]): number | null {
  const own = activeOwnPct(measures);
  if (own) return measureProgress(own);
  if (hasDollarProgress(actual, target)) return Math.max(0, actual! / target!);
  const kpi = primaryKpi(measures);
  return kpi ? measureProgress(kpi) : null;
}

/** Whether a measure has a value dated within a review month ("2026-10"). */
export function measureUpdatedInPeriod(m: { readings: { asOf: Date }[] }, period: string): boolean {
  return m.readings.some((r) => r.asOf.toISOString().slice(0, 7) === period);
}

/** The as-of date to offer for a month's value: today, or the month's last day once it has passed. */
export function defaultAsOf(period: string, today: string): string {
  const [year, month] = period.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return today < lastDay ? today : lastDay;
}

/** The newest reading, ignoring any dated after `throughPeriod` ("2026-10") when one is given. */
export function latestReading<T extends ReadingLite>(readings: T[], throughPeriod: string | null): T | null {
  const inRange = throughPeriod ? readings.filter((r) => r.asOf.toISOString().slice(0, 7) <= throughPeriod) : readings;
  return sortReadings(inRange)[0] ?? null;
}

/**
 * A value against its target, by the same rule as a pillar's measure: at or past
 * target is green, within 10% of it amber, otherwise red. A target below the
 * baseline means lower is better. Grey without both a value and a target.
 */
export function measureRag(value: number | null | undefined, m: Pick<MeasureLite, "baseline" | "target">): Rag {
  if (value == null || m.target == null) return "GREY";
  const lowerIsBetter = m.baseline != null && m.target < m.baseline;
  if (lowerIsBetter ? value <= m.target : value >= m.target) return "GREEN";
  const distance = m.target === 0 ? Infinity : Math.abs(value - m.target) / Math.abs(m.target);
  return distance <= 0.1 ? "AMBER" : "RED";
}

/**
 * The progress a metric row shows: the same share as measureProgress, counting
 * only readings up to `throughPeriod` when one is given, and 0 before the first
 * reading so a new row reads 0% rather than blank. Null without a baseline and
 * a distinct target, since there is then no way to measure the distance.
 */
export function shownProgress(m: Pick<MeasureLite, "baseline" | "target" | "readings">, throughPeriod: string | null = null): number | null {
  if (m.baseline == null || m.target == null || m.target === m.baseline) return null;
  const latest = latestReading(m.readings, throughPeriod);
  return latest ? measureProgress({ ...m, readings: [latest] }) : 0;
}

/** The metric, if any, that sets a value initiative's percent complete; null when its lead or dollars set it, or it is non-value. */
export function pctSettingMeasure<T extends Pick<MeasureLite, "kind" | "target" | "order" | "createdAt">>(
  measures: T[],
  i: { valueType: string; progressActual: number | null; progressTarget: number | null },
): T | null {
  if (i.valueType !== "VALUE" || activeOwnPct(measures) || hasDollarProgress(i.progressActual, i.progressTarget)) return null;
  return primaryKpi(measures);
}

/**
 * A figure as the row shows it: the slide's wording when there is some,
 * otherwise the formatted number. Null when neither is set.
 */
export function measureFigure(value: number | null, text: string | null | undefined, unit: string): string | null {
  if (text?.trim()) return text.trim();
  return value == null ? null : formatMeasureValue(value, unit);
}

/**
 * The share of the way from baseline to stretch, by the same rule as progress
 * to target. Null without a baseline and a numeric stretch.
 */
export function stretchProgress(m: Pick<MeasureLite, "baseline" | "readings"> & { stretch: number | null }, throughPeriod: string | null = null): number | null {
  return shownProgress({ baseline: m.baseline, target: m.stretch, readings: m.readings }, throughPeriod);
}
