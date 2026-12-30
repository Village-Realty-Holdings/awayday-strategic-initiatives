import { addMeasureReading } from "@/lib/initiative-edits";
import { activeOwnPct, defaultAsOf, isTracked, measureUpdatedInPeriod, OWN_PCT_KIND, OWN_PCT_RULE, parseMeasureValue, parseOwnPct, sortReadings } from "@/lib/measures";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";
import { todayIso } from "@/lib/review-model";

// The figures that go with an SI's monthly update: the latest value of each
// tracked metric and, when the lead enters it, the SI's percent complete. They
// are checked before the update is written, so a bad figure saves nothing.

export type MonthlyValues = { pct?: string | number | null; metrics?: Record<string, string> };
type Planned = { measureId: string; value: number };

/** Checks the figures against the SI's metrics. `pctRequired`: refuse without a percent when the lead enters it. */
export async function planMonthlyValues(
  initiativeId: string,
  period: string,
  input: MonthlyValues,
  { pctRequired }: { pctRequired: boolean },
): Promise<{ ok: true; readings: Planned[] } | { ok: false; error: string }> {
  const measures = await prisma.initiativeMeasure.findMany({ where: { initiativeId }, include: { readings: true } });
  const readings: Planned[] = [];

  const own = activeOwnPct(measures);
  const hasPct = input.pct != null && String(input.pct).trim() !== "";
  if (hasPct && !own) return { ok: false, error: "This SI's % complete is calculated. Choose “Enter it myself” on its charter to set it here." };
  if (own && !hasPct && pctRequired) return { ok: false, error: OWN_PCT_RULE };
  if (own && hasPct) {
    const pct = parseOwnPct(input.pct);
    if (pct === null) return { ok: false, error: OWN_PCT_RULE };
    // Saving the month's update again with the same percent adds nothing to its history.
    const latest = sortReadings(own.readings)[0];
    if (!(latest && latest.value === pct && measureUpdatedInPeriod({ readings: [latest] }, period))) readings.push({ measureId: own.id, value: pct });
  }

  for (const [measureId, raw] of Object.entries(input.metrics ?? {})) {
    if (!raw.trim()) continue;
    const measure = measures.find((m) => m.id === measureId && m.kind !== OWN_PCT_KIND && isTracked(m));
    if (!measure) return { ok: false, error: "One of these metrics has changed. Reload the page and try again." };
    const value = parseMeasureValue(raw);
    if (value === null) return { ok: false, error: `Enter ${measure.name} as a number, e.g. 18, 12.5% or $1.5M.` };
    readings.push({ measureId, value });
  }
  return { ok: true, readings };
}

/** Saves checked figures as of the month: today, or the month's last day once it has passed. */
export async function saveMonthlyValues(actor: Actor, period: string, readings: Planned[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const asOf = defaultAsOf(period, todayIso());
  for (const r of readings) {
    const result = await addMeasureReading(actor, r.measureId, { value: r.value, asOf });
    if (!result.ok) return { ok: false, error: result.error };
  }
  return { ok: true };
}
