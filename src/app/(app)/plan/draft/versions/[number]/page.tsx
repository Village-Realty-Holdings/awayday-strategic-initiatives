import { notFound } from "next/navigation";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { FIELD_LABEL } from "@/lib/deck-charters";
import { DRAFT_AREA_FIELDS, DRAFT_SI_FIELDS } from "@/lib/plan-draft";
import { draftPlan, loadPlanVersion, snapshotView } from "@/lib/plan-versions";
import { requireApp } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan version — Awayday" };

// SI fields shown for a version: the draft's (no status: the monthly update owns it), without the name and pillar the heading shows.
const SI_SHOWN = DRAFT_SI_FIELDS.filter((f) => f !== "name" && f !== "strategicArea");
const AREA_SHOWN = DRAFT_AREA_FIELDS.filter((f) => f !== "name" && f !== "order");

function Fields({ rows }: { rows: { field: string; value: string | null }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs sm:grid-cols-[10rem_1fr]">
      {rows.map((r) => (
        <div key={r.field} className="contents">
          <dt className="text-ink-faint">{FIELD_LABEL[r.field] ?? r.field}</dt>
          <dd className="whitespace-pre-wrap text-ink">{r.value ?? <span className="text-ink-faint">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One published version as it was, read-only. */
export default async function PlanVersionPage({ params }: { params: Promise<{ number: string }> }) {
  await requireApp("initiatives");
  const plan = await draftPlan();
  if (!plan) notFound();
  const { number } = await params;
  const found = /^\d{1,6}$/.test(number) ? await loadPlanVersion(plan.id, Number(number)) : null;
  if (!found) notFound();
  const { version, snapshot } = found;
  const areas = snapshot ? snapshotView(snapshot, plan.code, SI_SHOWN, AREA_SHOWN) : [];

  return (
    <div className={`${PAGE_FRAME} flex flex-col gap-6`}>
      <PageHeader
        back={{ href: "/plan/draft/versions", label: "versions" }}
        eyebrow={`${plan.code} · version ${version.number}`}
        title={`Version ${version.number}`}
        description={`${version.publishedAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}${version.publishedBy ? ` · ${version.publishedBy}` : ""}. Read-only: this is the plan as that version published it.`}
      />
      {version.note && <p className="whitespace-pre-wrap rounded-xl border border-border bg-surface p-4 text-xs text-ink-muted">{version.note}</p>}
      {!snapshot && <p className="rounded-xl border border-risk/40 bg-risk-soft p-4 text-sm text-ink">This version&apos;s snapshot can&apos;t be read.</p>}
      {areas.map((area) => (
        <section key={area.code || "none"} aria-label={area.name} className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold text-ink">
            {area.code ? `${area.code} · ` : ""}
            {area.name}
          </h2>
          {area.fields.length > 0 && <Fields rows={area.fields} />}
          {area.kpi && <Fields rows={[{ field: "Measure", value: [area.kpi.name, area.kpi.target].filter(Boolean).join(" — ") || null }]} />}
          {area.sis.map((si) => (
            <details key={si.code} className="rounded-lg border border-border/70 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-ink">
                {si.code} · {si.name}
                {si.retired ? <span className="text-ink-faint"> · retired {si.retired}</span> : null}
              </summary>
              <div className="mt-3 flex flex-col gap-3">
                <Fields rows={si.fields} />
                {si.tables.map((t) => (
                  <div key={t.table}>
                    <p className="text-micro font-semibold uppercase tracking-wide text-ink-faint">
                      {FIELD_LABEL[t.table] ?? t.table} ({t.rows.length})
                    </p>
                    {t.rows.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-xs text-ink">
                        {t.rows.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}
