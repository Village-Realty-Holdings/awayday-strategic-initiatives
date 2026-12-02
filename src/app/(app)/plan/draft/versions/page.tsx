import Link from "next/link";
import { notFound } from "next/navigation";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { draftPlan, loadPlanVersions } from "@/lib/plan-versions";
import { requireApp } from "@/lib/session";
import { DraftTabs } from "../draft-tabs";
import { VersionList } from "./version-list";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan versions — Awayday" };

// Read-only for everyone with app access while the `plan.draft` setting is on
// (design decision 3); hidden (404) while it is off.
export default async function PlanVersionsPage() {
  const session = await requireApp("initiatives");
  // Publishing and restoring are admin-only (design §9); the actions check again.
  const isAdmin = session.user.role === "admin";
  const plan = await draftPlan();
  if (!plan) notFound();
  const data = await loadPlanVersions(plan);
  const { draft } = data;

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

      <VersionList data={data} isAdmin={isAdmin} />
    </div>
  );
}
