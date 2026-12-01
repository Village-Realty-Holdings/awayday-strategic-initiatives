import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { loadReviewDoc } from "@/lib/review-doc";
import { reviewMarkdown } from "@/lib/review-markdown";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { getReviewPlan, type ReviewPlan } from "@/lib/review-data";

// Published reviews as Markdown, for Ask. Publishing saves the review's Markdown
// (plain text) as a snapshot; unpublishing withdraws it; republishing saves a new
// one. Only published months are ever returned: drafts never reach Ask through
// here. A month published before snapshots existed is rendered on demand (a
// published month is final, so that is the text it was published with, give or
// take later changes to how the app renders a review).

const plain = (s: string | null | undefined, max = 400) => (s ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The strategy house, each pillar's measure and the SIs behind it, as the review page shows them (plain text). Pure. */
export function planMarkdown(plan: ReviewPlan): string {
  const out: string[] = ["## Strategy house and pillars", ""];
  if (plan.mission) out.push(`Mission: ${plain(plan.mission)}`);
  if (plan.goal) out.push(`Goal: ${plain(plan.goal)}`);
  out.push("");
  for (const a of plan.areas) {
    out.push(`### ${a.number ? `${a.number} · ` : ""}${plain(a.name)} (${a.kind === "ENABLER" ? "enabler" : "pillar"})`);
    if (a.goal) out.push(`Goal: ${plain(a.goal)}`);
    if (a.ownerLine) out.push(`Owners: ${plain(a.ownerLine)}`);
    const m = a.measure;
    if (m) out.push(`Measure: ${plain(m.name)}: ${m.value ?? "no value"}${m.target ? ` (target ${plain(m.target)})` : ""}; status ${plain(m.approvedStatus) || m.rag}`);
    for (const si of a.sis.slice(0, 20)) {
      const bits = [si.lead && `lead ${plain(si.lead, 80)}`, si.status && `status ${si.status}`, si.kpi && `KPI ${plain(si.kpi, 160)}`, si.latestProgress && `progress: ${plain(si.latestProgress)}`, si.whatNext && `next: ${plain(si.whatNext)}`].filter(Boolean);
      out.push(`- ${si.code} ${plain(si.name, 120)}${bits.length ? ` (${bits.join("; ")})` : ""}`);
    }
    out.push("");
  }
  return out.join("\n");
}

/** The month's review as text for Ask: its so-whats, statuses and figures, then the pillars and SIs. */
export async function reviewTextForAsk(period: string): Promise<string> {
  const [doc, plan] = await Promise.all([loadReviewDoc(period), getReviewPlan(period)]);
  return `${reviewMarkdown(doc)}\n${planMarkdown(plan)}`;
}

export type PublishedReview = { period: string; markdown: string; publishedAt: string | null; publishedBy: string | null; snapshot: boolean };

/** Saves the month's review as published Markdown. Call after the month is marked published. */
export async function snapshotPublishedReview(period: string, actor: { id: string; name: string | null }): Promise<string> {
  const markdown = await reviewTextForAsk(period);
  const row = await prisma.reviewSnapshot.create({
    data: { periodId: period, markdown, contentHash: createHash("sha256").update(markdown).digest("hex"), publishedAt: new Date(), publishedById: actor.id, publishedBy: actor.name },
    select: { id: true },
  });
  return row.id;
}

/** Unpublishing: the month's snapshots stop being used. */
export async function withdrawReviewSnapshots(period: string): Promise<void> {
  await prisma.reviewSnapshot.updateMany({ where: { periodId: period, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
}

/** Published months, newest first. */
export async function publishedPeriods(limit = 36): Promise<{ id: string; publishedAt: Date | null }[]> {
  return prisma.reviewPeriod.findMany({ where: { status: "PUBLISHED" }, orderBy: { id: "desc" }, take: limit, select: { id: true, publishedAt: true } });
}

/** One published month's review as Markdown, or null when the month is not published. */
export async function getPublishedReview(period: string): Promise<PublishedReview | null> {
  if (!PERIOD_PATTERN.test(period)) return null;
  const p = await prisma.reviewPeriod.findUnique({ where: { id: period }, select: { status: true, publishedAt: true, publishedBy: true } });
  if (p?.status !== "PUBLISHED") return null;
  const snap = await prisma.reviewSnapshot.findFirst({ where: { periodId: period, withdrawnAt: null }, orderBy: { publishedAt: "desc" }, select: { markdown: true, publishedAt: true, publishedBy: true } });
  if (snap) return { period, markdown: snap.markdown, publishedAt: snap.publishedAt.toISOString(), publishedBy: snap.publishedBy, snapshot: true };
  return { period, markdown: await reviewTextForAsk(period), publishedAt: p.publishedAt?.toISOString() ?? null, publishedBy: p.publishedBy, snapshot: false };
}

/** The newest published month's review, or null when nothing is published. */
export async function latestPublishedReview(): Promise<PublishedReview | null> {
  const [newest] = await publishedPeriods(1);
  return newest ? getPublishedReview(newest.id) : null;
}
