import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { putAttachment, type Bucket } from "@/lib/storage";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { REVIEW_BRIEF_MAX_BYTES, type Diagnostic } from "@/lib/review-brief";
import { planReviewBrief } from "@/lib/review-brief-plan";
import { loadBriefState } from "@/lib/review-brief-state";
import { reviewSourceKey } from "@/lib/review-source-files";
import { getBriefSubmissionPolicy } from "@/lib/review-brief-submissions";
import { convertSource, sniffType, type SubmittedSourceKind } from "@/lib/source-markdown";
import type { Actor } from "@/lib/review-edits";

// Resources: the documents a month's review draws on, submitted through the
// MCP tool send_review_source, the Resources page or the AI chat. Admins only
// (Angel, 2026-11-30: uploads are admin work); over MCP the admin setting for
// sending briefs must also be on. A Resource spans months: each submission is a
// version for one month. The original file goes to R2 (ReviewSourceFile,
// downloaded only, never rendered) and is stored once: the SHA-256 of its bytes
// is unique across all Resources, so the same file again returns the version
// that holds it. The Markdown is kept as plain text, and the values it states as
// a review brief, linted against the app's data. Values come from the sender, or
// later from Claude reading the Markdown (review-source-extract.ts). Nothing on
// the review changes here: an admin accepts values per field.

export const SOURCE_LIMITS = { fileBytes: 25 * 1024 * 1024, markdownChars: 2 * 1024 * 1024, titleChars: 200, noteChars: 1000 } as const;

export type SubmitSourceInput = {
  period: unknown;
  title?: unknown;
  sourceId?: unknown;
  note?: unknown;
  /** The original document. */
  file?: { name: string; bytes: Uint8Array } | null;
  /** The sender's Markdown of it; wins over the app's own conversion. */
  markdown?: unknown;
  /** The values it states, as a review brief for the month. */
  values?: unknown;
};

export type SubmitSourceResult =
  | {
      ok: true;
      sourceId: string;
      versionId: string;
      version: number;
      unchanged: boolean;
      markdownFrom: string;
      problem: string | null;
      diagnostics: Diagnostic[];
      /** The version has Markdown but no values yet: Claude can read them from it. */
      needsValues: boolean;
      /** The same file was already stored: this is the version that holds it (possibly another Resource or month). */
      duplicate: boolean;
      /** The month the version's values are for. */
      period: string;
    }
  | { ok: false; error: string; status: number; diagnostics?: Diagnostic[] };

const plain = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max && !v.includes("\0") ? v.trim() : null);
const fail = (error: string, status = 400, diagnostics?: Diagnostic[]): SubmitSourceResult => ({ ok: false, error, status, diagnostics });

