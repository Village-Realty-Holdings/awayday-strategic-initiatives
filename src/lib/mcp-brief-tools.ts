import { z } from "zod";
import { REVIEW_BRIEF_MAX_BYTES } from "@/lib/review-brief";
import { REVIEW_BRIEF_GUIDE } from "@/lib/review-brief-guide";
import { briefMetricCatalog } from "@/lib/review-brief-metrics";
import { describePlan } from "@/lib/review-brief-plan";
import { applyReviewBrief, lintBriefWithData, previewReviewBrief } from "@/lib/review-brief-apply";
import { defineTool, period, type Tool } from "@/lib/mcp-tool";
import { getMonthBrief, submitReviewBrief } from "@/lib/review-brief-submissions";
import { COMPARE_STATUSES, COMPARE_STATUS_LABEL, filterComparison } from "@/lib/review-brief-compare";
import { canonicalAppUrl } from "@/lib/app-url";
import { SOURCE_LIMITS, submitReviewSource } from "@/lib/review-submitted-sources";

// MCP tools for the review brief: read the format, look up metric keys, lint,
// preview and apply. Preview and apply are admin-only; apply needs the planHash
// of a preview, so nothing is written that the caller has not seen.

const briefText = z.string().min(1).max(REVIEW_BRIEF_MAX_BYTES).describe("The whole review brief, as Markdown text.");

