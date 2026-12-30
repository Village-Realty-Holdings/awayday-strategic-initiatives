"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { snapshotPublishedReview, withdrawReviewSnapshots } from "@/lib/review-snapshots";
import { str, date } from "@/lib/form";
import { audit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { getReviewPlan } from "@/lib/review-data";
import { requireAdmin, requireApp, canEdit } from "@/lib/session";
import {
  BELOW_LINE_STATUSES,
  futureMonthError,
  initiativeOwnerMatches,
  isoDay,
  parseIsoDay,
  parseSoWhats,
  PERIOD_PATTERN,
  periodLabel,
  reviewSoWhatScopeList,
} from "@/lib/review-model";
import { parseStatus } from "@/lib/initiatives";
import { recordSiUpdate } from "@/lib/si-updates";
import { retiredUpdateError } from "@/lib/retirement";
import { appNow } from "@/lib/clock";
import { setActionItemDone, setMilestoneDone } from "@/lib/initiative-edits";
import { planMonthlyValues, saveMonthlyValues } from "@/lib/monthly-values";


function revalidateReview() {
  revalidatePath("/", "layout");
}

/** The metric values on the monthly update form, by metric id. */
const metricValues = (fd: FormData) =>
  Object.fromEntries([...fd.entries()].flatMap(([key, v]) => (key.startsWith("value:") && typeof v === "string" ? [[key.slice(6), v]] : [])));

/**
 * An SI lead's monthly update: status, latest progress, what next, each tracked
 * metric's latest value and, when they enter it, percent complete. Returns the
 * error when a figure is refused, so Inbox's dialog can show it; nothing is saved then.
 */
export async function saveInitiativeUpdate(formData: FormData): Promise<{ error: string } | void> {
  const session = await requireApp("initiatives");
  const initiativeId = String(formData.get("initiativeId") ?? "");
  const rawPeriod = str(formData, "reportingPeriod");
  const period = rawPeriod && PERIOD_PATTERN.test(rawPeriod) ? rawPeriod : null;
  // The form always names its month. An update with none would skip the published-month lock and count as the SI's newest.
  if (!period) {
    await flash("Choose the month this update is for.", "error");
    redirect(str(formData, "returnTo") === "initiative" && initiativeId ? `/initiatives/${initiativeId}` : "/inbox");
  }
  const [initiative, review] = await Promise.all([
    prisma.initiative.findUnique({
      where: { id: initiativeId },
      select: { id: true, ownerUserId: true, teamLead: true, retiredAt: true },
    }),
    period ? prisma.reviewPeriod.findUnique({ where: { id: period }, select: { status: true } }) : null,
  ]);
  if (!initiative) redirect("/inbox");
  if (!canEdit(session.user.role) && !initiativeOwnerMatches(initiative, session.user)) redirect("/inbox");
  // A published review is final: its month takes no more updates, for anyone.
  if (review?.status === "PUBLISHED") redirect(str(formData, "returnTo") === "initiative" ? `/initiatives/${initiativeId}` : `/inbox?period=${period}`);
  // A retired SI takes updates only for months it was live in; a month that hasn't started, only once an admin started its review.
  const retired = retiredUpdateError(initiative.retiredAt, period, appNow()) ?? (period ? futureMonthError(period, { started: review !== null, admin: session.user.role === "admin" }) : null);
  if (retired) {
    await flash(retired, "error");
    redirect(str(formData, "returnTo") === "initiative" ? `/initiatives/${initiativeId}` : `/inbox${period ? `?period=${period}` : ""}`);
  }

  const fromSiPage = str(formData, "returnTo") === "initiative";
  const values = await planMonthlyValues(initiativeId, period, { pct: str(formData, "pct"), metrics: metricValues(formData) }, { pctRequired: true });
  if (!values.ok) {
    if (!fromSiPage) return { error: values.error };
    await flash(values.error, "error");
    redirect(`/initiatives/${initiativeId}`);
  }

  const status = parseStatus(str(formData, "status"));
  const created = await recordSiUpdate({
    initiativeId,
    status,
    // Bounded as the same update is over MCP (review-edits.ts addSiUpdate).
    update: str(formData, "update")?.slice(0, 10_000) ?? null,
    pathForward: str(formData, "pathForward")?.slice(0, 10_000) ?? null,
    reportingPeriod: period,
    updatedBy: session.user.name,
  });
  await audit(session.user.id, "CREATE", "InitiativeUpdate", created.id, { after: { initiativeId, status, reportingPeriod: created.reportingPeriod } });
  const saved = await saveMonthlyValues(session.user, period, values.readings);
  revalidateReview();
  if (!saved.ok) await flash(`The update was saved, but not all of its figures: ${saved.error}`, "error");
  // Inbox saves from a dialog, which closes itself; the SI page goes back to the SI.
  if (fromSiPage) {
    if (saved.ok) await flash("Status update saved");
    redirect(`/initiatives/${initiativeId}`);
  }
}

// Done/reopen from the review, Inbox and timeline: editors, the item's owner
// and the SI's lead. See lib/initiative-edits.ts.
export async function toggleActionItem(formData: FormData) {
  const session = await requireApp("initiatives");
  await setActionItemDone(session.user, String(formData.get("id") ?? ""), "toggle");
}

export async function toggleMilestone(formData: FormData) {
  const session = await requireApp("initiatives");
  await setMilestoneDone(session.user, String(formData.get("id") ?? ""), "toggle");
}

export async function createBelowLineProject(formData: FormData) {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) redirect("/below-the-line");
  const strategicAreaId = String(formData.get("strategicAreaId") ?? "");
  const name = str(formData, "name");
  if (!name) redirect("/below-the-line");
  const area = await prisma.strategicArea.findUnique({ where: { id: strategicAreaId }, select: { id: true, code: true } });
  if (!area) redirect("/below-the-line");
  const initiativeId = str(formData, "initiativeId");
  if (initiativeId) {
    const initiative = await prisma.initiative.findFirst({ where: { id: initiativeId, strategicAreaId }, select: { id: true } });
    if (!initiative) redirect("/below-the-line");
  }
  const rawStatus = String(formData.get("status") ?? "");
  const created = await prisma.belowLineProject.create({
    data: {
      strategicAreaId,
      name,
      description: str(formData, "description"),
      owner: str(formData, "owner"),
      team: str(formData, "team"),
      status: BELOW_LINE_STATUSES.includes(rawStatus as (typeof BELOW_LINE_STATUSES)[number]) ? rawStatus : "NOT_STARTED",
      dueAt: date(formData, "dueAt"),
      initiativeId,
      createdBy: session.user.id,
      updatedBy: session.user.id,
    },
  });
  await audit(session.user.id, "CREATE", "BelowLineProject", created.id, { after: { strategicAreaId, name, initiativeId } });
  revalidatePath("/below-the-line");
  redirect(`/below-the-line?area=${encodeURIComponent(area.code)}`);
}