export async function submitReviewSource(actor: Actor, input: SubmitSourceInput, via: "MCP" | "APP", bucket?: Bucket): Promise<SubmitSourceResult> {
  if (actor.role !== "admin") return fail("Only admins can submit sources.", 403);
  if (via === "MCP" && (await getBriefSubmissionPolicy()) === "off") return fail("Sending to Resources over MCP is turned off. An admin can turn it on in Admin › Review brief.", 403);
  const period = typeof input.period === "string" && PERIOD_PATTERN.test(input.period) ? input.period : null;
  if (!period) return fail("Give the month as YYYY-MM.");
  if (!(await prisma.reviewPeriod.findUnique({ where: { id: period }, select: { id: true } }))) return fail(`There is no ${period} review yet.`, 404);

  const file = input.file ?? null;
  if (file) {
    if (file.bytes.length === 0) return fail("The file is empty.");
    if (file.bytes.length > SOURCE_LIMITS.fileBytes) return fail("The file is larger than 25 MB.", 413);
  }
  // The type comes from the file's content first, then its name.
  const type = file ? sniffType(file.name, file.bytes) : null;
  if (file && !type) return fail("That file type is not accepted. Send a PDF, HTML, PowerPoint, Excel, Word, CSV, Markdown or text file.");
  // One file is stored once: the same bytes again return the version that holds them.
  const fileHash = file ? createHash("sha256").update(file.bytes).digest("hex") : null;
  const holder = async () => (fileHash ? findByFileHash(fileHash) : null);
  const dup = await holder();
  if (dup) return { ok: true, ...dup, unchanged: true, problem: null, diagnostics: [], needsValues: false, duplicate: true };
  let markdown: string | null = null;
  if (input.markdown !== undefined && input.markdown !== null && input.markdown !== "") {
    markdown = plain(input.markdown, SOURCE_LIMITS.markdownChars);
    if (!markdown) return fail("The Markdown must be text under 2 MB.");
  }
  if (!file && !markdown) return fail("Send the file, its Markdown, or both.");
  const note = input.note == null || input.note === "" ? null : plain(input.note, SOURCE_LIMITS.noteChars);
  if (input.note && !note) return fail("The note must be plain text under 1,000 characters.");

  // Values: a review brief for this month, checked against the app's data.
  let values: string | null = null;
  let diagnostics: Diagnostic[] = [];
  if (input.values !== undefined && input.values !== null && input.values !== "") {
    values = plain(input.values, REVIEW_BRIEF_MAX_BYTES);
    if (!values) return fail("The values must be a review brief under 200 KB.");
    const plan = planReviewBrief(values, await loadBriefState(values));
    diagnostics = plan.diagnostics.filter((d) => d.rule !== "month-published");
    const errors = diagnostics.filter((d) => d.severity === "error");
    if (plan.period !== period) return fail(`The values are for ${plan.period ?? "no month"}, not ${period}.`, 400, diagnostics);
    if (errors.length) return fail(`The values have ${errors.length} error${errors.length === 1 ? "" : "s"}. Fix them and send again.`, 400, diagnostics);
  }

  // The app's own Markdown when the sender gave none.
  let markdownFrom = markdown ? "client" : "none";
  let problem: string | null = null;
  let derivedTitle: string | null = null;
  if (file && type) {
    const converted = await convertSource(type.kind, file.bytes);
    derivedTitle = converted.title;
    if (!markdown) {
      markdown = converted.markdown ? converted.markdown.slice(0, SOURCE_LIMITS.markdownChars) : null;
      markdownFrom = markdown ? "converted" : "none";
      problem = converted.problem;
    }
  }

  const kind: SubmittedSourceKind = type?.kind ?? "md";
  const fileName = (file?.name ?? `${period}-source.md`).slice(0, 200);
  const hash = createHash("sha256");
  hash.update(file ? file.bytes : new TextEncoder().encode(markdown ?? ""));
  hash.update("\0").update(markdown ?? "").update("\0").update(values ?? "");
  const contentHash = hash.digest("hex");

  // The Resource: the given one; otherwise, on the page, a file named like one
  // sent before (any month) is a new version of that Resource; otherwise a new
  // Resource, ranked last.
  let givenSourceId = input.sourceId;
  if ((givenSourceId === undefined || givenSourceId === null || givenSourceId === "") && via === "APP" && file) {
    const same = await prisma.reviewSourceVersion.findFirst({ where: { fileName, source: { kind: { not: CHAT_KIND } } }, orderBy: { createdAt: "desc" }, select: { sourceId: true } });
    givenSourceId = same?.sourceId;
  }
  let sourceId: string;
  if (givenSourceId !== undefined && givenSourceId !== null && givenSourceId !== "") {
    const existing = typeof givenSourceId === "string" ? await prisma.reviewSubmittedSource.findUnique({ where: { id: givenSourceId }, select: { id: true, kind: true } }) : null;
    if (!existing || existing.kind === CHAT_KIND) return fail("Unknown resource.", 404);
    sourceId = existing.id;
    // The same content again for the same month adds no version: re-running a source is safe.
    const latest = await prisma.reviewSourceVersion.findFirst({ where: { sourceId, periodId: period }, orderBy: { version: "desc" }, select: { id: true, version: true, contentHash: true, markdownFrom: true } });
    if (latest && latest.contentHash === contentHash) return { ok: true, sourceId, versionId: latest.id, version: latest.version, unchanged: true, markdownFrom: latest.markdownFrom, problem, diagnostics, needsValues: false, duplicate: false, period };
  } else {
    const title = plain(input.title, SOURCE_LIMITS.titleChars) ?? derivedTitle ?? fileName;
    const last = await prisma.reviewSubmittedSource.aggregate({ where: { kind: { not: CHAT_KIND } }, _max: { priority: true } });
    const created = await prisma.reviewSubmittedSource.create({ data: { title, kind, priority: (last._max.priority ?? 0) + 1, createdById: actor.id, createdBy: actor.name }, select: { id: true } });
    sourceId = created.id;
    await audit(actor.id, "CREATE", "ReviewSubmittedSource", sourceId, { after: { title, kind, via } });
  }

  // Files first (R2 is not transactional); a failed row leaves an orphan object, never a row without its file.
  const store = async (name: string, bytes: Uint8Array, contentType: string) => {
    const storageKey = reviewSourceKey(period, crypto.randomUUID(), name);
    await putAttachment(storageKey, new File([bytes as BlobPart], name, { type: contentType }), bucket);
    return { storageKey, filename: name.slice(0, 200), contentType, size: bytes.length };
  };
  const original = file && type ? await store(file.name, file.bytes, type.contentType) : null;

  let version: { id: string; version: number };
  try {
    version = await prisma.$transaction(async (tx) => {
    const last = await tx.reviewSourceVersion.findFirst({ where: { sourceId }, orderBy: { version: "desc" }, select: { version: true } });
    const originalRow = original ? await tx.reviewSourceFile.create({ data: { periodId: period, ...original, uploadedBy: actor.name }, select: { id: true } }) : null;
    return tx.reviewSourceVersion.create({
      data: {
        sourceId,
        version: (last?.version ?? 0) + 1,
        periodId: period,
        fileName,
        fileHash,
        originalFileId: originalRow?.id ?? null,
        markdown,
        markdownFrom,
        values,
        valuesFrom: values ? "sender" : null,
        valuesAt: values ? new Date() : null,
        contentHash,
        note,
        via,
        submittedById: actor.id,
        submittedBy: actor.name,
      },
      select: { id: true, version: true },
    });
  });
  } catch (e) {
    // Two uploads of the same file at once: the unique fileHash lets one in; the other gets the version that holds it.
    const raced = (e as { code?: string })?.code === "P2002" ? await holder() : null;
    if (raced) return { ok: true, ...raced, unchanged: true, problem: null, diagnostics: [], needsValues: false, duplicate: true };
    throw e;
  }
  await audit(actor.id, "CREATE", "ReviewSourceVersion", version.id, {
    after: { sourceId, version: version.version, fileName, markdownFrom, hasValues: values !== null, contentHash, via },
  });
  return { ok: true, sourceId, versionId: version.id, version: version.version, unchanged: false, markdownFrom, problem, diagnostics, needsValues: values === null && markdown !== null, duplicate: false, period };
}

