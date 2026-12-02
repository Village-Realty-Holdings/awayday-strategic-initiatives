import { z } from "zod";
import { PERIOD_PATTERN } from "@/lib/review-model";

// Chart points typed in on the review (Edit Mode). They are presentation data
// for a trend chart, like the reviewed comparison lines: never a KpiObservation,
// so no table, scorecard, headline or status reads them, and the loaded figure
// underneath stays as it was published. Each review month stores its own set
// under one Setting key; a later month starts from the earlier months' points,
// so editing October's review never changes what September's shows.

export const CHART_POINTS_PREFIX = "review.chartPoints.";
export const chartPointsKey = (period: string) => `${CHART_POINTS_PREFIX}${period}`;

/** `value` null: the point an earlier review month typed is taken off again from this month on. */
const pointSchema = z.object({ value: z.number().nullable(), by: z.string(), at: z.string() });
export type StoredChartPoint = z.infer<typeof pointSchema>;
/** chart id → series key → month → point. */
export type ChartPoints = Record<string, Record<string, Record<string, StoredChartPoint>>>;

const storedSchema = z.record(z.string(), z.record(z.string(), z.record(z.string(), pointSchema)));

/** A stored set, or an empty one when there is none or it can't be read. */
export function parseChartPoints(text: string | null | undefined): ChartPoints {
  if (!text) return {};
  try {
    const parsed = storedSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** The sets in review-month order, each one's points replacing the earlier ones'. */
export function mergeChartPoints(sets: readonly ChartPoints[]): ChartPoints {
  const out: ChartPoints = {};
  for (const set of sets)
    for (const [chart, series] of Object.entries(set))
      for (const [key, points] of Object.entries(series)) {
        out[chart] ??= {};
        out[chart][key] = { ...out[chart][key], ...points };
      }
  return out;
}

/** The points in force for a review month, from every stored set. Later months' sets are ignored. */
export function chartPointsFor(period: string, rows: readonly { key: string; value: string }[]): ChartPoints {
  const own = rows
    .map((row) => ({ period: row.key.slice(CHART_POINTS_PREFIX.length), value: row.value }))
    .filter((row) => PERIOD_PATTERN.test(row.period) && row.period <= period)
    .sort((a, b) => a.period.localeCompare(b.period));
  return mergeChartPoints(own.map((row) => parseChartPoints(row.value)));
}
