import { htmlToMarkdown, htmlTitle } from "@/lib/html-markdown";
import { readPptx, type Slide } from "@/lib/pptx";

// A submitted source's Markdown, made on the server where the file type allows
// it (HTML, PowerPoint, PDF, Markdown, text, CSV), in code that runs on the
// Worker (PDF text through unpdf, a serverless build of pdf.js). Excel and Word
// need the Markdown from the sender (the MCP client reads those): the file is
// then kept with no Markdown.

export const SUBMITTED_SOURCE_KINDS = ["html", "pptx", "pdf", "xlsx", "docx", "csv", "md", "text"] as const;
export type SubmittedSourceKind = (typeof SUBMITTED_SOURCE_KINDS)[number];

// Extension → kind and the stored content type. HTML is stored as a download
// only (octet-stream) so no browser ever renders it from the app.
export const SUBMITTED_TYPES: Record<string, { kind: SubmittedSourceKind; contentType: string }> = {
  html: { kind: "html", contentType: "application/octet-stream" },
  htm: { kind: "html", contentType: "application/octet-stream" },
  pptx: { kind: "pptx", contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  pdf: { kind: "pdf", contentType: "application/pdf" },
  xlsx: { kind: "xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  docx: { kind: "docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  csv: { kind: "csv", contentType: "text/csv" },
  md: { kind: "md", contentType: "text/markdown" },
  txt: { kind: "text", contentType: "text/plain" },
};

export function submittedType(fileName: string) {
  const ext = fileName.includes(".") ? (fileName.toLowerCase().split(".").pop() ?? "") : "";
  return Object.hasOwn(SUBMITTED_TYPES, ext) ? SUBMITTED_TYPES[ext] : null;
}

const startsWith = (b: Uint8Array, sig: string) => sig.split("").every((c, i) => b[i] === c.charCodeAt(0));

/**
 * The file's type from its content, then its name: a PDF or HTML file is
 * recognised whatever it is called; a zip (Office) file or text takes its kind
 * from the extension. Null when neither says what it is.
 */
export function sniffType(fileName: string, bytes: Uint8Array) {
  if (startsWith(bytes, "%PDF-")) return SUBMITTED_TYPES.pdf;
  const head = new TextDecoder().decode(bytes.slice(0, 1024)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) return SUBMITTED_TYPES.html;
  const byName = submittedType(fileName);
  if (byName) {
    const zip = startsWith(bytes, "PK\u0003\u0004");
    const officeKind = byName.kind === "pptx" || byName.kind === "xlsx" || byName.kind === "docx";
    // An Office extension on a file that is not a zip (or the other way round) is not what it says.
    if (officeKind !== zip) return null;
    return byName;
  }
  return null;
}

/** PDF → Markdown: a heading per page and its text. */
async function pdfToMarkdown(bytes: Uint8Array): Promise<ConvertedSource> {
  const { getDocumentProxy, extractText, getMeta } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const [{ text }, meta] = await Promise.all([extractText(pdf, { mergePages: false }), getMeta(pdf).catch(() => null)]);
  const pages = (text as string[]).map((t, i) => `## Page ${i + 1}\n\n${t.replace(/([\\`*_[\]<>])/g, "\\$1").trim()}`);
  const markdown = pages.join("\n\n").trim();
  const title = typeof meta?.info?.Title === "string" && meta.info.Title.trim() ? meta.info.Title.trim().slice(0, 200) : null;
  return markdown.replace(/## Page \d+/g, "").trim()
    ? { markdown, title, problem: null }
    : { markdown: null, title, problem: "The PDF has no text layer (it may be a scan), so the app cannot read it." };
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** Slides → Markdown: a heading per slide, its text boxes top to bottom, its tables as tables. */
export function slidesToMarkdown(slides: Slide[]): string {
  const parts: string[] = [];
  for (const slide of slides) {
    parts.push(`## Slide ${slide.number}`);
    const shapes = [...slide.shapes].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const s of shapes) parts.push(s.paragraphs.map((p) => p.replace(/([\\`*_[\]<>])/g, "\\$1")).join("  \n"));
    for (const t of slide.tables) {
      const width = Math.max(...t.rows.map((r) => r.length));
      if (!width) continue;
      const line = (r: string[]) => `| ${[...r, ...Array(width - r.length).fill("")].map((c) => cell(c) || " ").join(" | ")} |`;
      parts.push([line(t.rows[0]), `|${Array(width).fill(" --- ").join("|")}|`, ...t.rows.slice(1).map(line)].join("\n"));
    }
  }
  return parts.join("\n\n");
}

export type ConvertedSource = { markdown: string | null; title: string | null; problem: string | null };

/** The file's Markdown when the server can make it; otherwise null with the reason. Never throws on bad input. */
export async function convertSource(kind: SubmittedSourceKind, bytes: Uint8Array): Promise<ConvertedSource> {
  try {
    if (kind === "html") {
      const html = new TextDecoder().decode(bytes);
      return { markdown: htmlToMarkdown(html).markdown, title: htmlTitle(html), problem: null };
    }
    if (kind === "pptx") return { markdown: slidesToMarkdown(await readPptx(bytes)), title: null, problem: null };
    if (kind === "pdf") return await pdfToMarkdown(bytes);
    if (kind === "md" || kind === "text") return { markdown: new TextDecoder().decode(bytes), title: null, problem: null };
    if (kind === "csv") return { markdown: "```csv\n" + new TextDecoder().decode(bytes).replace(/```/g, "'''") + "\n```", title: null, problem: null };
    return { markdown: null, title: null, problem: `The app cannot read ${kind.toUpperCase()} files itself; send the Markdown with the file.` };
  } catch (e) {
    return { markdown: null, title: null, problem: e instanceof Error ? e.message : "The file could not be read." };
  }
}
