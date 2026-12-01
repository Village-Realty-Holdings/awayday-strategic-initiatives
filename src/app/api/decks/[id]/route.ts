import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { contentDisposition, getAttachment } from "@/lib/storage";
import { DECK_TYPE } from "@/lib/deck-extraction";

// Authenticated download of an uploaded charter deck (admins, who review decks).
// Always a download with nosniff, never shown inline.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireApp("initiatives");
  if (session.user.role !== "admin") return new Response("Not found", { status: 404 });
  const { id } = await params;
  const row = await prisma.deckExtraction.findUnique({ where: { id }, select: { id: true, storageKey: true, fileName: true } });
  if (!row?.storageKey) return new Response("Not found", { status: 404 });
  const object = await getAttachment(row.storageKey);
  if (!object) return new Response("Not found", { status: 404 });
  await audit(session.user.id, "DOWNLOAD", "DeckExtraction", row.id);
  return new Response(object.body, {
    headers: {
      "Content-Type": DECK_TYPE,
      "Content-Length": String(object.size),
      "Content-Disposition": contentDisposition(row.fileName),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
