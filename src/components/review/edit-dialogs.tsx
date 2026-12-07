"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Loader2 } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { editChartPoints, editMeasureValue, editPlanHeader, editReviewDetails, editSiUpdate, editSoWhats, editStrategicArea, editTableCells, type EditResult } from "@/app/(app)/review-edit-actions";
import type { InitiativeStatus } from "@/generated/prisma/client";
import { fmtLong, PILLAR_STATUSES, type MeasureOrigin, type PillarStatus, type ReviewMeasure, type ReviewSi, type SoWhat } from "@/lib/review-model";
import type { TrendChart } from "@/lib/review-report";
import type { ReportSection } from "@/lib/review-report-data";
import { isActualCell, TABLE_CELLS, type TableCell } from "@/lib/review-table-cells";
import { useCloseEditor, useEditMode } from "./edit-mode";
import { type EditorSoWhat, SoWhatEditor } from "./so-what-editor";
import { SiStatusPicker } from "./status";
import { siLabel } from "@/lib/si-label";

/**
 * The dialog body every editor shares: header, a form that calls `action` and
 * closes on success or shows the error in place, and Cancel / Save.
 */
function EditForm({
  title,
  description,
  action,
  hidden,
  children,
}: {
  title: string;
  description?: ReactNode;
  action: (fd: FormData) => Promise<EditResult>;
  hidden: Record<string, string>;
  children: ReactNode;
}) {
  const close = useCloseEditor();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(async () => {
      try {
        const result = await action(fd);
        if (!result.ok) return setError(result.error);
        toast.success(result.message ?? "Saved");
        close();
      } catch {
        setError("Couldn't save. Check your connection and try again.");
      }
    });
  }

  return (
    <form onSubmit={onSubmit} className="flex max-h-[min(820px,92vh)] min-h-0 flex-col">
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <DialogHeader className="border-b border-border px-6 pb-4 pt-5">
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <fieldset disabled={pending} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5">
        {children}
      </fieldset>
      <DialogFooter className="items-center border-t border-border bg-surface-2/50 px-6 py-3">
        {error && (
          <p role="alert" className="mr-auto text-xs text-risk">
            {error}
          </p>
        )}
        <DialogClose asChild>
          <Button type="button" variant="ghost" size="sm">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending || undefined}>
          {pending && <Loader2 size={14} className="animate-spin" aria-hidden />} Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <Label className="flex flex-col gap-1.5">
      {label}
      {children}
      {hint && <span className="text-note font-normal text-ink-faint">{hint}</span>}
    </Label>
  );
}

export function PlanHeaderEditor({ planId, mission, goal, values }: { planId: string; mission: string | null; goal: string | null; values: string[] }) {
  return (
    <EditForm title="Edit strategy house" description="The roof and foundations of the house, shared by every month of this plan." action={editPlanHeader} hidden={{ planVersionId: planId }}>
      <Field label="Mission">
        <Input name="mission" defaultValue={mission ?? ""} maxLength={300} />
      </Field>
      <Field label="Goal">
        <Input name="goal" defaultValue={goal ?? ""} maxLength={300} />
      </Field>
      <Field label="Values" hint="One per line, up to 12.">
        <Textarea name="values" rows={4} defaultValue={values.join("\n")} />
      </Field>
    </EditForm>
  );
}

export function ReviewDetailsEditor({
  periodId,
  periodLabel,
  preparedBy,
  meetingDate,
  updatesDueDate,
  dataAsOf,
  observedAsOf,
}: {
  periodId: string;
  periodLabel: string;
  preparedBy: string | null;
  meetingDate: string | null;
  updatesDueDate: string | null;
  /** The stored data-as-of override, if any. */
  dataAsOf: string | null;
  observedAsOf: string | null;
}) {
  return (
    <EditForm title="Edit review details" description={`The header details for ${periodLabel}.`} action={editReviewDetails} hidden={{ periodId }}>
      <Field label="Prepared by">
        <Input name="preparedBy" defaultValue={preparedBy ?? ""} maxLength={120} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="ELT meeting">
          <Input name="meetingDate" type="date" defaultValue={meetingDate ?? ""} />
        </Field>
        <Field label="SI updates due">
          <Input name="updatesDueDate" type="date" defaultValue={updatesDueDate ?? ""} />
        </Field>
      </div>
      <Field label="Data as of" hint={observedAsOf ? `Blank uses the KPI data: ${fmtLong(observedAsOf)}.` : "No KPI data loaded for this month."}>
        <Input name="dataAsOf" type="date" defaultValue={dataAsOf ?? ""} />
      </Field>
    </EditForm>
  );
}

