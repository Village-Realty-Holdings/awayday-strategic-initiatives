"use client";

import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { isTracked, MEASURE_KIND_LABEL, MEASURE_KINDS, MEASURE_UNIT_LABEL, MEASURE_UNITS, measureValueInput } from "@/lib/measures";

export type MeasureFieldValues = {
  name: string;
  kind: string;
  unit: string;
  baseline: number | null;
  target: number | null;
  stretch: number | null;
  baselineText: string | null;
  targetText: string | null;
  stretchText: string | null;
};

const section = "grid gap-2 rounded-lg border border-border/70 px-3 py-3";
const field = "grid min-w-36 flex-1 gap-1 text-note font-normal text-ink-muted";

/** A metric's form fields: its wording, then the optional numbers its progress is worked out from. */
export function MeasureFields({ measure, setsPct = false }: { measure?: MeasureFieldValues; setsPct?: boolean }) {
  // Off leaves the numbers out of the form, which clears them on save.
  const [tracked, setTracked] = useState(measure ? isTracked(measure) : true);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Label className={`${field} min-w-48`}>
          Metric name
          <Input size="sm" name="name" required maxLength={200} defaultValue={measure?.name ?? ""} />
        </Label>
        <Label className="grid gap-1 text-note font-normal text-ink-muted">
          Type
          <NativeSelect size="sm" name="kind" defaultValue={measure?.kind ?? "KPI"} className="w-28 px-2">
            {MEASURE_KINDS.map((k) => <option key={k} value={k}>{MEASURE_KIND_LABEL[k]}</option>)}
          </NativeSelect>
        </Label>
      </div>

      <fieldset className={section}>
        <legend className="sr-only">Describe your baseline and target</legend>
        <p aria-hidden className="text-sm font-medium text-ink">1. Describe your baseline and target</p>
        <p className="text-note text-ink-faint">Write these in words. This is the text people see on the charter.</p>
        <div className="flex flex-wrap gap-3">
          <Label className={field}>
            Baseline
            <Input size="sm" name="baselineText" maxLength={200} defaultValue={measure?.baselineText ?? ""} placeholder="e.g. 70–120 days" />
          </Label>
          <Label className={field}>
            Target
            <Input size="sm" name="targetText" maxLength={200} defaultValue={measure?.targetText ?? ""} placeholder="e.g. 30 days" />
          </Label>
          <Label className={field}>
            Stretch (optional)
            <Input size="sm" name="stretchText" maxLength={200} defaultValue={measure?.stretchText ?? ""} />
          </Label>
        </div>
      </fieldset>

      <fieldset className={section}>
        <legend className="sr-only">Track it with numbers (optional)</legend>
        <p aria-hidden className="text-sm font-medium text-ink">2. Track it with numbers (optional)</p>
        <p className="text-note text-ink-faint">
          Turn this on if the metric has a number you can update each month. Skip it if the work is either done or not done.
        </p>
        <Label className="flex items-center gap-2 text-sm font-normal text-ink">
          <Checkbox checked={tracked} onCheckedChange={(c) => setTracked(c === true)} />
          Track this metric with numbers
        </Label>
        {tracked ? (
          <>
            <Label className="grid w-28 gap-1 text-note font-normal text-ink-muted">
              Unit
              <NativeSelect size="sm" name="unit" defaultValue={measure?.unit ?? "NUMBER"} className="px-2">
                {MEASURE_UNITS.map((u) => <option key={u} value={u}>{MEASURE_UNIT_LABEL[u]}</option>)}
              </NativeSelect>
            </Label>
            <div className="flex flex-wrap gap-3">
              <Label className={field}>
                Start
                <Input size="sm" name="baseline" inputMode="decimal" defaultValue={measureValueInput(measure?.baseline ?? null)} className="tabular" />
              </Label>
              <Label className={field}>
                Target
                <Input size="sm" name="target" inputMode="decimal" defaultValue={measureValueInput(measure?.target ?? null)} className="tabular" />
              </Label>
              <Label className={field}>
                Stretch (optional)
                <Input size="sm" name="stretch" inputMode="decimal" defaultValue={measureValueInput(measure?.stretch ?? null)} className="tabular" />
              </Label>
            </div>
            <p className="text-note text-ink-faint">
              Numbers only: enter 15 for 15%. Progress needs both a start and a target. If lower is better, make the target lower than the start.
            </p>
          </>
        ) : (
          measure && isTracked(measure) && (
            <p role="status" className="text-note text-warn">
              Saving clears this metric&rsquo;s start, target and stretch numbers. Its past values are kept.
              {setsPct && " It sets % complete now, so also choose another metric or “Enter it myself” above."}
            </p>
          )
        )}
      </fieldset>
    </div>
  );
}
