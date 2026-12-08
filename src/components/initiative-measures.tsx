import {
  addInitiativeMeasure,
  addInitiativeMeasureReading,
  removeInitiativeMeasure,
  removeInitiativeMeasureReading,
  setPrimaryInitiativeMeasure,
  updateInitiativeMeasure,
} from "@/app/(app)/initiatives/actions";
import { ProgressBar } from "@/components/badges";
import { DatePicker } from "@/components/date-picker";
import { Target } from "@/components/icons";
import { DetailSection, RemoveButton } from "@/components/initiative-section";
import { ProgressForm } from "@/components/progress-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SubmitButton } from "@/components/ui/submit-button";
import { todayIso } from "@/lib/review-model";
import { formatDateDay, formatMoney } from "@/lib/initiatives";
import {
  formatMeasureValue,
  MEASURE_KIND_LABEL,
  MEASURE_KINDS,
  MEASURE_UNIT_LABEL,
  MEASURE_UNITS,
  hasDollarProgress,
  measureFigure,
  measureValueInput,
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

/** The charter's wording from the slide, kept beside the rows until they say the same. */
export type SlideValue = {
  metric: string | null;
  baseline: string | null;
  target: string | null;
  ebitda: string | null;
};

/**
 * Progress, Value, & KPIs: one row per metric with its progress, baseline, now
 * and target, written once. The chosen KPI sets a value SI's percent complete,
 * unless dollar figures entered before this layout already set it.
 */
export function InitiativeMeasures({
  initiativeId,
  measures,
  editable,
  isValue,
  pct,
  pace,
  dollars,
  investmentCost,
  slide,
  suggestedName,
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
  slide: SlideValue;
  /** Pre-fills the first measure's name from the charter's Metric. */
  suggestedName: string | null;
}) {
  const dollarsSetPct = hasDollarProgress(dollars.actual, dollars.target);
  const setter = pctSettingMeasure(measures, { valueType: isValue ? "VALUE" : "NON_VALUE", progressActual: dollars.actual, progressTarget: dollars.target });
  const kpiCanSetPct = isValue && !dollarsSetPct;
  const hasSlide = Object.values(slide).some(Boolean);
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
            <MeasureFields defaultName={measures.length === 0 ? suggestedName : null} />
            <p className="text-note text-ink-faint">
              Write each figure as the slide does (&ldquo;70–120 days&rdquo;); progress needs the numbers beside it, so add a baseline and target number to track it. If lower is better, set the target below the baseline. Enter 15 for 15%.
            </p>
            <div>
              <SubmitButton variant="secondary" size="sm">Add metric</SubmitButton>
            </div>
          </form>
        )
      }
    >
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
                canSetPct={kpiCanSetPct && m.kind === "KPI"}
              />
            ))}
          </table>
        </div>
      ) : (
        <p className="text-sm text-ink-faint">
          No metrics yet.{editable ? " Add one row per metric on the slide. Progress is tracked once a row has baseline and target numbers, and reads 0% until its first update." : ""}
        </p>
      )}

      {isValue && dollarsSetPct && (
        <div className="mt-3 border-t border-border pt-3 text-sm">
          <p className="text-ink">
            <span className="tabular font-semibold">{formatMoney(dollars.actual)}</span>
            <span className="text-ink-muted"> created of </span>
            <span className="tabular font-semibold">{formatMoney(dollars.target)}</span>
            <span className="text-ink-muted"> to create. These dollars set % complete; clear them to let a KPI set it.</span>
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

      {hasSlide &&
        (measures.length === 0 ? (
          <div className="mt-3 border-t border-border pt-3">
            <p className="mb-2 text-note text-ink-faint">From the slide</p>
            <SlideWording slide={slide} />
          </div>
        ) : (
          <details className="group mt-3 border-t border-border pt-3">
            <summary className="inline-flex cursor-pointer list-none text-xs font-medium text-navy hover:text-navy-deep group-open:text-ink [&::-webkit-details-marker]:hidden">
              Slide wording
            </summary>
            <div className="mt-2"><SlideWording slide={slide} /></div>
          </details>
        ))}
    </DetailSection>
  );
}

