import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getAiFeatures } from "@/lib/ai-features";
import { loadDraftAccess } from "@/lib/plan-draft-access";
import { DraftRefused, type Tx } from "@/lib/plan-draft-load";
import { countOpen, loadChangeList, readFilters, type ChangeList } from "@/lib/plan-draft-list";
import { draftPlan, loadPlanVersions } from "@/lib/plan-versions";
import { prisma } from "@/lib/prisma";
import { canEdit, requireApp } from "@/lib/session";
import { ChangeRow, some } from "./changes/change-row";
import { DraftFreshness } from "./changes/draft-freshness";
import { VersionList } from "./versions/version-list";

/** What Edit Mode's History and changes panel holds, or null while `plan.draft` is off or for someone without Edit Mode. */
export async function draftHistory(role: string | null | undefined): Promise<ReactNode> {
  if (!canEdit(role) || !(await draftPlan())) return null;
  return (
    <Suspense fallback={<p className="text-xs text-ink-muted">Loading…</p>}>
      <DraftHistory />
    </Suspense>
  );
}

// The Changes and Versions tabs' own lists and loaders, on the Strategy Review.
// Undo and redo are the Changes tab's forms, checked again by their actions;
// the confirmations, publishing and restoring stay on the draft's pages.
async function DraftHistory() {
  const { user } = await requireApp("initiatives");
  const plan = await draftPlan();
  if (!plan) return null;
  const isAdmin = user.role === "admin";
  const db = prisma as unknown as Tx;
  const f = readFilters({});
  const data = await loadPlanVersions(plan);
  let list: ChangeList | null = null;
  let refused: string | null = null;
  if (data.draft) {
    try {
      const access = await loadDraftAccess(db, { id: user.id, name: user.name, role: user.role }, plan.id);
      list = await loadChangeList(db, data.draft.id, plan.code, access, f, { aiOn: (await getAiFeatures()).available });
    } catch (e) {
      if (!(e instanceof DraftRefused)) throw e;
      refused = e.message;
    }
  }
  const hidden = { draftId: data.draft?.id ?? "", list: "", stay: "1" };
  const link = "font-medium text-navy hover:underline";
  return (
    <Tabs defaultValue="changes">
      <TabsList>
        <TabsTrigger value="changes">Changes</TabsTrigger>
        <TabsTrigger value="versions">Versions</TabsTrigger>
      </TabsList>
      <TabsContent value="changes" className="flex flex-col gap-3">
        {refused && (
          <p role="alert" className="rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">
            {refused}
          </p>
        )}
        {list && <DraftFreshness key={list.loaded.draft.revision} revision={list.loaded.draft.revision} seq={list.nextSeq} />}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
          <span>
            {data.draft ? `${plan.code} draft${list ? `: ${some(list.total)} not published, newest first` : ""}.` : "The plan has no draft yet."}
            {list && list.pages > 1 ? ` The newest ${list.rows.length} are shown.` : ""}
          </span>
          {data.draft && <Link className={link} href="/plan/draft/changes">Full list and filters</Link>}
          {isAdmin && list && countOpen(list.loaded) > 0 && <Link className={link} href="/plan/draft/publish">Review and publish</Link>}
        </p>
        {list && (list.rows.length === 0 ? <p className="text-sm text-ink-muted">No unpublished changes.</p> : <ol className="flex flex-col gap-2">{list.rows.map((r) => <ChangeRow key={r.row.id} {...r} hidden={hidden} f={f} />)}</ol>)}
      </TabsContent>
      <TabsContent value="versions" className="flex flex-col gap-4">
        <VersionList data={data} isAdmin={isAdmin} />
      </TabsContent>
    </Tabs>
  );
}
