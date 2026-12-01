import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { putAttachment, type Bucket } from "@/lib/storage";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { REVIEW_SOURCE_TYPES, reviewSourceFileError, reviewSourceKey, type ReviewSourceFileProblem } from "@/lib/review-source-files";
import type { Actor } from "@/lib/review-edits";
import { isAttachedKind } from "@/lib/review-source-kinds";

// Attaching the real document to one of a month's review sources (S1, S2, …):
// an uploaded file (R2, review-sources/<period>/…) or a SharePoint / https link.
// Admins only (Angel, 2026-11-30): uploads and links are admin work. Only the
// source's location changes; its key, title, order and what it covers stay as
// the brief wrote them, and re-applying the same brief keeps the attachment
// (see planReviewBrief).

export type AttachResult = { ok: true; kind: string; location: string; filename?: string } | { ok: false; error: string; status: number };

const KEY_PATTERN = /^S\d{1,3}$/;

const FILE_ERROR: Record<ReviewSourceFileProblem, string> = {
  empty: "The file is empty.",
  size: "The file is larger than 25 MB.",
  type: "That file type is not allowed. Use PDF, Excel, PowerPoint, Word, CSV, text or an image.",
};

async function findSource(period: string, key: string) {
  return prisma.reviewSource.findUnique({ where: { periodId_key: { periodId: period, key } }, select: { id: true, key: true, title: true, kind: true, location: true } });
}

function checkInput(actor: Actor, period: unknown, key: unknown): { ok: false; error: string; status: number } | { ok: true; period: string; key: string } {
  if (actor.role !== "admin") return { ok: false, error: "Only admins can attach source files.", status: 403 };
  if (typeof period !== "string" || !PERIOD_PATTERN.test(period)) return { ok: false, error: "Unknown month.", status: 400 };
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) return { ok: false, error: "Unknown source.", status: 400 };
  return { ok: true, period, key };
}

const NOT_ON_REVIEW = "This source is not on the review yet. An admin applies the brief first (Admin › Review brief); then files can be attached.";

/** Uploads a file to R2 and makes it the source's location. */
export async function attachSourceFile(actor: Actor, input: { period: unknown; key: unknown; file: unknown }, bucket?: Bucket): Promise<AttachResult> {
  const checked = checkInput(actor, input.period, input.key);
  if (!checked.ok) return checked;
  const { period, key } = checked;
  const file = input.file;
  if (!(file instanceof File)) return { ok: false, error: "Choose a file.", status: 400 };
  const problem = reviewSourceFileError(file);
  if (problem) return { ok: false, error: FILE_ERROR[problem], status: problem === "size" ? 413 : 400 };
  const source = await findSource(period, key);
  if (!source) return { ok: false, error: NOT_ON_REVIEW, status: 409 };

  const storageKey = reviewSourceKey(period, crypto.randomUUID(), file.name);
  // The stored type comes from the allowlisted extension, never from the browser.
  const contentType = REVIEW_SOURCE_TYPES[file.name.toLowerCase().split(".").pop() ?? ""];
  await putAttachment(storageKey, new File([file], file.name, { type: contentType }), bucket);
  const filename = file.name.slice(0, 200);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.reviewSourceFile.create({ data: { periodId: period, storageKey, filename, contentType, size: file.size, uploadedBy: actor.name }, select: { id: true } });
    await tx.reviewSource.update({ where: { id: source.id }, data: { kind: "r2", location: storageKey } });
    return created;
  });
  await audit(actor.id, "CREATE", "ReviewSourceFile", row.id, { after: { periodId: period, storageKey, filename, size: file.size, source: key } });
  await audit(actor.id, "UPDATE", "ReviewSource", source.id, { before: { kind: source.kind, location: source.location }, after: { kind: "r2", location: storageKey } });
  return { ok: true, kind: "r2", location: storageKey, filename };
}

/** "https://…sharepoint.com/…" → sharepoint, any other https URL → link. Anything else is refused. */
export function parseSourceLink(value: unknown): { kind: "sharepoint" | "link"; location: string } | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return { kind: /(^|\.)sharepoint\.com$/i.test(url.hostname) ? "sharepoint" : "link", location: url.toString() };
}

/** Sets a SharePoint (or other https) link as the source's location. */
export async function setSourceLink(actor: Actor, input: { period: unknown; key: unknown; url: unknown }): Promise<AttachResult> {
  const checked = checkInput(actor, input.period, input.key);
  if (!checked.ok) return checked;
  const link = parseSourceLink(input.url);
  if (!link) return { ok: false, error: "Paste a full https:// link, for example a SharePoint file link.", status: 400 };
  const source = await findSource(checked.period, checked.key);
  if (!source) return { ok: false, error: NOT_ON_REVIEW, status: 409 };
  await prisma.reviewSource.update({ where: { id: source.id }, data: link });
  await audit(actor.id, "UPDATE", "ReviewSource", source.id, { before: { kind: source.kind, location: source.location }, after: link });
  return { ok: true, ...link };
}

/** Takes the file or link off a source; it becomes a note again. An uploaded file stays stored (and listed) for the month. */
export async function detachSource(actor: Actor, input: { period: unknown; key: unknown }): Promise<AttachResult> {
  const checked = checkInput(actor, input.period, input.key);
  if (!checked.ok) return checked;
  const source = await findSource(checked.period, checked.key);
  if (!source) return { ok: false, error: NOT_ON_REVIEW, status: 409 };
  if (!isAttachedKind(source.kind)) return { ok: true, kind: source.kind, location: source.location ?? "" };
  await prisma.reviewSource.update({ where: { id: source.id }, data: { kind: "note", location: null } });
  await audit(actor.id, "UPDATE", "ReviewSource", source.id, { before: { kind: source.kind, location: source.location }, after: { kind: "note", location: null } });
  return { ok: true, kind: "note", location: "" };
}
