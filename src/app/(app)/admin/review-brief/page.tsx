import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { REVIEW_SOURCE_MAX_BYTES, REVIEW_SOURCE_TYPES } from "@/lib/review-source-files";
import { BriefWorkbench } from "./brief-workbench";
import { SentBrief } from "./sent-brief";
import { setBriefSubmissionPolicyAction, uploadReviewSourceAction } from "./actions";
import { NativeSelect } from "@/components/ui/native-select";
import { BRIEF_SUBMISSION_POLICIES, BRIEF_SUBMISSION_POLICY_LABEL, getBriefSubmissionPolicy } from "@/lib/review-brief-submissions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review brief — Awayday" };

const SECTION = "scroll-mt-24 rounded-xl border border-border bg-surface p-5";
const ERRORS: Record<string, string> = {
  period: "Choose a month written YYYY-MM.",
  file: "Choose a file to upload.",
  empty: "That file is empty.",
  size: `Files can be up to ${REVIEW_SOURCE_MAX_BYTES / 1024 / 1024} MB.`,
  type: `Upload one of: ${Object.keys(REVIEW_SOURCE_TYPES).join(", ")}.`,
  policy: "Choose one of the listed options.",
};

export default async function ReviewBriefPage({ searchParams }: { searchParams: Promise<{ error?: string; period?: string }> }) {
  await requireAdmin();
  const { error, period: requested } = await searchParams;
  const policy = await getBriefSubmissionPolicy();
  const files = await prisma.reviewSourceFile.findMany({ orderBy: [{ periodId: "desc" }, { createdAt: "desc" }], take: 200, select: { id: true, periodId: true, storageKey: true, filename: true, size: true, createdAt: true } });
  const defaultPeriod = requested && PERIOD_PATTERN.test(requested) ? requested : (files[0]?.periodId ?? "");

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">Review brief</h1>
        <p className="mt-1 text-sm text-ink-muted">
          A month&apos;s review as one Markdown file: reading notes, summary, financials, each pillar&apos;s status, so-whats and figures, data notes, and the
          sources behind each section. Check it to see exactly what would change, then apply it. Claude can do the same through the MCP tools
          (get_review_brief_format, lint_review_brief, preview_review_brief, apply_review_brief). Offline: <code>npm run brief:lint -- file.md</code>.
        </p>
        {error && ERRORS[error] && <p className="mt-4 rounded-lg border border-risk/40 bg-risk-soft px-3.5 py-2.5 text-sm text-ink">{ERRORS[error]}</p>}
      </div>

      <section id="sending" className={SECTION}>
        <h2 className="text-sm font-semibold text-ink">Sending briefs over MCP</h2>
        <p className="mt-1 text-note text-ink-muted">
          Lets Claude send a month&apos;s brief into the app with the MCP tool <code>send_review_brief</code>, instead of making an artifact. A sent brief
          appears under <a className="text-navy-deep underline" href="#sent">Sent briefs</a> below (its sources and the comparison with the review) and changes
          nothing on the review until an admin applies it. Documents themselves go to <a className="text-navy-deep underline" href="/resources">Resources</a>.
        </p>
        <form action={setBriefSubmissionPolicyAction} className="mt-4 flex flex-wrap items-end gap-3">
          <Label className="flex flex-col gap-1.5">
            Who can send briefs
            <NativeSelect name="policy" defaultValue={policy} size="sm">
              {BRIEF_SUBMISSION_POLICIES.map((p) => (
                <option key={p} value={p}>
                  {BRIEF_SUBMISSION_POLICY_LABEL[p]}
                </option>
              ))}
            </NativeSelect>
          </Label>
          <SubmitButton size="sm">Save</SubmitButton>
        </form>
      </section>

      <section id="brief" className={SECTION}>
        <h2 className="text-sm font-semibold text-ink">Check and apply a brief</h2>
        <p className="mt-1 mb-4 text-note text-ink-muted">
          Sections in the brief replace those sections; sections left out stay as they are. Published months cannot be changed. A figure that would replace
          one loaded from another document is applied only when you tick it.
        </p>
        <BriefWorkbench />
      </section>

      <SentBrief requested={requested && PERIOD_PATTERN.test(requested) ? requested : null} />

      <section id="files" className={SECTION}>
        <h2 className="text-sm font-semibold text-ink">Source files</h2>
        <p className="mt-1 text-note text-ink-muted">
          Upload a source document for a month and cite it in the brief as <code>r2: &lt;key&gt;</code>. Files are stored privately and always download, never
          open in the page. Links (https) and SharePoint links need no upload.
        </p>
        <form action={uploadReviewSourceAction} className="mt-4 flex flex-wrap items-end gap-3">
          <Label className="flex flex-col gap-1.5">
            Month
            <Input name="period" defaultValue={defaultPeriod} placeholder="2026-10" pattern="\d{4}-(0[1-9]|1[0-2])" required className="w-28" />
          </Label>
          <Label className="flex flex-col gap-1.5">
            File
            <Input name="file" type="file" required accept={Object.keys(REVIEW_SOURCE_TYPES).map((e) => `.${e}`).join(",")} />
          </Label>
          <SubmitButton size="sm">Upload</SubmitButton>
        </form>
        {files.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[36rem] border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-left text-ink-faint">
                  <th className="px-2 py-1 font-medium">Month</th>
                  <th className="px-2 py-1 font-medium">File</th>
                  <th className="px-2 py-1 font-medium">Cite as</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.id} className="border-t border-border/60 text-ink-muted">
                    <td className="px-2 py-1">{f.periodId}</td>
                    <td className="px-2 py-1">
                      <a className="text-ink underline" href={`/api/review-sources/${f.id}`}>
                        {f.filename}
                      </a>
                    </td>
                    <td className="px-2 py-1">
                      <code>r2: {f.storageKey}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
