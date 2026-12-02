import { notFound, redirect } from "next/navigation";
import { ReviewView } from "@/components/review/review-view";
import { canEdit, requireApp } from "@/lib/session";
import { getAiFeatures } from "@/lib/ai-features";
import { getActivePlan } from "@/lib/active-plan";
import { getReviewPeriod, getReviewPlan, resolvePeriod } from "@/lib/review-data";
import { getReviewedReport } from "@/lib/review-report-data";
import { todayIso } from "@/lib/review-model";
import { parsePillarLayout } from "@/lib/review-layout";
import { reviewDraft } from "@/lib/plan-draft-edits";
import { draftHistory } from "../../plan/draft/draft-history";
import { getPillarLayout } from "@/lib/review-layout-data";

export const dynamic = "force-dynamic";

export default async function ReviewPeriodPage({
  params,
  searchParams,
}: {
  params: Promise<{ period: string }>;
  searchParams: Promise<{ layout?: string | string[] }>;
}) {
  const [{ period: id }, { layout }, session, { periods, home }] = await Promise.all([params, searchParams, requireApp("initiatives"), resolvePeriod(), getActivePlan()]);
  if (!periods.includes(id)) notFound();
  if (id === home) {
    // A layout comparison link keeps its override when it lands on the home month.
    const override = parsePillarLayout(Array.isArray(layout) ? layout[0] : layout);
    redirect(override ? `/?layout=${override}` : "/");
  }
  const [plan, period, report, pillarLayout, draft, history] = await Promise.all([getReviewPlan(id), getReviewPeriod(id), getReviewedReport(id), getPillarLayout(layout), canEdit(session.user.role) ? reviewDraft() : null, draftHistory(session.user.role)]);
  return <ReviewView plan={plan} period={period} periods={periods} home={home} report={report} pillarLayout={pillarLayout} draft={draft} history={history} today={todayIso()} canAuthor={session.user.role === "admin"} canEdit={canEdit(session.user.role)} aiAvailable={session.user.role === "admin" && (await getAiFeatures()).available} />;
}
