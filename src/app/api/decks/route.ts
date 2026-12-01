import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { createDeckExtraction, DECK_MAX_BYTES } from "@/lib/deck-extraction";

// Uploads a charter deck (.pptx) for review (Admin › Charter decks). Admins only;
// a route handler because server actions are capped at 4 MB. Cookie-authenticated
// POST, so the Origin is checked here (lib/same-origin). Reading the deck writes
// nothing to the plan: it prepares a review an admin approves and applies.

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "DeckExtraction", "upload", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the upload did not come from the app." }, 403);
  }
  if (session.user.role !== "admin") return json({ ok: false, error: "Only admins can upload charter decks." }, 403);
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > DECK_MAX_BYTES + 64 * 1024) return json({ ok: false, error: "The file is larger than 25 MB." }, 413);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ ok: false, error: "Send the deck as a form upload." }, 400);
  }
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const result = await createDeckExtraction(actor, { file: form.get("file"), link: form.get("link") });
  if (!result.ok) return json({ ok: false, error: result.error }, result.status ?? 400);
  return json({ ok: true, id: result.id });
}
