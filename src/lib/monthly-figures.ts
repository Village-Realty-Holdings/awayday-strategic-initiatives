import type { MyMeasure, OwnPct } from "@/components/review/my-updates";
import { formatDateDay } from "@/lib/initiatives";
import {
  activeOwnPct,
  formatMeasureValue,
  isTracked,
  MEASURE_KIND_LABEL,
  measureFigure,
  measureProgress,
  measureUpdatedInPeriod,
  metricRows,
  pctSettingMeasure,
  sortReadings,
  type MeasureLite,
} from "@/lib/measures";

type Measure = MeasureLite & { id: string; name: string; unit: string; stretch: number | null; targetText: string | null };
type Driver = { valueType: string; progressActual: number | null; progressTarget: number | null };

/** The metrics a month's update asks a value for: those tracked with numbers. */
export const askedMonthly = <T extends Measure>(measures: T[]): T[] => metricRows(measures).filter(isTracked);

/**
 * What an SI's monthly update asks for beyond its words: a value for each
 * tracked metric, and percent complete when the lead enters it. The percent box
 * starts from what the month already has, and is otherwise blank so last
 * month's figure isn't saved again by accident.
 */
export function monthlyFigures(measures: Measure[], si: Driver | undefined, period: string | null): { measures: MyMeasure[]; ownPct: OwnPct | null } {
  const own = si?.valueType === "VALUE" ? activeOwnPct(measures) : null;
  const last = own && sortReadings(own.readings)[0];
  const setter = si ? pctSettingMeasure(measures, si) : null;
  const inMonth = (m: Pick<MeasureLite, "readings">) => period !== null && measureUpdatedInPeriod(m, period);
  return {
    ownPct: own && {
      value: last && inMonth({ readings: [last] }) ? last.value : null,
      last: last ? `${last.value}% on ${formatDateDay(last.asOf)}` : null,
    },
    measures: askedMonthly(measures).map((m) => {
      const latest = sortReadings(m.readings)[0];
      return {
        id: m.id,
        name: m.name,
        kindLabel: MEASURE_KIND_LABEL[m.kind] ?? m.kind,
        latestLabel: formatMeasureValue(latest?.value, m.unit),
        latestAsOf: latest ? formatDateDay(latest.asOf) : null,
        targetLabel: measureFigure(m.target, m.targetText, m.unit) ?? "—",
        progress: measureProgress(m),
        setsPct: setter?.id === m.id,
        updated: inMonth(m),
      };
    }),
  };
}