function SlideWording({ slide }: { slide: SlideValue }) {
  const rows: [string, string | null][] = [
    ["Metric", slide.metric],
    ["Baseline", slide.baseline],
    ["FY27 target + stretch", slide.target],
    ["EBITDA value ($)", slide.ebitda],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.filter(([, v]) => v).map(([label, v]) => (
        <div key={label}>
          <dt className="text-note text-ink-faint">{label}</dt>
          <dd className="whitespace-pre-line text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function MeasureRow({
  measure: m,
  editable,
  setsPct,
  canSetPct,
}: {
  measure: Measure;
  editable: boolean;
  setsPct: boolean;
  canSetPct: boolean;
}) {
  const readings = sortReadings(m.readings);
  const latest = readings[0];
  const progress = shownProgress(m);
  const toStretch = stretchProgress(m);
  const controls = editable || readings.length > 0;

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
            <span className="text-note text-ink-faint">{editable ? "Add baseline and target numbers to track" : "—"}</span>
          )}
        </td>
        <td className="tabular pt-2.5 pr-3 text-right text-ink-muted"><Figure value={m.baseline} text={m.baselineText} unit={m.unit} /></td>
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
              {editable && (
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
              {readings.length > 0 && (
                <Disclosure label={`History (${readings.length})`}>
                  <ul className="divide-y divide-border">
                    {readings.map((r) => (
                      <li key={r.id} className="flex items-start gap-3 py-1.5 text-xs">
                        <span className="tabular w-24 shrink-0 text-ink-faint">{formatDateDay(r.asOf)}</span>
                        <span className="tabular w-24 shrink-0 font-medium text-ink">{formatMeasureValue(r.value, m.unit)}</span>
                        <span className="min-w-0 flex-1 text-ink-muted">
                          {[r.note, r.enteredBy].filter(Boolean).join(" · ")}
                        </span>
                        {editable && (
                          <RemoveButton
                            action={removeInitiativeMeasureReading}
                            id={r.id}
                            title="Remove update?"
                            description={`Remove the ${formatDateDay(r.asOf)} update of ${formatMeasureValue(r.value, m.unit)}? This can't be undone.`}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              )}
              {editable && (
                <Disclosure label="Edit">
                  <form action={updateInitiativeMeasure} className="grid gap-2">
                    <input type="hidden" name="id" value={m.id} />
                    <MeasureFields measure={m} />
                    <div>
                      <SubmitButton variant="secondary" size="sm">Save metric</SubmitButton>
                    </div>
                  </form>
                </Disclosure>
              )}
              {editable && canSetPct && !setsPct && (
                <form action={setPrimaryInitiativeMeasure}>
                  <input type="hidden" name="id" value={m.id} />
                  <Button type="submit" variant="faint" size="bare" className="text-xs font-medium text-navy hover:text-navy-deep">
                    Use for % complete
                  </Button>
                </form>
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

/**
 * A figure as the slide words it, with the number progress uses beneath when
 * the two differ, so it is clear what the percent is measured from.
 */
function Figure({ value, text, unit }: { value: number | null; text: string | null; unit: string }) {
  const shown = measureFigure(value, text, unit);
  const number = value == null ? null : formatMeasureValue(value, unit);
  return (
    <>
      {shown ?? "—"}
      {text && number && number !== text.trim() && <span className="block text-note text-ink-faint">{number} for progress</span>}
    </>
  );
}

function MeasureFields({ measure, defaultName }: { measure?: Measure; defaultName?: string | null }) {
  const figure = (label: string, field: "baseline" | "target" | "stretch", text: string | null | undefined, value: number | null | undefined, example: string) => (
    <fieldset className="grid min-w-44 flex-1 gap-1">
      <legend className="mb-1 text-note text-ink-faint">{label}</legend>
      <Input size="sm" name={`${field}Text`} maxLength={200} defaultValue={text ?? ""} aria-label={`${label} as the slide words it`} placeholder={`As the slide says, e.g. ${example}`} />
      <Input size="sm" name={field} inputMode="decimal" defaultValue={measureValueInput(value ?? null)} aria-label={`${label} number for progress`} placeholder="Number for progress" className="tabular" />
    </fieldset>
  );
  return (
    <div className="grid gap-2">
    <div className="flex flex-wrap items-end gap-2">
      <Input size="sm" name="name" required defaultValue={measure?.name ?? defaultName ?? ""} aria-label="Measure name" placeholder="Measure name" className="min-w-48 flex-1" />
      <NativeSelect size="sm" name="kind" defaultValue={measure?.kind ?? "KPI"} aria-label="Type" className="w-28 px-2">
        {MEASURE_KINDS.map((k) => <option key={k} value={k}>{MEASURE_KIND_LABEL[k]}</option>)}
      </NativeSelect>
      <NativeSelect size="sm" name="unit" defaultValue={measure?.unit ?? "NUMBER"} aria-label="Unit" className="w-28 px-2">
        {MEASURE_UNITS.map((u) => <option key={u} value={u}>{MEASURE_UNIT_LABEL[u]}</option>)}
      </NativeSelect>
    </div>
    <div className="flex flex-wrap gap-3">
      {figure("Baseline", "baseline", measure?.baselineText, measure?.baseline, "70–120 days")}
      {figure("Target", "target", measure?.targetText, measure?.target, "30 days")}
      {figure("Stretch", "stretch", measure?.stretchText, measure?.stretch, "$13M")}
    </div>
    </div>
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