// ---------------------------------------------------------------------------
// Review authoring (Strategy, admins only): the period and its so-whats
// ---------------------------------------------------------------------------

function periodId(formData: FormData, key = "periodId"): string | null {
  const id = str(formData, key);
  return id && PERIOD_PATTERN.test(id) ? id : null;
}

/** Start a review month as a draft (or open it when it already exists). */
export async function createReviewPeriod(formData: FormData) {
  const session = await requireAdmin();
  const id = periodId(formData, "period");
  if (!id) redirect("/");
  const existing = await prisma.reviewPeriod.findUnique({ where: { id }, select: { id: true } });
  if (!existing) {
    await prisma.reviewPeriod.create({ data: { id, preparedBy: session.user.name } });
    await audit(session.user.id, "CREATE", "ReviewPeriod", id, { after: { status: "DRAFT", preparedBy: session.user.name } });
    revalidateReview();
    await flash(`${periodLabel(id)} review started`);
  }
  redirect(`/review/${id}/edit`);
}

/**
 * Save the month's header fields and so-whats; with intent=publish, publish it
 * too. A published month is read-only until it is unpublished. So-whats are
 * replaced as a set for the scopes the active plan has (the summary and each
 * area), so rows for areas of another plan are left alone.
 */
export async function saveReview(formData: FormData) {
  const session = await requireAdmin();
  const id = periodId(formData);
  if (!id) redirect("/");
  const editPath = `/review/${id}/edit`;
  const existing = await prisma.reviewPeriod.findUnique({
    where: { id },
    include: { soWhats: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, headline: true } } },
  });
  if (existing?.status === "PUBLISHED") redirect(editPath);

  const plan = await getReviewPlan(id);
  // Summary, the financial bridge, and one scope per area of the active plan.
  const scopes = reviewSoWhatScopeList(plan.areas.map((a) => a.code));
  const soWhats = parseSoWhats(str(formData, "soWhats"), scopes);
  const publish = formData.get("intent") === "publish";
  const fields = {
    preparedBy: str(formData, "preparedBy"),
    meetingDate: parseIsoDay(str(formData, "meetingDate")),
    updatesDueDate: parseIsoDay(str(formData, "updatesDueDate")),
    dataAsOf: parseIsoDay(str(formData, "dataAsOf")),
    ...(publish ? { status: "PUBLISHED" as const, publishedAt: new Date(), publishedBy: session.user.name } : {}),
  };

  await prisma.$transaction([
    prisma.reviewPeriod.upsert({ where: { id }, create: { id, ...fields }, update: fields }),
    prisma.reviewSoWhat.deleteMany({ where: { periodId: id, scope: { in: scopes } } }),
    prisma.reviewSoWhat.createMany({ data: soWhats.map((s) => ({ periodId: id, ...s })) }),
  ]);
  const summary = (p: { status: string; preparedBy: string | null; meetingDate: Date | null; updatesDueDate: Date | null; dataAsOf: Date | null }) => ({
    status: p.status,
    preparedBy: p.preparedBy,
    meetingDate: isoDay(p.meetingDate),
    updatesDueDate: isoDay(p.updatesDueDate),
    dataAsOf: isoDay(p.dataAsOf),
  });
  await audit(session.user.id, existing ? "UPDATE" : "CREATE", "ReviewPeriod", id, {
    before: existing ? { ...summary(existing), soWhats: existing.soWhats } : undefined,
    after: { ...summary({ status: existing?.status ?? "DRAFT", ...fields }), soWhats: soWhats.map(({ scope, headline, tone }) => ({ scope, headline, tone })) },
  });
  // The published review's Markdown, for Ask (a snapshot failing never undoes the publish).
  if (publish) await snapshotPublishedReview(id, { id: session.user.id, name: session.user.name ?? null }).catch((e: unknown) => console.error("review snapshot failed", id, e instanceof Error ? e.message : e));
  revalidateReview();
  await flash(publish ? `${periodLabel(id)} review published` : "Review saved");
  redirect(publish ? `/review/${id}` : editPath);
}

/** Return a published month to draft, reopening it for edits and SI updates. */
export async function unpublishReview(formData: FormData) {
  const session = await requireAdmin();
  const id = periodId(formData);
  if (!id) redirect("/");
  const editPath = `/review/${id}/edit`;
  const existing = await prisma.reviewPeriod.findUnique({ where: { id }, select: { status: true, publishedAt: true, publishedBy: true } });
  if (existing?.status !== "PUBLISHED") redirect(editPath);
  await prisma.reviewPeriod.update({ where: { id }, data: { status: "DRAFT", publishedAt: null, publishedBy: null } });
  await withdrawReviewSnapshots(id);
  await audit(session.user.id, "UPDATE", "ReviewPeriod", id, { before: existing, after: { status: "DRAFT" } });
  revalidateReview();
  await flash(`${periodLabel(id)} review unpublished`);
  redirect(editPath);
}
