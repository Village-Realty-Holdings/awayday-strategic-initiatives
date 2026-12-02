import { ReviewView } from "@/components/review/review-view";
import { canEdit, requireApp } from "@/lib/session";
import { getAiFeatures } from "@/lib/ai-features";
import { getActivePlan } from "@/lib/active-plan";
import { getReviewPeriod, getReviewPlan, resolvePeriod } from "@/lib/review-data";
import { getReviewedReport } from "@/lib/review-report-data";
import { todayIso } from "@/lib/review-model";
import { reviewDraft } from "@/lib/plan-draft-edits";
import { draftHistory } from "./plan/draft/draft-history";
import { getPillarLayout } from "@/lib/review-layout-data";

export const dynamic = "force-dynamic";

export default async function SummaryPage({ searchParams }: { searchParams: Promise<{ layout?: string | string[] }> }) {
  // Warm the per-request active-plan lookup alongside the auth check.
  const [{ layout }, session, { id, periods, home }] = await Promise.all([searchParams, requireApp("initiatives"), resolvePeriod(), getActivePlan()]);
  const [plan, period, report, pillarLayout, draft, history] = await Promise.all([getReviewPlan(id), getReviewPeriod(id), getReviewedReport(id), getPillarLayout(layout), canEdit(session.user.role) ? reviewDraft() : null, draftHistory(session.user.role)]);
  return <ReviewView plan={plan} period={period} periods={periods} home={home} report={report} pillarLayout={pillarLayout} draft={draft} history={history} today={todayIso()} canAuthor={session.user.role === "admin"} canEdit={canEdit(session.user.role)} aiAvailable={session.user.role === "admin" && (await getAiFeatures()).available} />;
}
