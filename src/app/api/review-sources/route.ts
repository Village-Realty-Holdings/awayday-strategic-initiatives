import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { attachSourceFile } from "@/lib/review-source-attach";
import { REVIEW_SOURCE_MAX_BYTES } from "@/lib/review-source-files";

// Uploads the real document for one of a month's review sources (Admin › Review brief ›
// Attach). A route handler rather than a server action: server actions are
// capped at 4 MB (next.config.ts), and source packs and decks run to 25 MB.
//
// A server action gets Next's origin check for free; this handler is a
// cookie-authenticated POST, so it checks the Origin itself (lib/same-origin)
// and refuses anything not sent by the app's own pages.

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "ReviewSource", "upload", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the upload did not come from the app." }, 403);
  }
  // Refuse oversized bodies before reading them (the form adds a little to the file).
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > REVIEW_SOURCE_MAX_BYTES + 64 * 1024) return json({ ok: false, error: "The file is larger than 25 MB." }, 413);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ ok: false, error: "Send the file as a form upload." }, 400);
  }
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "User", role: session.user.role };
  const result = await attachSourceFile(actor, { period: form.get("period"), key: form.get("key"), file: form.get("file") });
  if (!result.ok) return json({ ok: false, error: result.error }, result.status);
  return json(result);
}
