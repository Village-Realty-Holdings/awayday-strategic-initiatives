import Link from "next/link";
import { notFound } from "next/navigation";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { draftPlan, loadPlanVersions, type VersionRow } from "@/lib/plan-versions";
import { requireApp } from "@/lib/session";
import { DraftTabs } from "../draft-tabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan versions — Awayday" };

const KIND_LABEL: Record<string, string> = { BASELINE: "Baseline", PUBLISH: "Published", RESTORE: "Restore" };
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function countsLine(c: VersionRow["counts"]): string {
  if (!c) return "";
  const parts = [c.sis !== undefined ? `${c.sis} SIs${c.retired ? ` (${c.retired} retired)` : ""}` : null, c.areas !== undefined ? `${c.areas} pillars` : null, c.kpis !== undefined ? `${c.kpis} measures` : null];
  return parts.filter(Boolean).join(" · ");
}

// Read-only for everyone with app access while the `plan.draft` setting is on
// (design decision 3); hidden (404) while it is off.
export default async function PlanVersionsPage() {
  const session = await requireApp("initiatives");
  // Publishing and restoring are admin-only (design §9); the actions check again.
  const isAdmin = session.user.role === "admin";
  const plan = await draftPlan();
  if (!plan) notFound();
  const { draft, versions, history } = await loadPlanVersions(plan);

  return (
    <div className={`${PAGE_FRAME} flex flex-col gap-6`}>
      <PageHeader
        eyebrow="Plan draft"
        title={`${plan.code} draft`}
        description={
          draft
            ? `${draft.openChanges} change${draft.openChanges === 1 ? "" : "s"} since version ${draft.baseNumber ?? "—"}. Nothing in the draft is live until an admin publishes it.`
            : "The plan has no draft yet."
        }
      />
      <DraftTabs />

      {isAdmin && draft && (
        <section aria-label="Publish" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4">
          <p className="text-sm text-ink">
            {draft.openChanges === 0 ? "Nothing to publish: the draft matches its version." : `${draft.openChanges} unpublished change${draft.openChanges === 1 ? "" : "s"}.`}
          </p>
          {draft.openChanges > 0 && (
            <Link href="/plan/draft/publish" className="rounded-lg bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy-deep">
              Review and publish
            </Link>
          )}
        </section>
      )}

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
    </div>
  );
}
