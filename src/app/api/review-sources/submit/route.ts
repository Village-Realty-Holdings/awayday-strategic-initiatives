import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { SOURCE_LIMITS, submitReviewSource } from "@/lib/review-submitted-sources";

// Submits a source for a month's review from Resources (the page and the AI chat; MCP
// clients use send_review_source). Admins only, enforced by the service. A
// route handler because server actions are capped at 4 MB; cookie-authenticated
// POST, so the Origin is checked here.

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const MAX_BODY = SOURCE_LIMITS.fileBytes + SOURCE_LIMITS.markdownChars * 4 + 512 * 1024;

export async function POST(req: Request) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "ReviewSubmittedSource", "upload", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the upload did not come from the app." }, 403);
  }
  if (session.user.role !== "admin") return json({ ok: false, error: "Only admins can submit sources." }, 403);
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY) return json({ ok: false, error: "The upload is too large." }, 413);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ ok: false, error: "Send the source as a form upload." }, 400);
  }
  const fileEntry = form.get("file");
  const file = fileEntry instanceof File && fileEntry.size > 0 ? { name: fileEntry.name, bytes: new Uint8Array(await fileEntry.arrayBuffer()) } : null;
  const markdownEntry = form.get("markdown");
  const markdown = markdownEntry instanceof File ? (markdownEntry.size ? await markdownEntry.text() : null) : markdownEntry;
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const result = await submitReviewSource(
    actor,
    { period: form.get("period"), title: form.get("title"), sourceId: form.get("sourceId"), note: form.get("note"), values: form.get("values"), markdown, file },
    "APP",
  );
  if (!result.ok) return json(result, result.status);
  return json(result);
}
