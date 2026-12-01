"use client";

import { useMemo, useState } from "react";
import { NativeSelect } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { COMPARE_STATUSES, COMPARE_STATUS_LABEL, filterComparison, type BriefComparison, type CompareStatus } from "@/lib/review-brief-compare";

const STATUS_CLASS: Record<CompareStatus, string> = {
  matches: "border-ok/40 bg-ok-soft text-ink",
  differs: "border-warn/40 bg-warn-soft text-ink",
  "missing-in-review": "border-navy/30 bg-navy/10 text-ink",
  "missing-in-brief": "border-border bg-surface-2 text-ink-muted",
};

function StatusPill({ status }: { status: CompareStatus }) {
  return <span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-micro font-medium ${STATUS_CLASS[status]}`}>{COMPARE_STATUS_LABEL[status]}</span>;
}

/**
 * The review as it stands next to the month's brief, section by section, with
 * notes from the app's fixed data sources. Filters narrow the rows and notes by
 * section, source (a brief source or a fixed one) and status.
 */
export function BriefComparisonView({ comparison }: { comparison: BriefComparison }) {
  const [section, setSection] = useState("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState("");
  const { rows, notes } = useMemo(() => filterComparison(comparison, { section, source, status }), [comparison, section, source, status]);
  const bySection = useMemo(() => {
    const groups = new Map<string, { rows: typeof rows; notes: typeof notes }>();
    for (const s of comparison.sections) groups.set(s, { rows: [], notes: [] });
    for (const r of rows) groups.get(r.section)?.rows.push(r);
    for (const n of notes) groups.get(n.section)?.notes.push(n);
    return [...groups.entries()].filter(([, g]) => g.rows.length > 0 || g.notes.length > 0);
  }, [comparison.sections, rows, notes]);

  return (
    <div className="flex flex-col gap-4" data-brief-comparison>
      <div className="flex flex-wrap gap-2 text-micro">
        {COMPARE_STATUSES.map((s) => (
          <button key={s} type="button" onClick={() => setStatus(status === s ? "" : s)} aria-pressed={status === s} className="rounded-full focus-visible:outline-2 focus-visible:outline-navy">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-medium ${STATUS_CLASS[s]} ${status && status !== s ? "opacity-50" : ""}`}>
              {comparison.counts[s]} {COMPARE_STATUS_LABEL[s].toLowerCase()}
            </span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Label className="flex flex-col gap-1.5 text-xs">
          Section
          <NativeSelect size="sm" value={section} onChange={(e) => setSection(e.target.value)} aria-label="Filter by section">
            <option value="">All sections</option>
            {comparison.sections.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </NativeSelect>
        </Label>
        <Label className="flex flex-col gap-1.5 text-xs">
          Source
          <NativeSelect size="sm" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Filter by source">
            <option value="">All sources</option>
            {comparison.sourceOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.value.startsWith("fixed:") ? `App data: ${o.label}` : o.label}
              </option>
            ))}
          </NativeSelect>
        </Label>
        <Label className="flex flex-col gap-1.5 text-xs">
          Status
          <NativeSelect size="sm" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="">All statuses</option>
            {COMPARE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {COMPARE_STATUS_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
        </Label>
        {(section || source || status) && (
          <button type="button" className="pb-1.5 text-xs text-navy-deep underline" onClick={() => (setSection(""), setSource(""), setStatus(""))}>
            Clear filters
          </button>
        )}
        <span className="pb-1.5 text-micro text-ink-faint" role="status">
          {rows.length} rows · {notes.length} notes
        </span>
      </div>

      {bySection.length === 0 && <p className="text-sm text-ink-muted">Nothing matches these filters.</p>}
      {bySection.map(([name, group]) => (
        <section key={name} className="rounded-lg border border-border bg-surface p-4" aria-label={name}>
          <h3 className="text-sm font-semibold text-ink">{name}</h3>
          {group.notes.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1" aria-label={`Notes from app data on ${name}`}>
              {group.notes.map((n, i) => (
                <li key={i} className="flex items-start gap-2 text-xs text-ink-muted">
                  <StatusPill status={n.status} />
                  <span>{n.text}</span>
                </li>
              ))}
            </ul>
          )}
          {group.rows.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[40rem] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-ink-faint">
                    <th className="px-2 py-1 font-medium">Item</th>
                    <th className="px-2 py-1 font-medium">Review now</th>
                    <th className="px-2 py-1 font-medium">Brief</th>
                    <th className="px-2 py-1 font-medium">Status</th>
                    <th className="px-2 py-1 font-medium">Sources</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((r) => (
                    <tr key={r.id} className="border-t border-border/60 align-top text-ink-muted">
                      <td className="px-2 py-1.5 text-ink">{r.label}</td>
                      <td className="max-w-md whitespace-pre-line px-2 py-1.5">{r.review ?? "—"}</td>
                      <td className="max-w-md whitespace-pre-line px-2 py-1.5">
                        {r.brief ?? "—"}
                        {r.gap && <span className="block text-micro text-warn">{r.gap} vs the review</span>}
                      </td>
                      <td className="px-2 py-1.5">
                        <StatusPill status={r.status} />
                      </td>
                      <td className="px-2 py-1.5">
                        {r.sources.join(", ") || "—"}
                        {r.fixedSource && <span className="block text-micro text-ink-faint">Stored from {r.fixedSource}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
