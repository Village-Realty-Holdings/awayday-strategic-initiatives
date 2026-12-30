import {
  addInitiativeMeasure,
  addInitiativeMeasureReading,
  removeInitiativeMeasure,
  removeInitiativeMeasureReading,
  updateInitiativeMeasure,
} from "@/app/(app)/initiatives/actions";
import { ProgressBar } from "@/components/badges";
import { DatePicker } from "@/components/date-picker";
import { Target } from "@/components/icons";
import { DetailSection, RemoveButton } from "@/components/initiative-section";
import { MeasureFields } from "@/components/measure-fields";
import { PctSourceForm } from "@/components/pct-source-form";
import { ProgressForm } from "@/components/progress-editor";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { SubmitButton } from "@/components/ui/submit-button";
import { todayIso } from "@/lib/review-model";
import { formatDateDay, formatMoney } from "@/lib/initiatives";
import {
  activeOwnPct,
  canSetPct,
  formatMeasureValue,
  isTracked,
  MEASURE_KIND_LABEL,
  hasDollarProgress,
  measureFigure,
  metricRows,
  pctSettingMeasure,
  shownProgress,
  sortReadings,
  stretchProgress,
} from "@/lib/measures";

type Reading = { id: string; value: number; asOf: Date; note: string | null; enteredBy: string | null; createdAt: Date };
type Measure = {
  id: string;
  name: string;
  kind: string;
  unit: string;
  baseline: number | null;
  target: number | null;
  stretch: number | null;
  baselineText: string | null;
  targetText: string | null;
  stretchText: string | null;
  order: number;
  createdAt: Date;
  readings: Reading[];
};

/**
 * Progress, Value, & KPIs: one row per metric with its progress, baseline, now
 * and target, written once. A value SI's percent complete is entered by its lead
 * or calculated from the chosen KPI (or its dollar figures, where it has them).
 */
