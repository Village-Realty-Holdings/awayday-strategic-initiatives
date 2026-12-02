import { redirect } from "next/navigation";
import { canEdit, requireApp } from "@/lib/session";

/**
 * An editor or admin who holds the Strategic Initiatives app now. Server
 * actions run without the (app) layout's own check, and requireEditor alone
 * reads only the role: an editor whose app access was withdrawn kept writing.
 * The role is the session's, as in requireEditor; app access is read from the
 * person's row.
 */
export async function requireAppEditor() {
  const session = await requireApp("initiatives");
  if (!canEdit(session.user.role)) redirect("/");
  return session;
}
