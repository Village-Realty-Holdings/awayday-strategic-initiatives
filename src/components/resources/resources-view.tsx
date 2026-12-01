"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Pencil } from "@/components/icons";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { loadResourcesAction, moveResourceAction, switchToSourceAction } from "@/app/(app)/resources/actions";
import type { ResourceCard, ResourcesData } from "@/lib/review-resources";
import { FileBadge } from "./file-badge";
import { DropZone, ImportStatus, useImport } from "./import";
import { ResourceDialog } from "./resource-dialog";
import { PriorityBanner } from "./priority-banner";

const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

/** A card's one-line state for the chosen month. */
export function resourceSummary(c: ResourceCard, period: string): string {
  const n = { using: c.focus.using.length, other: c.focus.other.length, empty: c.focus.empty.length };
  const counts = [`${n.using} used`, n.empty && `${n.empty} can fill`, n.other && `${n.other} differ`].filter(Boolean).join(" · ");
  if (c.kind === "app") return c.fieldsVersion ? `${c.documents.length} import${c.documents.length === 1 ? "" : "s"} · ${counts}` : `No automatic figures for ${monthName(period)}`;
  if (!c.inMonth) return c.kind === "manual" ? `Nothing typed in for ${monthName(period)}` : `No file for ${monthName(period)}`;
  if (c.fieldsVersion) return counts;
  if (c.latest?.valuesError) return "Values could not be read";
  if (c.latest?.hasMarkdown) return "No values read yet";
  return "No Markdown: values cannot be read";
}

/** The Resources page: month, import, the priority list, and each resource's details. */
export function ResourcesView({ initial, periods }: { initial: ResourcesData; periods: string[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const period = data.period;

  const reload = useCallback(async () => {
    const r = await loadResourcesAction(period);
    if (r.ok) setData(r.data);
    else setError(r.error);
    router.refresh();
  }, [period, router]);
  const imp = useImport(period, reload);
  const detailCard = useMemo(() => data.cards.find((c) => c.sourceId === detailId) ?? null, [data, detailId]);

  const move = (id: string, direction: "up" | "down") =>
    startTransition(async () => {
      setError(null);
      const r = await moveResourceAction(id, direction);
      if (!r.ok) setError(r.error);
      await reload();
    });
  const switchFields = (card: ResourceCard, fields: string[], what: string) => {
    if (!card.fieldsVersion || fields.length === 0) return;
    const versionId = card.fieldsVersion.id;
    setNotice(null);
    startTransition(async () => {
      const r = await switchToSourceAction(period, versionId, fields);
      setNotice(r.ok ? `${what}: now uses ${card.title}.` : r.error);
      if (r.ok) await reload();
    });
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <section aria-labelledby="ranked" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="ranked" className="text-sm font-semibold text-ink">
              Priority
            </h2>
            <p className="text-xs text-ink-muted">First wins: for each field, the highest resource that states a value proposes it. You accept on the review.</p>
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-muted">
            Month
            <NativeSelect size="sm" value={period} onChange={(e) => router.push(`/resources?period=${e.target.value}`)}>
              {periods.map((p) => (
                <option key={p} value={p}>
                  {monthName(p)}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <PriorityBanner
          period={period}
          summary={data.priority}
          published={data.published}
          onDone={async (message) => {
            setNotice(message);
            await reload();
          }}
        />
        {notice && !detailCard && (
          <p role="status" className="rounded-md bg-surface-2 px-3 py-2 text-xs text-ink">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-risk-soft px-3 py-2 text-xs text-ink">
            {error}
          </p>
        )}
        <ol className="flex flex-col gap-2">
          {data.cards.map((c, i) => (
            <li key={c.sourceId} className={cn("flex items-stretch overflow-hidden rounded-lg border bg-surface", c.inMonth ? "border-border" : "border-dashed border-border")}>
              <div className="flex flex-col justify-center border-r border-border">
                <button type="button" aria-label={`Move ${c.title} up`} disabled={pending || i === 0} onClick={() => move(c.sourceId, "up")} className="px-2 py-1 text-ink-muted hover:text-ink disabled:opacity-30">
                  <ArrowUp size={12} aria-hidden />
                </button>
                <span className="text-center text-micro font-semibold text-ink-faint">{i + 1}</span>
                <button type="button" aria-label={`Move ${c.title} down`} disabled={pending || i === data.cards.length - 1} onClick={() => move(c.sourceId, "down")} className="px-2 py-1 text-ink-muted hover:text-ink disabled:opacity-30">
                  <ArrowDown size={12} aria-hidden />
                </button>
              </div>
              <button type="button" onClick={() => setDetailId(c.sourceId)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2">
                <FileBadge kind={c.kind} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-sm font-semibold text-ink">{c.title}</span>
                  <span className="truncate text-micro text-ink-muted">
                    {c.kind === "app" ? "The app's automatic imports (Finance loads, extractions)" : c.kind === "manual" && c.latest ? `Typed in on the review by ${c.latest.submittedBy ?? "someone"} · last ${new Date(c.latest.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : `${c.months.length} month${c.months.length === 1 ? "" : "s"}: ${c.months.slice(0, 4).map(monthName).join(", ")}${c.months.length > 4 ? "…" : ""}`}
                  </span>
                  <span className="text-micro text-ink-faint">{resourceSummary(c, period)}</span>
                </span>
              </button>
              <button type="button" onClick={() => setDetailId(c.sourceId)} aria-label={`Details of ${c.title}`} title="Details" className="border-l border-border px-3 text-ink-muted hover:bg-surface-2 hover:text-ink">
                <Pencil size={13} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      </section>

      <aside className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-ink">Add a file for {monthName(period)}</h2>
        <DropZone onFile={(f) => void imp.run(f)} disabled={imp.busy} />
        <ImportStatus state={imp.state} />
        <p className="text-micro text-ink-faint">
          A file already stored (same bytes, any month) is not uploaded again. A file named like an earlier one becomes that resource&apos;s next version. New resources start last in the priority list.
        </p>
      </aside>

      {detailCard && (
        <ResourceDialog
          card={detailCard}
          period={period}
          published={data.published}
          pending={pending}
          notice={notice}
          imp={imp}
          onSwitch={(fields, what) => switchFields(detailCard, fields, what)}
          onRenamed={reload}
          onClose={() => setDetailId(null)}
        />
      )}
    </div>
  );
}