export function InitiativeMeasures({
  initiativeId,
  measures: rows,
  editable,
  isValue,
  pct,
  pace,
  dollars,
  investmentCost,
}: {
  initiativeId: string;
  measures: Measure[];
  editable: boolean;
  isValue: boolean;
  pct: number;
  /** Whether the percent is on pace for the dates, for value SIs with dates. */
  pace: string | null;
  /** Value created and to create, entered before this layout; they set the percent when both are there. */
  dollars: { actual: number | null; target: number | null };
  investmentCost: string | null;
}) {
  const measures = metricRows(rows);
  const own = isValue ? activeOwnPct(rows) : null;
  const ownReadings = own ? sortReadings(own.readings) : [];
  const hasDollars = hasDollarProgress(dollars.actual, dollars.target);
  const setter = pctSettingMeasure(rows, { valueType: isValue ? "VALUE" : "NON_VALUE", progressActual: dollars.actual, progressTarget: dollars.target });
  const summary = [isValue ? `${Math.round(pct * 100)}% complete` : null, pace, `Investment cost: ${investmentCost ?? "not set"}`].filter(Boolean).join(" · ");

  return (
    <DetailSection
      icon={Target}
      title="Progress, Value, & KPIs"
      count={summary}
      isEmpty={false}
      emptyText=""
      addLabel={editable ? "Add metric" : undefined}
      addForm={
        editable && (
          <form action={addInitiativeMeasure} className="grid gap-2">
            <input type="hidden" name="initiativeId" value={initiativeId} />
            <MeasureFields />
            <div>
              <SubmitButton variant="secondary" size="sm">Add metric</SubmitButton>
            </div>
          </form>
        )
      }
    >
      {isValue && editable && (
        <PctSourceForm
          // Starts afresh when the saved choice changes, so it always shows what is saved.
          key={`${own?.id}:${ownReadings[0]?.id}:${setter?.id}`}
          initiativeId={initiativeId}
          own={own ? (ownReadings[0]?.value ?? 0) : null}
          metrics={measures.filter(canSetPct).map((m) => ({ id: m.id, name: m.name }))}
          setterId={setter?.id ?? null}
          fromDollars={hasDollars}
        />
      )}
      {own && (
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-ink-muted">
          <p>% complete is entered by the lead{ownReadings[0] ? `, last on ${formatDateDay(ownReadings[0].asOf)}` : ""}.</p>
          {ownReadings.length > 0 && <ReadingHistory readings={ownReadings} unit="PERCENT" editable={editable} />}
        </div>
      )}
      {measures.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm" data-metric-table>
            <thead>
              <tr className="border-b border-border text-left text-note text-ink-faint">
                <th scope="col" className="py-1.5 pr-3 font-medium">Metric</th>
                <th scope="col" className="w-32 py-1.5 pr-3 font-medium">Progress</th>
                <th scope="col" className="py-1.5 pr-3 text-right font-medium">Baseline</th>
                <th scope="col" className="py-1.5 pr-3 text-right font-medium">Now</th>
                <th scope="col" className="py-1.5 pr-3 text-right font-medium">Target</th>
                <th scope="col" className="py-1.5 text-right font-medium">Stretch</th>
              </tr>
            </thead>
            {measures.map((m) => (
              <MeasureRow
                key={m.id}
                measure={m}
                editable={editable}
                setsPct={setter?.id === m.id}
              />
            ))}
          </table>
        </div>
      ) : (
        <p className="text-sm text-ink-faint">
          No metrics yet.{editable ? " Add one row per metric on the slide. Progress is tracked once a row has start and target numbers, and reads 0% until its first update." : ""}
        </p>
      )}

      {isValue && hasDollars && (
        <div className="mt-3 border-t border-border pt-3 text-sm">
          <p className="text-ink">
            <span className="tabular font-semibold">{formatMoney(dollars.actual)}</span>
            <span className="text-ink-muted"> created of </span>
            <span className="tabular font-semibold">{formatMoney(dollars.target)}</span>
            <span className="text-ink-muted"> to create.{own ? "" : " These dollars set % complete; clear them to let a KPI set it."}</span>
          </p>
          {editable && (
            <div className="mt-2">
              <Disclosure label="Edit dollars">
                <ProgressForm initiativeId={initiativeId} pct={pct} actual={dollars.actual} target={dollars.target} />
              </Disclosure>
            </div>
          )}
        </div>
      )}
    </DetailSection>
  );
}

