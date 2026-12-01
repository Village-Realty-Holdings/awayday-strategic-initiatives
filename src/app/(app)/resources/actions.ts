"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { decideFields } from "@/lib/review-field-decisions";
import { loadResources, loadSourceDetail, type ResourcesData, type SourceDetail } from "@/lib/review-resources";
import { moveResource } from "@/lib/review-resource-priority";
import { findByFileHash, CHAT_KIND, SOURCE_LIMITS } from "@/lib/review-submitted-sources";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";

// Resources (the page and the review's Edit Mode): admins only. Every action
// asks the session guard for the admin role first.

function actorOf(session: Awaited<ReturnType<typeof requireSession>>) {
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "User", role: session.user.role };
}

function revalidateReview(period?: string) {
  revalidatePath("/resources");
  if (period && PERIOD_PATTERN.test(period)) revalidatePath(`/review/${period}`);
  revalidatePath("/");
}

export type ResourcesResult = { ok: true; data: ResourcesData } | { ok: false; error: string };

/** Every Resource by priority, with the month's fields. */
export async function loadResourcesAction(period: string): Promise<ResourcesResult> {
  await requireSession({ role: "admin" });
  if (typeof period !== "string" || !PERIOD_PATTERN.test(period)) return { ok: false, error: "Unknown month." };
  return { ok: true, data: await loadResources(period) };
}

export type SwitchResult = { ok: true; decided: number } | { ok: false; error: string };

/** Uses one version's value (or SI App's) for the given fields. Refused for a published month. */
export async function switchToSourceAction(period: string, versionId: string, fields: string[]): Promise<SwitchResult> {
  const session = await requireSession({ role: "admin" });
  if (typeof versionId !== "string" || !Array.isArray(fields) || fields.some((f) => typeof f !== "string")) return { ok: false, error: "Nothing to switch." };
  const result = await decideFields(actorOf(session), { period, picks: fields.slice(0, 2000).map((field) => ({ field, versionId })) });
  if (!result.ok) return { ok: false, error: result.error };
  revalidateReview(period);
  return { ok: true, decided: result.decided };
}

/** Accepts what priority proposes for the month (all of it, or the listed fields). Refused for a published month. */
export async function acceptPriorityAction(period: string, fields?: string[]): Promise<SwitchResult> {
  const session = await requireSession({ role: "admin" });
  if (fields !== undefined && (!Array.isArray(fields) || fields.some((f) => typeof f !== "string"))) return { ok: false, error: "Nothing to accept." };
  const result = await decideFields(actorOf(session), { period, acceptPriority: fields ? fields.slice(0, 2000) : true });
  if (!result.ok) return { ok: false, error: result.error };
  revalidateReview(period);
  return { ok: true, decided: result.decided };
}

/** Accepts every field only one source states (nothing chosen yet). Refused for a published month. */
export async function acceptSingleSourceAction(period: string): Promise<SwitchResult> {
  const session = await requireSession({ role: "admin" });
  const result = await decideFields(actorOf(session), { period, acceptSingle: true });
  if (!result.ok) return { ok: false, error: result.error };
  revalidateReview(period);
  return { ok: true, decided: result.decided };
}

export type SourceDetailResult = { ok: true; detail: SourceDetail } | { ok: false; error: string };

/** A Resource's versions (all months) and newest Markdown, for its dialog. */
export async function loadSourceDetailAction(sourceId: string): Promise<SourceDetailResult> {
  await requireSession({ role: "admin" });
  if (typeof sourceId !== "string" || !sourceId) return { ok: false, error: "Unknown resource." };
  const detail = await loadSourceDetail(sourceId);
  return detail ? { ok: true, detail } : { ok: false, error: "Unknown resource." };
}

/** Renames a Resource. Plain text; audited. */
export async function renameSourceAction(sourceId: string, title: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession({ role: "admin" });
  const clean = typeof title === "string" ? title.trim() : "";
  if (!clean || clean.length > SOURCE_LIMITS.titleChars || clean.includes("\0")) return { ok: false, error: `The title must be text up to ${SOURCE_LIMITS.titleChars} characters.` };
  const before = typeof sourceId === "string" ? await prisma.reviewSubmittedSource.findUnique({ where: { id: sourceId }, select: { title: true, kind: true } }) : null;
  if (!before || before.kind === CHAT_KIND) return { ok: false, error: "Unknown resource." };
  await prisma.reviewSubmittedSource.update({ where: { id: sourceId }, data: { title: clean } });
  await audit(session.user.id, "UPDATE", "ReviewSubmittedSource", sourceId, { before: { title: before.title }, after: { title: clean } });
  revalidateReview();
  return { ok: true };
}

/** Moves a Resource (or SI App) one place up or down the priority list. */
export async function moveResourceAction(id: string, direction: "up" | "down"): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession({ role: "admin" });
  const result = await moveResource(actorOf(session), id, direction);
  if (!result.ok) return { ok: false, error: result.error };
  revalidateReview();
  return { ok: true };
}

export type FileMatch = { title: string; version: number; period: string; sourceId: string; versionId: string } | null;

/** Whether a file (by the SHA-256 of its bytes, computed in the browser) is already a Resource, before uploading it. */
export async function findFileAction(sha256: string): Promise<FileMatch> {
  await requireSession({ role: "admin" });
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  const hit = await findByFileHash(sha256);
  if (!hit) return null;
  const source = await prisma.reviewSubmittedSource.findUnique({ where: { id: hit.sourceId }, select: { title: true } });
  return { title: source?.title ?? "a resource", version: hit.version, period: hit.period, sourceId: hit.sourceId, versionId: hit.versionId };
}
