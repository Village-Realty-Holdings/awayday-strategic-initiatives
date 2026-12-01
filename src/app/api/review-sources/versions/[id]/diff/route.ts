import { requireApp } from "@/lib/session";
import { canEdit } from "@/lib/roles";
import { getSourceVersion } from "@/lib/review-submitted-sources";
import { loadReviewDoc } from "@/lib/review-doc";
import { diffMarkdown, lineDiff, reviewMarkdown } from "@/lib/review-markdown";
import { contentDisposition } from "@/lib/storage";

// The current review's Markdown against one source version's Markdown, as a .md (diff block) download.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const v = await getSourceVersion(id);
  if (!v?.markdown) return new Response("Not found", { status: 404 });
  const current = reviewMarkdown(await loadReviewDoc(v.periodId));
  const md = diffMarkdown(`Review ${v.periodId} (current) vs ${v.source.title} v${v.version}`, lineDiff(current, v.markdown));
  return new Response(md, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": contentDisposition(`Review ${v.periodId} vs ${v.fileName.replace(/\.[^.]+$/, "")} v${v.version}.md`),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