export const BRIEF_TOOLS: Tool[] = [
  defineTool({
    name: "get_review_brief_format",
    title: "Review brief format",
    description: "How to write a review brief: the Markdown layout, sections, sources (link, SharePoint, R2 file, app reference), figure tables and the rules the linter checks.",
    access: "read",
    input: z.object({}),
    run: async () => ({ text: REVIEW_BRIEF_GUIDE }),
  }),

  defineTool({
    name: "list_review_metrics",
    title: "List metrics for a brief",
    description:
      "Every KPI definition with the key a brief's figure table uses, its kind (currency, percent, points, count, number) and area, plus the populations the app knows and which figures are already stored for the month.",
    access: "read",
    input: z.object({ period }),
    run: async (_actor, { period: id }) => {
      const { storedCount, ...data } = await briefMetricCatalog(id);
      return { text: `${data.metrics.length} metrics; ${storedCount} figures stored for ${id}.`, data };
    },
  }),

  defineTool({
    name: "lint_review_brief",
    title: "Lint a review brief",
    description: "Checks a review brief: its format, and against the app's data (areas, metric keys, units, populations, uploaded files, app references). Writes nothing.",
    access: "editor",
    input: z.object({ text: briefText }),
    run: async (_actor, { text }) => {
      const plan = await lintBriefWithData(text);
      const errors = plan.diagnostics.filter((d) => d.severity === "error").length;
      const data = { ok: plan.ok, diagnostics: plan.diagnostics };
      return { text: `${errors} error${errors === 1 ? "" : "s"}, ${plan.diagnostics.length - errors} warning${plan.diagnostics.length - errors === 1 ? "" : "s"}.`, data, isError: !plan.ok };
    },
  }),

  defineTool({
    name: "preview_review_brief",
    title: "Preview a review brief",
    description:
      "Shows exactly what applying a brief would change: details, each section's so-whats and sources, statuses, the source list, and every figure (new, revised, unchanged, or a conflict with a figure from another document). Returns the planHash apply_review_brief needs. Admins only. Writes nothing.",
    access: "admin",
    input: z.object({ text: briefText }),
    run: async (actor, { text }) => {
      const result = await previewReviewBrief(actor, text);
      if (!result.ok) return { text: result.error, isError: true };
      const { plan } = result;
      return {
        text: describePlan(plan),
        data: {
          ok: plan.ok,
          planHash: plan.planHash,
          empty: plan.empty,
          counts: plan.counts,
          diagnostics: plan.diagnostics,
          details: plan.details,
          sections: plan.sections.filter((s) => s.changed).map((s) => ({ scope: s.scope, before: s.before, after: s.after, sourcesBefore: s.citationsBefore, sourcesAfter: s.citationsAfter })),
          statuses: plan.statuses,
          sourcesChanged: plan.sources.changed,
          conflicts: plan.figures.filter((f) => f.action === "conflict").map((f) => ({ id: f.id, brief: f.text, stored: f.existing?.value, storedSource: f.existing?.source })),
        },
        isError: !plan.ok,
      };
    },
  }),

  defineTool({
    name: "apply_review_brief",
    title: "Apply a review brief",
    description:
      "Applies a brief exactly as previewed: pass the same text and the planHash from preview_review_brief. Conflicting figures are written only when their ids are listed in accept. Refuses if anything changed since the preview or the month is published. Every write is audited and old figures are kept as history. Admins only.",
    access: "admin",
    destructive: true,
    input: z.object({
      text: briefText,
      planHash: z.string().regex(/^[0-9a-f]{64}$/, "Use the planHash preview_review_brief returned."),
      accept: z.array(z.string().max(300)).max(1000).optional().describe("Conflict ids to write over figures from other documents."),
    }),
    run: async (actor, input) => {
      const result = await applyReviewBrief(actor, input);
      if (!result.ok) return { text: result.error, isError: true, data: result.plan ? { diagnostics: result.plan.diagnostics, planHash: result.plan.planHash } : undefined };
      const { plan } = result;
      return { text: plan.empty ? `Nothing to change for ${plan.period}.` : `Applied the ${plan.period} brief: ${plan.counts.create} new figures, ${plan.counts.revise} revised, ${plan.figures.filter((f) => f.action === "conflict").length} replaced; ${plan.sections.filter((s) => s.changed).length} sections updated.`, data: { counts: plan.counts } };
    },
  }),
  defineTool({
    name: "send_review_brief",
    title: "Send a review brief to the app",
    description:
      "Sends the month's review brief (Markdown, the same format as get_review_brief_format) into the app instead of making an artifact. The app lints it, keeps its sources (Admin › Review brief) and compares it with the review section by section. It changes nothing on the review: an admin applies a brief separately. Allowed only when an admin has turned on sending briefs (Admin › Review brief).",
    access: "editor",
    input: z.object({ text: briefText }),
    run: async (actor, { text }) => {
      const result = await submitReviewBrief(actor, text, "MCP");
      if (!result.ok) return { text: result.error, isError: true, data: result.diagnostics ? { diagnostics: result.diagnostics } : undefined };
      const link = `${canonicalAppUrl()}/admin/review-brief?period=${result.period}#sent`;
      return {
        text: `Sent the ${result.period} brief${result.warnings ? ` with ${result.warnings} warning${result.warnings === 1 ? "" : "s"}` : ""}. Sources and the comparison: ${link}`,
        data: { id: result.id, period: result.period, link, diagnostics: result.diagnostics },
      };
    },
  }),

  defineTool({
    name: "send_review_source",
    title: "Send a source to Resources",
    description:
      "Submits one source document for a month's review to Resources: the original file (base64; HTML, PowerPoint, PDF, Excel, Word, CSV, Markdown or text, up to 25 MB), its Markdown (required for Excel and Word, which the app cannot read itself; the app converts HTML, PowerPoint and PDF) and optionally the values it states as a review brief for the month (get_review_brief_format). Without values, an admin can have the app's Claude read them from the Markdown on Resources. A Resource spans months (one version per month): pass sourceId to add this month's version to one sent before. A file already stored (same bytes) is not stored again; the reply names the version that holds it. Nothing on the review changes: an admin accepts values per field. Admins only, and only when an admin has turned on sending briefs.",
    access: "admin",
    input: z.object({
      period,
      title: z.string().max(SOURCE_LIMITS.titleChars).optional().describe("What the source is, e.g. the document's title. Defaults to the HTML title or the file name."),
      sourceId: z.string().max(40).optional().describe("Add a version to this source (from an earlier send_review_source) instead of making a new one."),
      fileName: z.string().max(200).optional().describe("The original file's name with its extension, e.g. 'October results.html'. Required with fileBase64."),
      fileBase64: z.string().max(Math.ceil((SOURCE_LIMITS.fileBytes * 4) / 3) + 8).optional().describe("The original file, base64."),
      markdown: z.string().max(SOURCE_LIMITS.markdownChars).optional().describe("The document as Markdown (plain text)."),
      values: briefText.optional().describe("The values this source states, as a review brief for the month (same format as send_review_brief)."),
      note: z.string().max(SOURCE_LIMITS.noteChars).optional(),
    }),
    run: async (actor, input) => {
      const file = input.fileBase64 ? decodeBase64(input.fileBase64) : null;
      if (input.fileBase64 && !file) return { text: "fileBase64 must be base64.", isError: true };
      if (file && !input.fileName) return { text: "Give fileName (with its extension) with fileBase64.", isError: true };
      const result = await submitReviewSource(
        actor,
        { period: input.period, title: input.title, sourceId: input.sourceId, note: input.note, values: input.values, markdown: input.markdown, file: file ? { name: input.fileName!, bytes: file } : null },
        "MCP",
      );
      if (!result.ok) return { text: result.error, isError: true, data: result.diagnostics ? { diagnostics: result.diagnostics } : undefined };
      const link = `${canonicalAppUrl()}/resources?period=${result.period}`;
      const what = result.duplicate ? `That file is already stored as version ${result.version} (${result.period}); nothing new was stored.` : result.unchanged ? `Same content as version ${result.version}; no new version.` : `Saved as version ${result.version}.`;
      const md = result.markdownFrom === "none" ? ` No Markdown: ${result.problem ?? "send it with the file."}` : ` Markdown: ${result.markdownFrom === "client" ? "as sent" : "converted by the app"}.`;
      return { text: `${what}${md} ${link}`, data: { sourceId: result.sourceId, versionId: result.versionId, version: result.version, unchanged: result.unchanged, duplicate: result.duplicate, period: result.period, markdownFrom: result.markdownFrom, link, diagnostics: result.diagnostics } };
    },
  }),

  defineTool({
    name: "compare_review_brief",
    title: "Compare the brief with the review",
    description:
      "For a month's latest sent brief: each section, status and figure as the review shows it now next to the brief (matches, differs, only in the brief, only in the review), plus notes from the app's fixed data sources (imports and other documents) on each section. Filter by section, source (S1, or fixed:<source name>) and status.",
    access: "editor",
    input: z.object({
      period,
      section: z.string().max(200).optional(),
      source: z.string().max(300).optional(),
      status: z.enum(COMPARE_STATUSES).optional(),
    }),
    run: async (_actor, { period: id, section, source, status }) => {
      const month = await getMonthBrief(id);
      if (!month) return { text: `No brief has been sent for ${id}.`, isError: true };
      const { comparison } = month;
      const { rows, notes } = filterComparison(comparison, { section, source, status });
      const counts = COMPARE_STATUSES.map((s) => `${comparison.counts[s]} ${COMPARE_STATUS_LABEL[s].toLowerCase()}`).join(", ");
      return {
        text: `${id}: ${counts}. Showing ${rows.length} rows and ${notes.length} notes.`,
        data: { period: id, counts: comparison.counts, sections: comparison.sections, sources: comparison.sourceOptions, rows, notes },
      };
    },
  }),
];

/** Strict base64 → bytes, or null when it is not base64. */
function decodeBase64(s: string): Uint8Array | null {
  const clean = s.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) return null;
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