function MeasureRow({
  measure: m,
  editable,
  setsPct,
}: {
  measure: Measure;
  editable: boolean;
  setsPct: boolean;
}) {
  const readings = sortReadings(m.readings);
  const latest = readings[0];
  const progress = shownProgress(m);
  const toStretch = stretchProgress(m);
  const controls = editable || readings.length > 0;
  // Without numbers there is no value to update; one that already has values can still take more.
  const takesValues = isTracked(m) || readings.length > 0;

  return (
    <tbody className="border-b border-border last:border-b-0">
      <tr className="align-top">
        <td className="pt-2.5 pr-3 text-ink">
          <span className="font-medium">{m.name}</span>
          {(m.kind !== "KPI" || setsPct) && (
            <span className="mt-0.5 flex flex-wrap gap-1">
              {m.kind !== "KPI" && <Badge variant="secondary">{MEASURE_KIND_LABEL[m.kind] ?? m.kind}</Badge>}
              {setsPct && <Badge variant="outline">Sets % complete</Badge>}
            </span>
          )}
        </td>
        <td className="pt-2.5 pr-3">
          {progress !== null ? (
            <ProgressBar value={progress} />
          ) : (
            <span className="text-note text-ink-faint">{isTracked(m) && editable ? "Add start and target numbers to track" : "—"}</span>
          )}
        </td>
        <td className="tabular pt-2.5 pr-3 text-right text-ink-muted"><Figure value={m.baseline} text={m.baselineText} unit={m.unit} label="Start" /></td>
        <td className="tabular pt-2.5 pr-3 text-right">
          <span className="font-semibold text-ink">{formatMeasureValue(latest?.value, m.unit)}</span>
          {latest && <span className="block text-note text-ink-faint">{formatDateDay(latest.asOf)}</span>}
        </td>
        <td className="tabular pt-2.5 pr-3 text-right text-ink-muted"><Figure value={m.target} text={m.targetText} unit={m.unit} /></td>
        <td className="tabular pt-2.5 text-right text-ink-muted">
          <Figure value={m.stretch} text={m.stretchText} unit={m.unit} />
          {toStretch !== null && latest && <span className="block text-note text-ink-faint">{Math.round(toStretch * 100)}% of stretch</span>}
        </td>
      </tr>
      <tr>
        <td colSpan={6} className="pb-2.5 pt-1">
          {controls && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {editable && takesValues && (
                <Disclosure label="Update">
                  <form action={addInitiativeMeasureReading} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="measureId" value={m.id} />
                    <Input size="sm" name="value" required inputMode="decimal" aria-label={`Latest value of ${m.name}`} placeholder="Latest value" className="tabular w-32" />
                    <div className="w-44"><DatePicker name="asOf" label="As of" defaultValue={todayIso()} align="start" /></div>
                    <Input size="sm" name="note" aria-label="Note" placeholder="Note (optional)" className="min-w-48 flex-1" />
                    <SubmitButton variant="secondary" size="sm">Save update</SubmitButton>
                  </form>
                </Disclosure>
              )}
              {readings.length > 0 && <ReadingHistory readings={readings} unit={m.unit} editable={editable} />}
              {editable && (
                <Disclosure label="Edit">
                  <form action={updateInitiativeMeasure} className="grid gap-2">
                    <input type="hidden" name="id" value={m.id} />
                    <MeasureFields measure={m} setsPct={setsPct} />
                    <div>
                      <SubmitButton variant="secondary" size="sm">Save metric</SubmitButton>
                    </div>
                  </form>
                </Disclosure>
              )}
              {editable && (
                <span className="ml-auto">
                  <RemoveButton
                    action={removeInitiativeMeasure}
                    id={m.id}
                    title="Remove metric?"
                    description={`Remove “${m.name}” and its ${readings.length === 1 ? "1 update" : `${readings.length} updates`}? This can't be undone.`}
                  />
                </span>
              )}
            </div>
          )}
        </td>
      </tr>
    </tbody>
  );
}

/** Past values, newest first, each removable. */
function ReadingHistory({ readings, unit, editable }: { readings: Reading[]; unit: string; editable: boolean }) {
  return (
    <Disclosure label={`History (${readings.length})`}>
      <ul className="divide-y divide-border">
        {readings.map((r) => (
          <li key={r.id} className="flex items-start gap-3 py-1.5 text-xs">
            <span className="tabular w-24 shrink-0 text-ink-faint">{formatDateDay(r.asOf)}</span>
            <span className="tabular w-24 shrink-0 font-medium text-ink">{formatMeasureValue(r.value, unit)}</span>
            <span className="min-w-0 flex-1 text-ink-muted">{[r.note, r.enteredBy].filter(Boolean).join(" · ")}</span>
            {editable && (
              <RemoveButton
                action={removeInitiativeMeasureReading}
                id={r.id}
                title="Remove update?"
                description={`Remove the ${formatDateDay(r.asOf)} update of ${formatMeasureValue(r.value, unit)}? This can't be undone.`}
              />
            )}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * A figure as the slide words it, with the number progress uses beneath when
 * the two differ, so it is clear what the percent is measured from.
 */
function Figure({ value, text, unit, label = "Value" }: { value: number | null; text: string | null; unit: string; label?: string }) {
  const shown = measureFigure(value, text, unit);
  const number = value == null ? null : formatMeasureValue(value, unit);
  return (
    <>
      {shown ?? "—"}
      {text && number && number !== text.trim() && <span className="block text-note text-ink-faint">{label}: {number}</span>}
    </>
  );
}

/** A quiet native disclosure, so the plain server-action forms inside need no client JS. */
function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group open:basis-full">
      <summary className="inline-flex cursor-pointer list-none text-xs font-medium text-navy hover:text-navy-deep group-open:text-ink [&::-webkit-details-marker]:hidden">
        {label}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
