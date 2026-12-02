import { hasApp } from "@/lib/apps";
import { DRAFT_SI_FIELDS, SI_ACTIONS, type Target } from "@/lib/plan-draft";
import { TABLES } from "@/lib/charter-import-plan";
import type { Tx } from "@/lib/plan-draft-load";
import { canEdit } from "@/lib/roles";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// Who may write what in the plan draft (design §9; PR P6). It is today's live
// authority applied to the draft, plus the one right Angel added (2026-12-02):
// an SI's own lead may change that SI's charter in the draft. Nothing here
// reaches live: publishing and restoring stay with admins.
//
// - Admins: anything.
// - Editors: an SI's charter fields and tables, and a pillar's name, objective
//   and owner (what the charter and pillar forms edit today).
// - An SI's own lead: that SI's charter fields and tables. The lead is the live
//   SI's linked account (ownerUserId) and nothing else: a name proves nothing,
//   because people can change their own.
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

/**
 * Read in the transaction that writes, from the person's own row: the session's
 * role may be out of date. A changed role, a withdrawn app access or a new lead
 * counts at once.
 */
export async function loadDraftAccess(db: Tx, actor: Actor, planVersionId: string): Promise<DraftAccess> {
  const none: DraftAccess = { userId: actor.id, admin: false, editor: false, app: false, leads: new Set() };
  const user = await db.user.findUnique({ where: { id: actor.id }, select: { role: true, appAccess: true } });
  if (!user || !hasApp(user.role, user.appAccess, "initiatives")) return none;
  if (user.role === "admin") return { ...none, admin: true, editor: true, app: true };
  if (canEdit(user.role)) return { ...none, editor: true, app: true };
  const sis = await db.initiative.findMany({ where: { planVersionId, ownerUserId: actor.id }, select: { code: true } });
  return { ...none, app: true, leads: new Set(sis.map((s) => s.code)) };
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

/** Where the assistant works on the draft: a month's thread in Edit Mode, or the draft's own thread (/plan/draft and an SI's page). */
export type Surface = "month" | "draft";

/** Who may use the assistant's draft tools there, and add what it staged: in a month's thread admins, as the month assistant itself; in the draft's own, whoever may write something in the draft (scope B-3). */
export const mayUseAssistant = (a: DraftAccess, surface: Surface) => (surface === "draft" ? writesAnything(a) : a.admin);

/** May the assistant read documents for this person (Resources, the review's Markdown): what the app lets editors and admins read. A lead has app data only (B-Q7). */
export const mayReadDocuments = (a: DraftAccess) => a.app && a.editor;

/** May the assistant stage this for this person: what they may change themselves, and never adding, retiring or bringing back an SI (B-Q6). */
export const mayStage = (a: DraftAccess, t: Target) => !(SI_ACTIONS as readonly string[]).includes(t.field) && mayChange(a, t);
