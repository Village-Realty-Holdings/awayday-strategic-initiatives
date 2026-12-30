"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { saveInitiativeUpdate, toggleActionItem, toggleMilestone } from "@/app/(app)/review-actions";
import { ProgressBar } from "@/components/badges";
import { X } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { SubmitButton } from "@/components/ui/submit-button";
import { Textarea } from "@/components/ui/textarea";
import type { InitiativeStatus } from "@/generated/prisma/client";
import { OWN_PCT_RULE, parseMeasureValue, parseOwnPct } from "@/lib/measures";
import { groupItemsBySi, periodLabel as periodLabelFor } from "@/lib/review-model";
import { SiStatusPicker } from "./status";

export type MyItem = { id: string; kind: "milestone" | "action"; siId: string; /** The SI's name with its pillar: "New Units - BDM coaching and enablement". */ siName: string; text: string; dueLabel: string; done: boolean; pastDue: boolean };
export type MySiRow = {
  id: string;
  name: string;
  /** The name with its pillar, for lists outside the pillar's own section. */
  label: string;
  areaName: string;
  updated: boolean;
  status: InitiativeStatus | null;
  latestProgress: string;
  whatNext: string;
  measures: MyMeasure[];
  ownPct: OwnPct | null;
};
/** The percent an SI's lead enters: the one to start from, and when it was last entered. */
export type OwnPct = { value: number | null; last: string | null };
export type MyMeasure = {
  id: string;
  name: string;
  kindLabel: string;
  latestLabel: string;
  latestAsOf: string | null;
  targetLabel: string;
  progress: number | null;
  /** True for the one metric that sets the SI's percent complete. */
  setsPct: boolean;
  updated: boolean;
};

