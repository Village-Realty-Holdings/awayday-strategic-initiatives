import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";
import { canEdit } from "@/lib/roles";
import { contentDisposition } from "@/lib/storage";

// A submitted source version's Markdown as a .md download (plain text, nosniff,
// sandboxed: never rendered by the browser).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) return new Response("Forbidden", { status: 403 });
  const { id } = await params;
  const row = await prisma.reviewSourceVersion.findUnique({ where: { id }, select: { markdown: true, fileName: true, version: true } });
  if (!row?.markdown) return new Response("Not found", { status: 404 });
  const name = `${row.fileName.replace(/\.[^.]+$/, "")} v${row.version}.md`;
  return new Response(row.markdown, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": contentDisposition(name),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, no-store",
    },
  });
}
