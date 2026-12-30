"use client";

import { useState } from "react";
import { setPctSource } from "@/app/(app)/initiatives/actions";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SubmitButton } from "@/components/ui/submit-button";

/**
 * How an SI's percent complete is set: calculated (from a chosen metric, or its
 * dollars when it has them) or entered by the lead.
 */
export function PctSourceForm({
  initiativeId,
  own,
  metrics,
  setterId,
  fromDollars,
}: {
  initiativeId: string;
  /** The lead's own percent, while that is what sets it. */
  own: number | null;
  /** The metrics whose numbers can set it. */
  metrics: { id: string; name: string }[];
  setterId: string | null;
  fromDollars: boolean;
}) {
  const [source, setSource] = useState<"metric" | "own">(own !== null ? "own" : "metric");
  const canCalculate = fromDollars || metrics.length > 0;
  const radio = "size-4 accent-navy";

  return (
    <form action={setPctSource} className="mb-4 rounded-lg border border-border/70 bg-surface-2/30 px-3 py-3">
      <input type="hidden" name="initiativeId" value={initiativeId} />
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-sm font-medium text-ink">How do you want to set % complete?</legend>
        <div className="flex min-h-9 flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2 text-ink">
            <input type="radio" name="source" value="metric" className={radio} checked={source === "metric"} disabled={!canCalculate && source === "own"} onChange={() => setSource("metric")} />
            {fromDollars ? "Calculate it from value created" : "Calculate it from a metric"}
          </label>
          {!canCalculate && <span className="text-note text-ink-faint">Add start and target numbers to a KPI first</span>}
          {source === "metric" && !fromDollars && metrics.length > 0 && (
            <NativeSelect size="sm" name="measureId" required defaultValue={metrics.some((m) => m.id === setterId) ? setterId! : ""} aria-label="Metric that sets % complete" className="max-w-full sm:w-72">
              <option value="" disabled>Choose a metric</option>
              {metrics.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </NativeSelect>
          )}
        </div>
        <div className="flex min-h-9 flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2 text-ink">
            <input type="radio" name="source" value="own" className={radio} checked={source === "own"} onChange={() => setSource("own")} />
            Enter it myself
          </label>
          {source === "own" && (
            <span className="flex items-center gap-1.5 text-ink-muted">
              <Input size="sm" name="pct" type="number" min={0} max={100} step={1} required defaultValue={own ?? ""} aria-label="% complete" className="tabular w-20" />%
            </span>
          )}
        </div>
      </fieldset>
      {(source === "own" || canCalculate) && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
          {source === "own" && <p className="text-note text-ink-faint">You&rsquo;ll be asked to update it in each monthly update.</p>}
        </div>
      )}
    </form>
  );
}
