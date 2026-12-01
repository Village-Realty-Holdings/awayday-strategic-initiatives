import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";
import { canEdit } from "@/lib/roles";
import { audit } from "@/lib/audit";
import { contentDisposition, getAttachment } from "@/lib/storage";

// Authenticated download for a review's uploaded source documents (R2,
// review-sources/…). Always a download with nosniff, never shown inline.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const row = await prisma.reviewSourceFile.findUnique({ where: { id }, select: { id: true, storageKey: true, filename: true, contentType: true } });
  if (!row) return new Response("Not found", { status: 404 });
  const object = await getAttachment(row.storageKey);
  if (!object) return new Response("Not found", { status: 404 });
  await audit(session.user.id, "DOWNLOAD", "ReviewSourceFile", row.id);
  return new Response(object.body, {
    headers: {
      "Content-Type": row.contentType || "application/octet-stream",
      "Content-Length": String(object.size),
      "Content-Disposition": contentDisposition(row.filename),
      "X-Content-Type-Options": "nosniff",
      // Submitted HTML is stored as octet-stream; the sandbox is a second lock should any file ever be opened inline.
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, no-store",
    },
  });
}
