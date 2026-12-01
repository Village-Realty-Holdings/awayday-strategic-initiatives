import { requireApp } from "@/lib/session";
import { canEdit } from "@/lib/roles";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { loadReviewDoc } from "@/lib/review-doc";
import { reviewMarkdown } from "@/lib/review-markdown";
import { contentDisposition } from "@/lib/storage";

// The month's stored review as one Markdown document (.md download). Editors and admins.
export async function GET(req: Request) {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) return new Response("Forbidden", { status: 403 });
  const period = new URL(req.url).searchParams.get("period") ?? "";
  if (!PERIOD_PATTERN.test(period)) return new Response("Unknown month", { status: 400 });
  const md = reviewMarkdown(await loadReviewDoc(period));
  return new Response(md, {
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": contentDisposition(`Review ${period} (current).md`), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" },
  });
}