export function SoWhatsEditor({ periodId, scope, scopeLabel, items }: { periodId: string; scope: string; scopeLabel: string; items: SoWhat[] }) {
  const [list, setList] = useState<EditorSoWhat[]>(() => items.map((s) => ({ key: s.id, headline: s.headline, body: s.body ?? "", tone: s.tone ?? "" })));
  const payload = JSON.stringify(list.map((s) => ({ scope, headline: s.headline, body: s.body, tone: s.tone || null })));
  return (
    <EditForm title={`Edit ${scopeLabel} so-whats`} description="What the ELT should take from this section. Blank rows are dropped." action={editSoWhats} hidden={{ periodId, scope, soWhats: payload }}>
      <SoWhatEditor scopeLabel={scopeLabel} items={list} onChange={setList} locked={false} />
    </EditForm>
  );
}

/** A pillar as the plan draft holds it, with the draft's length limits. */
export type AreaDraft = { planCode: string; shown: { name: string | null; goal: string | null; owner: string | null }; max: { name: number; goal: number; owner: number } };

export function AreaEditor({
  areaId,
  eyebrow,
  name,
  goal,
  owner,
  measure,
  periodId,
  periodLabel,
  isPillar = false,
  draft,
}: {
  areaId: string;
  eyebrow: string;
  name: string;
  goal: string | null;
  owner: string | null;
  /** The month's measure, shown and edited with the pillar when it has a KPI definition. */
  measure?: ReviewMeasure | null;
  periodId?: string;
  periodLabel?: string;
  isPillar?: boolean;
  /** The plan draft's values, when the name, owner and objective save there: shown instead of the live ones. */
  draft?: AreaDraft;
}) {
  const { locked } = useEditMode();
  const showMeasure = Boolean(measure?.kpiId && periodId && periodLabel);
  const shown = draft?.shown ?? { name, goal, owner };
  const max = draft?.max ?? { name: 120, goal: 1000, owner: 200 };
  return (
    <EditForm
      title={`Edit ${name}`}
      description={
        (showMeasure
          ? `${eyebrow} of the active plan. The measure and target come from the KPI definitions; the value and status are for ${periodLabel}.`
          : `${eyebrow} of the active plan. The measure and target come from the KPI definitions.`) +
        (draft ? ` The name, owner and objective go to the ${draft.planCode} draft and are live after an admin publishes.` : "")
      }
      action={editStrategicArea}
      hidden={{ areaId, ...(showMeasure ? { periodId: periodId! } : {}), ...(draft ? { draftShown: JSON.stringify(draft.shown) } : {}) }}
    >
      <Field label="Name">
        <Input name="name" defaultValue={shown.name ?? ""} maxLength={max.name} required />
      </Field>
      <Field label="Owner" hint={draft ? undefined : "Blank shows the SI leads instead."}>
        <Input name="owner" defaultValue={shown.owner ?? ""} maxLength={max.owner} required={Boolean(draft?.shown.owner)} />
      </Field>
      <Field label="Objective">
        <Textarea name="goal" rows={3} defaultValue={shown.goal ?? ""} maxLength={max.goal} required={Boolean(draft?.shown.goal)} />
      </Field>
      {showMeasure && measure && (
        <section className="flex flex-col gap-4 border-t border-border pt-4">
          <div>
            <p className="text-sm font-medium text-ink">Measure · {measure.name}</p>
            <p className="mt-0.5 text-note text-ink-muted">Target {measure.target || "not set"}</p>
          </div>
          {locked ? (
            <p className="text-note text-ink-muted">
              {periodLabel} is published, so its value ({measure.value ?? "none"}) and status are locked.
            </p>
          ) : (
            <MeasureFields periodLabel={periodLabel!} measure={measure} isPillar={isPillar} />
          )}
        </section>
      )}
    </EditForm>
  );
}

