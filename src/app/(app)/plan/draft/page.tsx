import { notFound, redirect } from "next/navigation";
import { draftPlan } from "@/lib/plan-versions";
import { requireApp } from "@/lib/session";

// The draft's tabs: Versions now (P3); Changes, Deck proposals and Not in deck follow.
// Guarded like its tabs: app access, and hidden while the `plan.draft` setting is off.
export default async function PlanDraftPage() {
  await requireApp("initiatives");
  if (!(await draftPlan())) notFound();
  redirect("/plan/draft/versions");
}
