import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { PlanVersions, VersionRow } from "@/lib/plan-versions";

// The plan's published versions and charter imports, as the Versions tab and Edit Mode's History and changes list them.

const KIND_LABEL: Record<string, string> = { BASELINE: "Baseline", PUBLISH: "Published", RESTORE: "Restore" };
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function countsLine(c: VersionRow["counts"]): string {
  if (!c) return "";
  const parts = [c.sis !== undefined ? `${c.sis} SIs${c.retired ? ` (${c.retired} retired)` : ""}` : null, c.areas !== undefined ? `${c.areas} pillars` : null, c.kpis !== undefined ? `${c.kpis} measures` : null];
  return parts.filter(Boolean).join(" · ");
}

export function VersionList({ data, isAdmin }: { data: PlanVersions; isAdmin: boolean }) {
  const { draft, versions, history } = data;
  return (
    <>
      <section aria-label="Published versions" className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-ink">Published versions</h2>
        {versions.length === 0 ? (
          <p className="rounded-xl border border-border bg-surface p-4 text-sm text-ink-muted">No version has been published yet.</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {versions.map((v) => (
              <li key={v.id} className="rounded-xl border border-border bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink">Version {v.number}</span>
                    <Badge variant={v.kind === "BASELINE" ? "secondary" : "default"} className="rounded px-1.5 text-micro font-semibold">
                      {KIND_LABEL[v.kind] ?? v.kind}
                    </Badge>
                    {draft?.baseNumber === v.number && <Badge variant="ok" className="rounded px-1.5 text-micro font-semibold">Draft builds on this</Badge>}
                  </div>
                  <span className="flex gap-3">
                    <Link href={`/plan/draft/versions/${v.number}`} className="text-xs font-medium text-navy hover:underline">
                      View
                    </Link>
                    {isAdmin && draft && (
                      <Link href={`/plan/draft/versions/${v.number}/restore`} className="text-xs font-medium text-navy hover:underline">
                        Restore
                      </Link>
                    )}
                  </span>
                </div>
                <p className="mt-1 text-note text-ink-faint">
                  {day(v.publishedAt)}
                  {v.publishedBy ? ` · ${v.publishedBy}` : ""}
                  {countsLine(v.counts) ? ` · ${countsLine(v.counts)}` : ""}
                </p>
                {v.note && <p className="mt-2 whitespace-pre-wrap text-xs text-ink-muted">{v.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-label="Charter imports" className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-ink">Charter imports</h2>
        <p className="text-xs text-ink-muted">History only: imports of a charter export or deck, not published versions of the draft, so they can&apos;t be viewed or restored here.</p>
        {history.length === 0 ? (
          <p className="rounded-xl border border-border bg-surface p-4 text-sm text-ink-muted">No charter imports recorded.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-surface">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                <span className="text-ink">
                  {h.sourceFileName}
                  {h.sourceRevision ? <span className="text-ink-faint"> · revision {h.sourceRevision}</span> : null}
                </span>
                <span className="text-ink-faint">
                  {day(h.createdAt)}
                  {h.createdBy ? ` · ${h.createdBy}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
