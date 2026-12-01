import { R2_SOURCE_PREFIX } from "@/lib/review-brief";

// Source documents uploaded for a month's review. They are stored in the
// ATTACHMENTS bucket under review-sources/<period>/ and always downloaded, never
// shown inline, through /api/review-sources/<id>.

export const REVIEW_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

// Documents a review cites: PDFs, Office files, CSV/text and images. No HTML,
// SVG or scripts, which could run if a browser ever rendered them.
export const REVIEW_SOURCE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  xls: "application/vnd.ms-excel",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  csv: "text/csv",
  txt: "text/plain",
  md: "text/markdown",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

export type ReviewSourceFileProblem = "empty" | "size" | "type";

export function reviewSourceFileError(file: Pick<File, "name" | "size">): ReviewSourceFileProblem | null {
  if (file.size === 0) return "empty";
  if (file.size > REVIEW_SOURCE_MAX_BYTES) return "size";
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  if (!Object.hasOwn(REVIEW_SOURCE_TYPES, extension) || !file.name.includes(".")) return "type";
  return null;
}

/** review-sources/<period>/<id>-<safe file name>: no path separators or odd characters from the upload. */
export function reviewSourceKey(period: string, id: string, filename: string): string {
  const safe = filename
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 80) || "file";
  return `${R2_SOURCE_PREFIX}${period}/${id}-${safe}`;
}
