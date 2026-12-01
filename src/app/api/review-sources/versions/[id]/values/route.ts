import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/same-origin";
import { readSourceValues } from "@/lib/review-source-extract";

// Claude reads the values a Resource version states (its Markdown → a review
// brief, linted). Nothing on the review changes: the values become candidates,
// proposed by the Resources' priority and accepted by an admin. Admins only; cookie-authenticated
// POST, so the Origin is checked. A route handler, not a server action: the
// model call can take a few minutes and the panel shows its progress.

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireApp("initiatives");
  if (!sameOrigin(req)) {
    await audit(session.user.id, "DENIED", "ReviewSourceVersion", "values", { after: { reason: "origin" } });
    return json({ ok: false, error: "Refused: the request did not come from the app." }, 403);
  }
  if (session.user.role !== "admin") return json({ ok: false, error: "Only admins can import sources." }, 403);
  const { id } = await params;
  const actor = { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
  const result = await readSourceValues(actor, id);
  return json(result, result.ok ? 200 : result.status);
}