/** Where the measure's value came from, and how far it is from the target that sets its status. */
function MeasureOriginDetails({ origin }: { origin: MeasureOrigin }) {
  const { value, status } = origin;
  return (
    <dl className="grid gap-3 text-note">
      <div>
        <dt className="font-medium text-ink">Calculated value: {origin.calculated.value ?? "none yet"}</dt>
        {origin.calculated.note && <dd className="mt-0.5 text-ink-muted">{origin.calculated.note}</dd>}
      </div>
      <div>
        <dt className="font-medium text-ink">Value source</dt>
        <dd className="mt-0.5 text-ink-muted">{value.summary}</dd>
        {value.details.map((detail) => (
          <dd key={detail} className="mt-0.5 text-ink-muted">
            {detail}
          </dd>
        ))}
      </div>
      <div>
        <dt className="font-medium text-ink">Calculated status: {status.label}</dt>
        {status.difference && (
          <dd className="mt-0.5 text-ink-muted">
            {status.difference} vs the {status.reference ?? "goal"} {status.budget} ({status.verdict}).
          </dd>
        )}
        {!status.difference && status.budget && (
          <dd className="mt-0.5 text-ink-muted">
            {status.reference ?? "Goal"}: {status.budget}.
          </dd>
        )}
        {status.context && <dd className="mt-0.5 text-ink-muted">{status.context} · context only, not the October yardstick.</dd>}
        {status.direction && <dd className="mt-0.5 text-ink-muted">{status.direction}.</dd>}
        <dd className="mt-0.5 text-ink-muted">{status.basis}</dd>
      </div>
    </dl>
  );
}

/** The month's value and, for pillars, its status; shared by the pillar and measure editors. */
function MeasureFields({ periodLabel, measure, isPillar }: { periodLabel: string; measure: Pick<ReviewMeasure, "value" | "source" | "origin" | "statusOverride" | "approvedStatus">; isPillar: boolean }) {
  const { value, source, origin, statusOverride } = measure;
  // A status approved with its own wording ("Ahead · CAC off track") is shown as
  // an option of its own, so opening this dialog and saving something else on the
  // measure keeps the approved status instead of silently downgrading it.
  const approved = measure.approvedStatus ?? null;
  const approvedHasWording = approved !== null && !(PILLAR_STATUSES as readonly string[]).includes(approved);
  return (
    <>
      {source === "import" ? (
        <p className="text-note text-ink-muted">
          {periodLabel}&apos;s value, {value}, was loaded from a data source. Change it at the source, not here.
        </p>
      ) : (
        <Field
          label="Value"
          hint={source === "derived" ? `Calculated as ${value} from imported figures. A value typed here replaces it for this month.` : "As it should read on the review, e.g. 9.8% or $12.4M. Leave blank to remove it."}
        >
          <Input name="value" defaultValue={source === "derived" ? "" : (value ?? "")} maxLength={60} />
        </Field>
      )}
      {isPillar && (
        <Field label="Status" hint={`For this pillar in ${periodLabel} only. Setting it by hand replaces the calculated status.`}>
          <NativeSelect name="pillarStatus" defaultValue={approved ?? statusOverride ?? "calculated"}>
            <option value="calculated">Use calculated{origin ? ` (${origin.status.label})` : ""}</option>
            {approvedHasWording && <option value={approved}>{approved} (approved)</option>}
            <option value="AHEAD">Ahead</option>
            <option value="ON_TRACK">On track</option>
            <option value="BEHIND">Behind</option>
          </NativeSelect>
        </Field>
      )}
    </>
  );
}