/** Tick-off list grouped by SI; each change is saved straight away. */
export function ItemChecklist({ title, items }: { title: string; items: MyItem[] }) {
  // Ticks show straight away; the saved state takes over for anything not touched here.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [pending, startTransition] = useTransition();
  if (items.length === 0) return null;

  function toggle(item: MyItem, checked: boolean) {
    setTicked((t) => ({ ...t, [item.id]: checked }));
    const fd = new FormData();
    fd.set("id", item.id);
    startTransition(() => (item.kind === "milestone" ? toggleMilestone(fd) : toggleActionItem(fd)));
  }

  return (
    <div aria-busy={pending}>
      <p className="mb-1.5 text-xs font-semibold text-ink">{title}</p>
      <div className="flex flex-col gap-4">
        {groupItemsBySi(items).map((group) => {
          const si = group.items[0];
          const open = group.items.filter((i) => !(ticked[i.id] ?? i.done)).length;
          return (
            <section key={group.siId} aria-label={si.siName}>
              <div className="mb-1 flex flex-wrap items-center gap-2 border-b border-border/70 pb-1 text-xs font-semibold text-ink">
                <Link href={`/initiatives/${group.siId}`} aria-label={`Open ${si.siName}`} className="min-w-0 text-navy underline underline-offset-2 hover:text-navy-deep">
                  {si.siName}
                </Link>
                <span className="ml-auto font-normal text-ink-faint">{open === 0 ? "All done" : `${open} open`}</span>
              </div>
              <ul className="flex flex-col gap-1.5">
                {group.items.map((i) => {
                  const done = ticked[i.id] ?? i.done;
                  return (
                    <li key={i.id}>
                      <Label className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-0.5 font-normal text-ink-muted transition-colors hover:bg-surface-2/60">
                        <Checkbox className="mt-px" checked={done} onCheckedChange={(c) => toggle(i, c === true)} />
                        <span className={`transition-[color,opacity] duration-200 ${done ? "text-ink-faint line-through opacity-70" : ""}`}>
                          {i.text} <span className="text-ink-faint">· {i.dueLabel}</span>
                          {i.pastDue && !done && <Badge variant="warn" className="ml-1.5">Needs a status</Badge>}
                        </span>
                      </Label>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/**
 * An SI's monthly update, saved in one go: status, latest progress, what next,
 * the latest value of each tracked metric, and percent complete when the lead
 * enters it. The values are optional; the percent isn't.
 */
export function SiUpdateForm({
  initiativeId,
  name,
  status: initialStatus,
  latestProgress = "",
  whatNext = "",
  measures = [],
  ownPct = null,
  period,
  months,
  locked = false,
  returnTo,
  submitLabel = "Save update",
  onSaved,
}: {
  initiativeId: string;
  name: string;
  status: InitiativeStatus | null;
  latestProgress?: string;
  whatNext?: string;
  /** The metrics tracked with numbers. */
  measures?: MyMeasure[];
  /** Set when the lead enters percent complete, which is then asked for. */
  ownPct?: OwnPct | null;
  period: string;
  /** Offered as a month picker; without it the form saves to `period`. */
  months?: { value: string; label: string }[];
  locked?: boolean;
  returnTo?: "initiative";
  submitLabel?: string;
  onSaved?: () => void;
}) {
  const [status, setStatus] = useState<InitiativeStatus | null>(initialStatus);
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      action={async (fd) => {
        const refused = await saveInitiativeUpdate(fd);
        if (refused) setError(refused.error);
        else onSaved?.();
      }}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        const fd = new FormData(e.currentTarget);
        const unreadable = measures.find((m) => {
          const v = String(fd.get(`value:${m.id}`) ?? "").trim();
          return v !== "" && parseMeasureValue(v) === null;
        });
        if (ownPct && parseOwnPct(String(fd.get("pct") ?? "")) === null) {
          e.preventDefault();
          setError(OWN_PCT_RULE);
        } else if (unreadable) {
          e.preventDefault();
          setError(`Enter ${unreadable.name} as a number, e.g. 18, 12.5% or $1.5M.`);
        } else if (!status || !String(fd.get("update") ?? "").trim() || !String(fd.get("pathForward") ?? "").trim()) {
          e.preventDefault();
          setError("Pick a status and fill in both latest progress and what next.");
        } else setError(null);
      }}
    >
      <input type="hidden" name="initiativeId" value={initiativeId} />
      {!months && <input type="hidden" name="reportingPeriod" value={period} />}
      {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
      <input type="hidden" name="status" value={status ?? ""} />
      <fieldset className="flex flex-col gap-3" disabled={locked}>
        <legend className="mb-1 text-xs font-medium text-ink-muted">Status</legend>
        <SiStatusPicker label={`Status for ${name}`} value={status} onChange={setStatus} disabled={locked} />
        {months && (
          <Label className="flex flex-col gap-1.5">
            Month
            <NativeSelect name="reportingPeriod" defaultValue={period} className="w-fit">
              {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </NativeSelect>
          </Label>
        )}
        {ownPct && (
          <Label className="flex flex-col gap-1.5">
            % complete
            <span className="flex items-center gap-1.5 font-normal text-ink-muted">
              <Input size="sm" name="pct" type="number" min={0} max={100} step={1} required defaultValue={ownPct.value ?? ""} className="tabular w-20" />%
              {ownPct.last && <span className="ml-1 text-xs text-ink-faint">Last entered: {ownPct.last}</span>}
            </span>
          </Label>
        )}
        {measures.length > 0 && <MeasureValues measures={measures} />}
        <Label className="flex flex-col gap-1.5">
          Latest progress
          <Textarea name="update" rows={3} defaultValue={latestProgress} placeholder="What moved since last month?" />
        </Label>
        <Label className="flex flex-col gap-1.5">
          What next
          <Textarea name="pathForward" rows={2} defaultValue={whatNext} placeholder="What happens before the next review?" />
        </Label>
      </fieldset>
      {error && <p role="alert" className="text-xs text-risk">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {locked ? (
          <p className="text-xs text-ink-faint">The {periodLabelFor(period)} review is published, so its updates are final.</p>
        ) : (
          <SubmitButton size="sm">{submitLabel}</SubmitButton>
        )}
      </div>
    </form>
  );
}

/** Each tracked metric's latest value against target, with a box for this month's. */
function MeasureValues({ measures }: { measures: MyMeasure[] }) {
  return (
    <div role="group" aria-label="Latest metric values">
      <p className="text-xs font-semibold text-ink">Latest metric values</p>
      <p className="mb-2 mt-0.5 text-xs text-ink-faint">Leave a box blank if there is no new number.</p>
      <ul className="flex flex-col gap-3">
        {measures.map((m) => (
          <li key={m.id} className="rounded-lg border border-border/70 bg-surface-2/30 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 text-sm font-medium text-ink">{m.name}</p>
              <Badge variant="secondary">{m.kindLabel}</Badge>
              {m.setsPct && <Badge variant="outline">Sets % complete</Badge>}
              <Badge variant={m.updated ? "ok" : "outline"} className="ml-auto">{m.updated ? "Updated" : "No value this month"}</Badge>
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              Latest <span className="tabular font-semibold text-ink">{m.latestLabel}</span>
              {m.latestAsOf ? ` · ${m.latestAsOf}` : ""} · Target <span className="tabular text-ink">{m.targetLabel}</span>
            </p>
            {m.progress !== null && <div className="mt-2 max-w-sm"><ProgressBar value={m.progress} /></div>}
            <Input size="sm" name={`value:${m.id}`} inputMode="decimal" aria-label={`Latest value of ${m.name}`} placeholder="New value" className="tabular mt-2 w-32" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Opens an SI's monthly update in a dialog. */
export function SiUpdateDialog({ row, period, locked }: { row: MySiRow; period: string; locked: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="xs" variant={row.updated || locked ? "outline" : "secondary"} onClick={() => setOpen(true)}>
        {locked ? "View" : row.updated ? "Edit" : "Update"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader className="pr-8">
            <DialogTitle>
              {row.name}
            </DialogTitle>
            <DialogDescription>{row.areaName} · {periodLabelFor(period)} update</DialogDescription>
          </DialogHeader>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon" className="absolute right-3 top-3 h-8 w-8" aria-label="Close"><X size={17} aria-hidden /></Button>
          </DialogClose>
          <SiUpdateForm
            initiativeId={row.id}
            name={row.name}
            status={row.status}
            latestProgress={row.latestProgress}
            whatNext={row.whatNext}
            measures={row.measures}
            ownPct={row.ownPct}
            period={period}
            locked={locked}
            submitLabel={row.updated ? "Save a new update" : "Save update"}
            onSaved={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
