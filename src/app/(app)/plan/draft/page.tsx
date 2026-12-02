import { notFound, redirect } from "next/navigation";
import { filterQuery, readFilters } from "@/lib/plan-draft-list";
import { draftPlan } from "@/lib/plan-versions";
import { requireApp } from "@/lib/session";

// The draft's tabs: Changes and Versions. Guarded like its tabs: app access,
// and hidden while the `plan.draft` setting is off.
export default async function PlanDraftPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireApp("initiatives");
  if (!(await draftPlan())) notFound();
  redirect(`/plan/draft/changes${filterQuery(readFilters(await searchParams))}`);
}
