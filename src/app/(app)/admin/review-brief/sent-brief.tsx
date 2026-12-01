import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { periodLabel } from "@/lib/review-model";
import { sourceHref } from "@/lib/review-data";
import { getMonthBrief, listLatestSubmissions } from "@/lib/review-brief-submissions";
import { isAttachedKind } from "@/lib/review-source-kinds";
import { BriefComparisonView } from "@/components/review/brief-comparison";
import { SourceBadge } from "@/components/review/source-badge";
import { SendBriefForm } from "./send-brief-form";
import { SourceAttach } from "./source-attach";

// The month's sent brief (over MCP or pasted here): its references, and each
// section next to what the review shows now. Sending changes nothing on the
// review; a brief is applied with the workbench above.

const KIND_LABEL: Record<string, string> = { link: "Link", sharepoint: "SharePoint", r2: "Uploaded file", app: "App import", note: "Note" };
const SECTION = "scroll-mt-24 rounded-xl border border-border bg-surface p-5";

export async function SentBrief({ requested }: { requested: string | null }) {
  const months = (await listLatestSubmissions()).map((m) => m.periodId).sort().reverse();
  const period = requested && months.includes(requested) ? requested : months[0];
  const month = period ? await getMonthBrief(period) : null;
  const [files, stored] = period
    ? await Promise.all([
        prisma.reviewSourceFile.findMany({ where: { periodId: period }, select: { id: true, storageKey: true, filename: true }, take: 500 }),
        prisma.reviewSource.findMany({ where: { periodId: period }, select: { key: true, kind: true, location: true }, take: 200 }),
      ])
    : [[], []];
  const fileIds = new Map(files.map((f) => [f.storageKey, f.id]));
  const fileNames = new Map(files.map((f) => [f.storageKey, f.filename]));
  const onReview = new Map(stored.map((s) => [s.key, s]));

  return (
    <section id="sent" className={SECTION} aria-labelledby="sent-title">
      <h2 id="sent-title" className="text-sm font-semibold text-ink">
        Sent briefs
      </h2>
      <p className="mt-1 text-note text-ink-muted">
        Briefs Claude sends with <code>send_review_brief</code>, or pasted below. Each is checked when it arrives and changes nothing on the review.
      </p>
      {months.length > 0 && (
        <nav aria-label="Month" className="mt-3 flex flex-wrap gap-2">
          {months.map((m) => (
            <Link
              key={m}
              href={`/admin/review-brief?period=${m}#sent`}
              aria-current={m === period ? "page" : undefined}
              className={`rounded-full border px-3 py-1 text-xs ${m === period ? "border-navy bg-navy/10 font-medium text-navy-deep" : "border-border text-ink-muted hover:bg-surface-2"}`}
            >
              {periodLabel(m)}
            </Link>
          ))}
        </nav>
      )}
      {!month && <p className="mt-3 text-sm text-ink-muted">No brief has been sent yet.</p>}
      {month && (
        <div className="mt-4 flex flex-col gap-5">
          <p className="text-xs text-ink-faint">
            {periodLabel(month.submission.periodId)} brief sent {month.submission.via === "MCP" ? "over MCP" : "in the app"}
            {month.submission.submittedBy ? ` by ${month.submission.submittedBy}` : ""} on {month.submission.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC
            {month.submission.warnings ? ` · ${month.submission.warnings} linter warning${month.submission.warnings === 1 ? "" : "s"}` : ""}.
          </p>
          <div>
            <h3 className="text-xs font-semibold text-ink">References · {month.sources.length}</h3>
            {month.sources.length === 0 ? (
              <p className="mt-2 text-sm text-ink-muted">This brief lists no sources.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2 text-sm" aria-label="Brief sources">
                {month.sources.map((s) => {
                  // The review's copy of the source wins when an admin attached a file or link to it.
                  const review = onReview.get(s.key);
                  const attached = Boolean(review && isAttachedKind(review.kind) && review.location);
                  const kind = attached ? review!.kind : (s.kind ?? "note");
                  const location = attached ? review!.location : s.location;
                  const href = sourceHref(kind, location, fileIds);
                  const external = Boolean(href?.startsWith("https://"));
                  const filename = kind === "r2" && location ? fileNames.get(location) : undefined;
                  return (
                    <li key={s.key} id={`source-${s.key}`} className="flex scroll-mt-24 flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border/60 pb-2 last:border-b-0">
                      <SourceBadge target={{ key: s.key, title: s.title, fileName: filename ?? (external ? location : null), href }} />
                      <span className="font-medium text-ink">{s.title}</span>
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-muted">{KIND_LABEL[kind] ?? kind}</span>
                      {filename && <span className="text-xs text-ink-muted">{filename}</span>}
                      {kind === "app" && location && <span className="text-xs text-ink-muted">{location}</span>}
                      {!attached && kind === "note" && <span className="text-xs text-ink-faint">No file attached{location ? ` · ${location}` : ""}</span>}
                      {s.retrieved && <span className="text-xs text-ink-faint">retrieved {s.retrieved}</span>}
                      {review && <SourceAttach period={month.submission.periodId} sourceKey={s.key} attached={attached} />}
                      {s.covers && <span className="basis-full text-xs text-ink-muted">Covers: {s.covers}</span>}
                      {!review && <span className="basis-full text-micro text-ink-faint">Apply this brief above to attach the file.</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-3 text-xs font-semibold text-ink">Review vs brief</h3>
            <BriefComparisonView comparison={month.comparison} />
          </div>
        </div>
      )}
      <details className="mt-5 rounded-lg border border-border/70 p-3">
        <summary className="cursor-pointer text-xs font-medium text-ink">Paste a brief</summary>
        <div className="mt-3">
          <SendBriefForm />
        </div>
      </details>
    </section>
  );
}