export function MeasureValueEditor({
  areaId,
  periodId,
  periodLabel,
  name,
  target,
  value,
  source,
  origin,
  isPillar = false,
  statusOverride = null,
  approvedStatus = null,
}: {
  areaId: string;
  periodId: string;
  periodLabel: string;
  name: string;
  target: string | null;
  value: string | null;
  source: "manual" | "import" | "derived" | null;
  origin?: MeasureOrigin;
  isPillar?: boolean;
  statusOverride?: PillarStatus | null;
  /** The approved status exactly as stored, so its wording survives an edit. */
  approvedStatus?: string | null;
}) {
  // Enablers have nothing to edit on a loaded value; pillars can still set a status.
  if (source === "import" && !isPillar) {
    return (
      <>
        <DialogHeader className="border-b border-border px-6 pb-4 pt-5">
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            {periodLabel}&apos;s value, {value}, was loaded from a data source. Change it at the source, not here.
          </DialogDescription>
        </DialogHeader>
        {origin && (
          <div className="px-6 py-4">
            <MeasureOriginDetails origin={origin} />
          </div>
        )}
        <DialogFooter className="border-t border-border bg-surface-2/50 px-6 py-3">
          <DialogClose asChild>
            <Button type="button" size="sm">
              Close
            </Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  }
  return (
    <EditForm title={`Edit ${name}`} description={`This measure's value for ${periodLabel}. The status compares it with the target${target ? `, ${target}` : ""}.`} action={editMeasureValue} hidden={{ areaId, periodId }}>
      <MeasureFields periodLabel={periodLabel} measure={{ value, source, origin, statusOverride, approvedStatus }} isPillar={isPillar} />
    </EditForm>
  );
}

export function SiUpdateEditor({ periodId, periodLabel, si }: { periodId: string; periodLabel: string; si: ReviewSi }) {
  const [status, setStatus] = useState<InitiativeStatus | null>(si.status);
  return (
    <EditForm
      title={`Edit ${si.name} update`}
      description={
        <>
          {siLabel(si, { code: si.areaCode, name: si.areaName })} · {periodLabel}.{" "}
          {si.updatedBy ? `Last updated by ${si.updatedBy}. ` : ""}
          The charter, milestones and asks are edited on the{" "}
          <a href={`/initiatives/${si.id}`} className="text-navy hover:underline">
            full record
          </a>
          .
        </>
      }
      action={editSiUpdate}
      hidden={{ periodId, initiativeId: si.id, status: status ?? "" }}
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink">Status</span>
        <SiStatusPicker label={`Status for ${si.name}`} value={status} onChange={setStatus} />
      </div>
      <Field label="Latest progress">
        <Textarea name="update" rows={4} defaultValue={si.latestProgress ?? ""} placeholder="What moved since last month?" />
      </Field>
      <Field label="What next">
        <Textarea name="pathForward" rows={3} defaultValue={si.whatNext ?? ""} placeholder="What happens before the next review?" />
      </Field>
    </EditForm>
  );
}

/** A number as it can be typed back, e.g. 136400000 as "136.4M". */
export function chartPointText(value: number | undefined): string {
  if (value === undefined) return "";
  const millions = value / 1_000_000;
  return Math.abs(millions) >= 1 && Number(`${millions}`) * 1_000_000 === value ? `${millions}M` : String(value);
}

const chartMonth = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** A trend chart's points by month and series. Only the cells that were changed are sent. */
export function ChartPointsEditor({ chart, periodId, periodLabel }: { chart: TrendChart; periodId: string; periodLabel: string }) {
  if (!chart.edit) return null;
  const { months, series } = chart.edit;
  const cells = months.flatMap((period) =>
    series.map((s) => ({ name: `${s.key} ${period}`, series: s.key, period, was: s.manual[period] ?? null, shown: chartPointText(s.manual[period] ?? s.loaded[period]) })),
  );
  return (
    <EditForm
      title={`Edit ${chart.title}`}
      description={`Points on this chart only, from the ${periodLabel} review on. The loaded figures, and the tables and statuses that use them, don't change.`}
      action={(fd) => {
        const points = cells.flatMap(({ name, series, period, was, shown }) => {
          const value = String(fd.get(name) ?? "").trim();
          return value === shown ? [] : [{ series, period, value, was }];
        });
        const out = new FormData();
        out.set("periodId", periodId);
        out.set("chartId", chart.id);
        out.set("points", JSON.stringify(points));
        return editChartPoints(out);
      }}
      hidden={{}}
    >
      <p className="text-note text-ink-muted">
        Type values like 136.4M or 90.7. Clear a value you typed to go back to the loaded one, or to no point. An older published month keeps its own chart.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-note text-ink-faint">
              <th scope="col" className="py-1 pr-3 text-left font-medium">Month</th>
              {series.map((s) => (
                <th key={s.key} scope="col" className="px-2 py-1 text-left font-medium">{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((period) => {
              const month = chartMonth.format(new Date(`${period}-01T00:00:00Z`));
              return (
                <tr key={period}>
                  <th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-medium text-ink">{month}</th>
                  {series.map((s) => (
                    <td key={s.key} className="px-2 py-1 align-top">
                      <Input name={`${s.key} ${period}`} aria-label={`${s.label}, ${month}`} defaultValue={chartPointText(s.manual[period] ?? s.loaded[period])} maxLength={40} inputMode="text" autoComplete="off" />
                      {s.manual[period] !== undefined && (
                        <span className="text-note text-ink-faint">
                          Entered by hand{s.loaded[period] !== undefined ? `; loaded ${chartPointText(s.loaded[period])}` : ""}
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </EditForm>
  );
}

const CELL_LABEL: Record<TableCell, string> = {
  monthActual: "Month actual",
  monthVsBudget: "Month vs budget",
  monthVsPriorYear: "Month vs prior year",
  ytdActual: "YTD actual",
  ytdVsBudget: "YTD vs budget",
  ytdVsPriorYear: "YTD vs prior year",
};

/** A Financials table's cells, one line at a time. Only the cells that were changed are sent. */
export function TableCellsEditor({ section, title, periodId, periodLabel }: { section: ReportSection; title: string; periodId: string; periodLabel: string }) {
  // A row shown here from another population (the P&L's margin lines) is edited
  // in its own table, where its typed cells are kept.
  const lines = [...section.rows.filter((row) => !row.borrowedFrom), ...(section.unlisted ?? [])];
  const cells = lines.flatMap((row) =>
    TABLE_CELLS.map((cell) => {
      const { display, typed } = row[cell];
      return { name: `${row.metricKey} ${cell}`, metric: row.metricKey, cell, shown: display ?? "", tone: typed?.tone ?? "", was: typed ? { text: display ?? "", tone: typed.tone } : null };
    }),
  );
  return (
    <EditForm
      title={`Edit ${title}`}
      description={`${periodLabel} only. Changes what this table shows; the loaded figures, and the cards and statuses that use them, don't change.`}
      action={(fd) => {
        const changed = cells.flatMap(({ name, metric, cell, shown, tone, was }) => {
          const text = String(fd.get(name) ?? "").trim();
          const toneNow = String(fd.get(`${name} tone`) ?? "");
          return text === shown && toneNow === tone ? [] : [{ metric, cell, text, tone: toneNow || null, was }];
        });
        const out = new FormData();
        out.set("periodId", periodId);
        out.set("sectionId", section.id);
        out.set("cells", JSON.stringify(changed));
        return editTableCells(out);
      }}
      hidden={{}}
    >
      <p className="text-note text-ink-muted">
        Open a line to change it. Text shows as typed, e.g. +5.7% or −$1.8M. Clear a cell you typed to go back to the loaded one. A typed actual hides the
        comparisons calculated from the loaded one.
      </p>
      {lines.map((row) => (
        <details key={row.metricKey} className="rounded-lg border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium text-ink">
            {row.label}
            {TABLE_CELLS.some((cell) => row[cell].typed) && <span className="ml-2 text-note font-normal text-ink-faint">entered by hand</span>}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {TABLE_CELLS.map((cell) => {
              const { display, typed } = row[cell];
              const name = `${row.metricKey} ${cell}`;
              return (
                <div key={cell} className="flex flex-col gap-1.5">
                  <Field label={CELL_LABEL[cell]} hint={typed ? `Entered by hand${typed.loaded ? `; loaded ${typed.loaded}` : ""}` : undefined}>
                    <Input name={name} defaultValue={display ?? ""} maxLength={40} autoComplete="off" />
                  </Field>
                  {!isActualCell(cell) && (
                    <NativeSelect name={`${name} tone`} aria-label={`${row.label}, ${CELL_LABEL[cell]}, colour when typed`} defaultValue={typed?.tone ?? ""}>
                      <option value="">No colour</option>
                      <option value="POSITIVE">Better (green)</option>
                      <option value="WARNING">Watch (amber)</option>
                      <option value="NEGATIVE">Worse (red)</option>
                    </NativeSelect>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      ))}
    </EditForm>
  );
}
