import { hasApp } from "@/lib/apps";
import { DRAFT_SI_FIELDS, type Target } from "@/lib/plan-draft";
import { TABLES } from "@/lib/charter-import-plan";
import type { Tx } from "@/lib/plan-draft-load";
import { canEdit } from "@/lib/roles";
import type { Actor } from "@/lib/review-edits";
import { initiativeOwnerMatches } from "@/lib/review-model";

// ---------------------------------------------------------------------------
// Who may write what in the plan draft (design §9; PR P6). It is today's live
// authority applied to the draft, plus the one right Angel added (2026-12-02):
// an SI's own lead may change that SI's charter in the draft. Nothing here
// reaches live: publishing and restoring stay with admins.
//
// - Admins: anything.
// - Editors: an SI's charter fields and tables, and a pillar's name, objective
//   and owner (what the charter and pillar forms edit today).
// - An SI's own lead: that SI's charter fields and tables. Leading is read from
//   the live SI, so a lead change in the draft gives no right until it is published.
// - Everyone else, and anyone without app access: nothing.
//
// Moving an SI to another pillar, creating or retiring one, and a measure's
// name and target are admins' (no form gives editors those today).
// ---------------------------------------------------------------------------

export type DraftAccess = { userId: string; admin: boolean; editor: boolean; app: boolean; leads: ReadonlySet<string> };

/** An SI's charter: what its edit form holds. */
export const CHARTER_TARGETS: readonly string[] = [...DRAFT_SI_FIELDS.filter((f) => f !== "strategicArea"), ...TABLES];
/** A pillar's own fields: what its edit form holds. */
export const AREA_TARGETS: readonly string[] = ["name", "goal", "owner"];

/** Read in the transaction that writes, so a withdrawn app access or a new lead counts at once. */
export async function loadDraftAccess(db: Tx, actor: Actor, planVersionId: string): Promise<DraftAccess> {
  const none: DraftAccess = { userId: actor.id, admin: false, editor: false, app: false, leads: new Set() };
  if (actor.role === "admin") return { ...none, admin: true, editor: true, app: true };
  const user = await db.user.findUnique({ where: { id: actor.id }, select: { appAccess: true } });
  if (!user || !hasApp(actor.role, user.appAccess, "initiatives")) return none;
  if (canEdit(actor.role)) return { ...none, editor: true, app: true };
  const sis = await db.initiative.findMany({ where: { planVersionId }, select: { code: true, ownerUserId: true, teamLead: true } });
  return { ...none, app: true, leads: new Set(sis.filter((s) => initiativeOwnerMatches(s, actor)).map((s) => s.code)) };
}

/** May this person make a change to this target? */
export function mayChange(a: DraftAccess, t: Target): boolean {
  if (a.admin) return true;
  if (!a.app) return false;
  if (t.entity === "INITIATIVE") return CHARTER_TARGETS.includes(t.field) && (a.editor || a.leads.has(t.key));
  if (t.entity === "AREA") return a.editor && AREA_TARGETS.includes(t.field);
  return false;
}

/** May this person undo this change: one they could make now, or, for an editor, their own. */
export function mayUndo(a: DraftAccess, c: Target & { createdById: string | null }): boolean {
  return mayChange(a, c) || (a.app && a.editor && c.createdById === a.userId);
}

/** False for someone who could write nothing at all in the draft. */
export const writesAnything = (a: DraftAccess) => a.admin || (a.app && (a.editor || a.leads.size > 0));
