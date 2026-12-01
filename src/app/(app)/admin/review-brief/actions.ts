"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { str } from "@/lib/form";
import { requireSession } from "@/lib/session";
import { putAttachment } from "@/lib/storage";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { REVIEW_BRIEF_MAX_BYTES, formatDiagnostics } from "@/lib/review-brief";
import { applyReviewBrief, previewReviewBrief, type BriefResult } from "@/lib/review-brief-apply";
import { REVIEW_SOURCE_TYPES, reviewSourceKey, reviewSourceFileError } from "@/lib/review-source-files";
import { BRIEF_SUBMISSION_POLICIES, BRIEF_SUBMISSION_SETTING_KEY, parseBriefSubmissionPolicy, submitReviewBrief, type BriefSubmissionPolicy } from "@/lib/review-brief-submissions";
import { detachSource, setSourceLink } from "@/lib/review-source-attach";

const PAGE = "/admin/review-brief";

function actorOf(session: Awaited<ReturnType<typeof requireSession>>) {
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
}

/** Lints the brief and plans it against the stored month. Writes nothing. */
export async function previewBriefAction(text: string): Promise<BriefResult> {
  const session = await requireSession({ role: "admin" });
  if (typeof text !== "string" || text.length === 0) return { ok: false, error: "Paste or load a brief first." };
  if (text.length > REVIEW_BRIEF_MAX_BYTES) return { ok: false, error: "The brief is too large." };
  return previewReviewBrief(actorOf(session), text);
}

/** Applies the brief exactly as previewed; refuses if anything changed since. */
export async function applyBriefAction(input: { text: string; planHash: string; accept: string[] }): Promise<BriefResult> {
  const session = await requireSession({ role: "admin" });
  if (typeof input?.text !== "string" || typeof input.planHash !== "string" || !Array.isArray(input.accept)) return { ok: false, error: "Preview the brief again." };
  const accept = input.accept.filter((id): id is string => typeof id === "string").slice(0, 1000);
  // applyReviewBrief writes the audit entries (one per kind of change and one per figure).
  const result = await applyReviewBrief(actorOf(session), { text: input.text, planHash: input.planHash, accept });
  if (result.ok) revalidatePath(PAGE);
  return result;
}

/** Uploads a source document for a month to R2 (review-sources/…), so a brief can cite it as r2: <key>. */
export async function uploadReviewSourceAction(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const period = str(fd, "period") ?? "";
  const file = fd.get("file");
  if (!PERIOD_PATTERN.test(period)) redirect(`${PAGE}?error=period#files`);
  if (!(file instanceof File)) redirect(`${PAGE}?error=file#files`);
  const problem = reviewSourceFileError(file);
  if (problem) redirect(`${PAGE}?error=${problem}#files`);

  const id = crypto.randomUUID();
  const storageKey = reviewSourceKey(period, id, file.name);
  // The stored type comes from the allowlisted extension, never from the browser.
  const contentType = REVIEW_SOURCE_TYPES[file.name.toLowerCase().split(".").pop() ?? ""];
  await putAttachment(storageKey, new File([file], file.name, { type: contentType }));
  await prisma.reviewPeriod.upsert({ where: { id: period }, create: { id: period, preparedBy: session.user.name ?? null }, update: {} });
  const row = await prisma.reviewSourceFile.create({
    data: { periodId: period, storageKey, filename: file.name.slice(0, 200), contentType, size: file.size, uploadedBy: session.user.name ?? null },
  });
  await audit(session.user.id, "CREATE", "ReviewSourceFile", row.id, { after: { periodId: period, storageKey, filename: row.filename, size: file.size } });
  revalidatePath(PAGE);
  await flash(`Uploaded ${row.filename}. Cite it as r2: ${storageKey}`);
  redirect(`${PAGE}?period=${period}#files`);
}

/** Who may send briefs (and Resources) over MCP (or by pasting): off, admins, or editors and admins. */
export async function setBriefSubmissionPolicyAction(fd: FormData): Promise<void> {
  const session = await requireSession({ role: "admin" });
  const value = str(fd, "policy") ?? "";
  if (!(BRIEF_SUBMISSION_POLICIES as readonly string[]).includes(value)) redirect(`${PAGE}?error=policy#sending`);
  const next = value as BriefSubmissionPolicy;
  const before = await prisma.setting.findUnique({ where: { key: BRIEF_SUBMISSION_SETTING_KEY } });
  await prisma.setting.upsert({ where: { key: BRIEF_SUBMISSION_SETTING_KEY }, update: { value: next }, create: { key: BRIEF_SUBMISSION_SETTING_KEY, value: next } });
  await audit(session.user.id, before ? "UPDATE" : "CREATE", "Setting", BRIEF_SUBMISSION_SETTING_KEY, { before: parseBriefSubmissionPolicy(before?.value), after: next });
  revalidatePath(PAGE);
  revalidatePath("/resources");
  await flash("Saved who can send briefs");
  redirect(`${PAGE}#sending`);
}

// ---------------------------------------------------------------------------
// Sent briefs: paste a brief, and attach a link to one
// of its sources. Admins only.
// ---------------------------------------------------------------------------

export type SendBriefState = { error?: string; problems?: string } | null;

/** Pasting a brief: the same checks as send_review_brief over MCP. Changes nothing on the review. */
export async function sendBriefAction(_prev: SendBriefState, fd: FormData): Promise<SendBriefState> {
  const session = await requireSession({ role: "admin" });
  const text = fd.get("text");
  if (typeof text !== "string") return { error: "Paste a brief first." };
  const result = await submitReviewBrief(actorOf(session), text, "APP");
  if (!result.ok) return { error: result.error, problems: result.diagnostics ? formatDiagnostics(result.diagnostics.filter((d) => d.severity === "error"), "brief") : undefined };
  revalidatePath(PAGE);
  await flash(`Sent the ${result.period} brief`);
  redirect(`${PAGE}?period=${result.period}#sent`);
}

export type SourceAttachState = { error?: string; ok?: string } | null;

function revalidateSourcePages(period: string) {
  revalidatePath(PAGE);
  if (PERIOD_PATTERN.test(period)) revalidatePath(`/review/${period}`);
  revalidatePath("/");
}

/** Sets a SharePoint (or other https) link as a source's location. */
export async function setSourceLinkAction(_prev: SourceAttachState, fd: FormData): Promise<SourceAttachState> {
  const session = await requireSession({ role: "admin" });
  const result = await setSourceLink(actorOf(session), { period: fd.get("period"), key: fd.get("key"), url: fd.get("url") });
  if (!result.ok) return { error: result.error };
  revalidateSourcePages(String(fd.get("period")));
  return { ok: result.kind === "sharepoint" ? "SharePoint link saved." : "Link saved." };
}

/** Takes the file or link off a source (it becomes a note again). */
export async function detachSourceAction(_prev: SourceAttachState, fd: FormData): Promise<SourceAttachState> {
  const session = await requireSession({ role: "admin" });
  const result = await detachSource(actorOf(session), { period: fd.get("period"), key: fd.get("key") });
  if (!result.ok) return { error: result.error };
  revalidateSourcePages(String(fd.get("period")));
  return { ok: "Removed. The source is a note again." };
}
