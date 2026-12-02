import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { canEdit } from "@/lib/roles";
import { lintReviewBrief, REVIEW_BRIEF_MAX_BYTES, type BriefSource, type Diagnostic } from "@/lib/review-brief";
import { planReviewBrief } from "@/lib/review-brief-plan";
import { loadBriefState } from "@/lib/review-brief-state";
import { compareReviewBrief, type BriefComparison } from "@/lib/review-brief-compare";
import { PERIOD_PATTERN, futureMonthError } from "@/lib/review-model";
import type { Actor } from "@/lib/review-edits";

// Briefs sent in over MCP (or pasted on Admin › Review brief). Sending stores the brief for
// the month's source list and the comparison; it changes nothing on the review.
// Who may send is an admin setting: admins until an admin changes it (decided 2026-12-01).

export const BRIEF_SUBMISSION_SETTING_KEY = "review.briefSubmission";
export const BRIEF_SUBMISSION_POLICIES = ["off", "admins", "editors"] as const;
export type BriefSubmissionPolicy = (typeof BRIEF_SUBMISSION_POLICIES)[number];
export const DEFAULT_BRIEF_SUBMISSION_POLICY: BriefSubmissionPolicy = "admins";
export const BRIEF_SUBMISSION_POLICY_LABEL: Record<BriefSubmissionPolicy, string> = {
  off: "Off",
  admins: "Admins",
  editors: "Editors and admins",
};

export function parseBriefSubmissionPolicy(value: string | null | undefined): BriefSubmissionPolicy {
  return (BRIEF_SUBMISSION_POLICIES as readonly string[]).includes(value ?? "") ? (value as BriefSubmissionPolicy) : DEFAULT_BRIEF_SUBMISSION_POLICY;
}

export function canSubmitBrief(policy: BriefSubmissionPolicy, role: string | null | undefined): boolean {
  if (policy === "admins") return role === "admin";
  if (policy === "editors") return canEdit(role);
  return false;
}

export async function getBriefSubmissionPolicy(): Promise<BriefSubmissionPolicy> {
  const row = await prisma.setting.findUnique({ where: { key: BRIEF_SUBMISSION_SETTING_KEY } });
  return parseBriefSubmissionPolicy(row?.value);
}

export type SubmitResult =
  | { ok: true; id: string; period: string; warnings: number; diagnostics: Diagnostic[] }
  | { ok: false; error: string; diagnostics?: Diagnostic[] };

/**
 * Lints a brief against the app's data and, if it has no errors, stores it as the
 * month's latest brief. A published month can still receive one: it is only
 * compared, never applied from here.
 */
export async function submitReviewBrief(actor: Actor, text: string, via: "MCP" | "APP"): Promise<SubmitResult> {
  const policy = await getBriefSubmissionPolicy();
  if (!canSubmitBrief(policy, actor.role)) {
    return { ok: false, error: policy === "off" ? "Sending briefs is turned off. An admin can turn it on in Admin › Review brief." : "Your role cannot send briefs. An admin can change who may in Admin › Review brief." };
  }
  if (typeof text !== "string" || !text.trim()) return { ok: false, error: "The brief is empty." };
  if (text.length > REVIEW_BRIEF_MAX_BYTES) return { ok: false, error: "The brief is too large." };
  const state = await loadBriefState(text);
  const plan = planReviewBrief(text, state);
  const diagnostics = plan.diagnostics.filter((d) => d.rule !== "month-published");
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0 || !plan.period) return { ok: false, error: `The brief has ${errors.length || 1} error${errors.length === 1 ? "" : "s"}. Fix them and send it again.`, diagnostics };

  const period = plan.period;
  // Sending a brief stores its month's review: a month that hasn't started is an admin's to start (see futureMonthError).
  const started = (await prisma.reviewPeriod.findUnique({ where: { id: period }, select: { id: true } })) !== null;
  const early = futureMonthError(period, { started, admin: actor.role === "admin" });
  if (early) return { ok: false, error: early };
  const contentHash = createHash("sha256").update(text).digest("hex");
  await prisma.reviewPeriod.upsert({ where: { id: period }, create: { id: period, preparedBy: actor.name }, update: {} });
  const row = await prisma.reviewBriefSubmission.create({
    data: { periodId: period, text, contentHash, warnings: diagnostics.length, via, submittedById: actor.id, submittedBy: actor.name },
    select: { id: true },
  });
  await audit(actor.id, "CREATE", "ReviewBriefSubmission", row.id, { after: { periodId: period, contentHash, via, warnings: diagnostics.length } });
  return { ok: true, id: row.id, period, warnings: diagnostics.length, diagnostics };
}

export type SubmissionSummary = { id: string; periodId: string; submittedBy: string | null; via: string; warnings: number; createdAt: Date };

/** The newest brief of each month that has one, newest month first. */
export async function listLatestSubmissions(limit = 24): Promise<SubmissionSummary[]> {
  const latest = await prisma.reviewBriefSubmission.groupBy({ by: ["periodId"], _max: { createdAt: true }, orderBy: { periodId: "desc" }, take: limit });
  if (latest.length === 0) return [];
  return prisma.reviewBriefSubmission.findMany({
    where: { OR: latest.map((l) => ({ periodId: l.periodId, createdAt: l._max.createdAt ?? undefined })) },
    select: { id: true, periodId: true, submittedBy: true, via: true, warnings: true, createdAt: true },
    orderBy: { periodId: "desc" },
  });
}

export type MonthBrief = {
  submission: SubmissionSummary;
  sources: BriefSource[];
  comparison: BriefComparison;
};

/** The month's newest brief, its sources, and how it compares with the review today. */
export async function getMonthBrief(period: string): Promise<MonthBrief | null> {
  if (!PERIOD_PATTERN.test(period)) return null;
  const row = await prisma.reviewBriefSubmission.findFirst({
    where: { periodId: period },
    orderBy: { createdAt: "desc" },
    select: { id: true, periodId: true, submittedBy: true, via: true, warnings: true, createdAt: true, text: true },
  });
  if (!row) return null;
  const { brief } = lintReviewBrief(row.text);
  const state = await loadBriefState(row.text);
  if (!state) return null;
  const plan = planReviewBrief(row.text, state);
  const { text: _text, ...submission } = row;
  void _text;
  return { submission, sources: brief.sources ?? [], comparison: compareReviewBrief(brief, state, plan) };
}