/** The Resource kind that holds the AI chat's suggestions (never listed as a Resource). */
export const CHAT_KIND = "chat";

/** The version that holds a file, by the SHA-256 of its bytes. */
export async function findByFileHash(fileHash: string) {
  const v = await prisma.reviewSourceVersion.findUnique({ where: { fileHash }, select: { id: true, version: true, sourceId: true, periodId: true, markdownFrom: true } });
  return v ? { sourceId: v.sourceId, versionId: v.id, version: v.version, period: v.periodId, markdownFrom: v.markdownFrom } : null;
}

export type SourceVersionSummary = {
  id: string;
  version: number;
  periodId: string;
  fileName: string;
  originalFileId: string | null;
  valuesFrom: string | null;
  valuesError: string | null;
  markdownFrom: string;
  /** Whether it has Markdown, and values (who stated them is `valuesFrom`); the text itself is read with getSourceVersion. */
  hasMarkdown: boolean;
  hasValues: boolean;
  note: string | null;
  via: string;
  submittedBy: string | null;
  createdAt: Date;
};
export type SubmittedSourceSummary = { id: string; title: string; kind: string; priority: number; createdBy: string | null; createdAt: Date; versions: SourceVersionSummary[] };

// Without the Markdown and the values themselves: a list of every Resource's versions read megabytes of text only to say whether there was any.
const VERSION_SUMMARY = { id: true, version: true, periodId: true, fileName: true, originalFileId: true, markdownFrom: true, valuesFrom: true, valuesError: true, note: true, via: true, submittedBy: true, createdAt: true } as const;

/** Resources with a version for the month, by priority, each with that month's versions (newest first), without the Markdown text. All months when period is null. */
export async function listSubmittedSources(period: string | null): Promise<SubmittedSourceSummary[]> {
  const inMonth = period ? { periodId: period } : {};
  const rows = await prisma.reviewSubmittedSource.findMany({
    where: { kind: { not: CHAT_KIND }, ...(period ? { versions: { some: inMonth } } : {}) },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    take: 200,
    select: {
      id: true,
      title: true,
      kind: true,
      priority: true,
      createdBy: true,
      createdAt: true,
      versions: { where: inMonth, orderBy: { version: "desc" }, take: 50, select: VERSION_SUMMARY },
    },
  });
  return rows.map((s) => ({
    ...s,
    versions: s.versions.map((v) => ({ ...v, hasMarkdown: v.markdownFrom !== "none", hasValues: v.valuesFrom !== null })),
  }));
}

/** One version with its Markdown and values, for viewing and comparing. */
export async function getSourceVersion(id: string) {
  return prisma.reviewSourceVersion.findUnique({
    where: { id },
    select: {
      id: true,
      version: true,
      fileName: true,
      markdown: true,
      markdownFrom: true,
      values: true,
      originalFileId: true,
      valuesFrom: true,
      valuesError: true,
      valuesAt: true,
      submittedBy: true,
      createdAt: true,
      periodId: true,
      source: { select: { id: true, title: true, kind: true } },
    },
  });
}
