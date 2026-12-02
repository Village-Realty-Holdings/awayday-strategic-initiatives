import { CHARTER_RULES } from "@/lib/charter-export";
import { currentSi, SI_SELECT } from "@/lib/charter-import-db";
import { TABLES, type SnapshotSi, type Table } from "@/lib/charter-import-plan";
import { openChanges, sameValue, slotOf, valueAt, type Target } from "@/lib/plan-draft";
import { activeDraft, addChangesIn, DraftRefused, loadDraft, lock, NothingToDo, refuseRetired, run, type ActiveDraft, type DraftResult, type NewChange, type Tx } from "@/lib/plan-draft-db";
import { loadDraftAccess, mayChange } from "@/lib/plan-draft-access";
import { areaChanges, charterChanges, FORM_FIELDS, readShownArea, readShownCharter, type FormField } from "@/lib/plan-draft-form";
import { fieldLabel, fullValue } from "@/lib/plan-draft-list";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// The charter and pillar edit forms and MCP update_initiative, while the plan
// draft is on (design §11, §14.4; PR P6): they write draft changes through
// addChangesIn (its lock, stale check, shared rules and audit) and nothing
// live. An SI or pillar the draft doesn't hold (another plan's, or one made in
// the app, which charter publishes don't manage) keeps saving live.
// ---------------------------------------------------------------------------

/** Where an edit goes: live (as before the draft), into the draft, or nowhere (the draft can't be read). */
export type Resolved<T> = { kind: "live" } | ({ kind: "draft" } & T) | { kind: "error"; error: string };
export type SiTarget = ActiveDraft & { code: string; si: SnapshotSi };
export type AreaTarget = ActiveDraft & { code: string; fields: Record<string, unknown> };

const db = prisma as unknown as Tx;
const read = async <T>(work: () => Promise<Resolved<T>>): Promise<Resolved<T>> => {
  try {
    return await work();
  } catch (e) {
    if (e instanceof DraftRefused) return { kind: "error", error: e.message };
    throw e;
  }
};

/** The banner after a draft save. */
export const savedToDraft = (planCode: string) => `Saved to the ${planCode} draft. Live after an admin publishes.`;
export const DRAFT_SWITCHED = "The plan draft was switched on or off since you opened this form. Reload it and try again.";

/** Why a save that names values from the other side is refused, for a caller with no form (MCP): what to read and send instead. */
export async function wrongSide(initiativeId: string, target: "live" | "draft"): Promise<string> {
  if (target === "draft") return "This initiative is edited in the plan draft now, so values read live don't apply. Read it with get_plan_draft and send the edit again; nothing was saved.";
  const again = "Read it with get_initiative and send the edit again without expected; nothing was saved.";
  const draft = await activeDraft(db);
  if (!draft) return `The plan draft is off, so this edit would go live and the draft values in expected don't apply. ${again}`;
  const row = await db.initiative.findUnique({ where: { id: initiativeId }, select: { code: true } });
  return `${row?.code ?? "This initiative"} isn't in the ${draft.plan.code} draft, so this edit would go live and the draft values in expected don't apply. ${again}`;
}

export function siTarget(initiativeId: string): Promise<Resolved<SiTarget>> {
  return read(async () => {
    const draft = await activeDraft(db);
    if (!draft) return { kind: "live" };
    const row = await db.initiative.findUnique({ where: { id: initiativeId }, select: { code: true, planVersionId: true } });
    if (!row || row.planVersionId !== draft.plan.id) return { kind: "live" };
    const loaded = await loadDraft(db, draft.draftId);
    const si = loaded && Object.hasOwn(loaded.state.sis, row.code) ? loaded.state.sis[row.code] : null;
    return si ? { kind: "draft", ...draft, code: row.code, si } : { kind: "live" };
  });
}

export function areaTarget(areaId: string): Promise<Resolved<AreaTarget>> {
  return read(async () => {
    const draft = await activeDraft(db);
    if (!draft) return { kind: "live" };
    const row = await db.strategicArea.findUnique({ where: { id: areaId }, select: { code: true, planVersionId: true } });
    if (!row || row.planVersionId !== draft.plan.id) return { kind: "live" };
    const loaded = await loadDraft(db, draft.draftId);
    const fields = loaded && Object.hasOwn(loaded.state.areas, row.code) ? loaded.state.areas[row.code] : null;
    return fields ? { kind: "draft", ...draft, code: row.code, fields } : { kind: "live" };
  });
}

/** May this person change this SI's charter in the draft? For showing the form; the save checks again under the lock. */
export async function mayEditCharter(actor: Actor, target: SiTarget): Promise<boolean> {
  return mayChange(await loadDraftAccess(db, actor, target.plan.id), charterOf(target));
}
const charterOf = (t: SiTarget): Target => ({ entity: "INITIATIVE", key: t.code, field: "name" });

/** The charter tables that hold other rows live than in the draft (edited on the SI's page since, or changed in the draft). */
export async function tablesUnlikeLive(initiativeId: string, si: SnapshotSi): Promise<Table[]> {
  const row = await db.initiative.findUnique({ where: { id: initiativeId }, select: SI_SELECT });
  const live = row && currentSi(row).tables;
  return live ? TABLES.filter((t) => !sameValue(live[t], si.tables[t])) : [];
}

export type CharterPost = { shown: unknown; fields: Record<FormField, string | null>; tables: Partial<Record<Table, string>> };

/** Saves a charter form into the draft: the fields and tables the person changed, as one batch. `added` is 0 when nothing changed. */
export async function saveCharterForm(actor: Actor, target: SiTarget, post: CharterPost): Promise<DraftResult<{ added: number }>> {
  const shown = readShownCharter(post.shown);
  if (!shown) return { ok: false, error: DRAFT_SWITCHED, status: 409 };
  const c = charterChanges(target.code, shown, post);
  if ("error" in c) return { ok: false, error: c.error, status: 400 };
  if (c.changes.length === 0) return { ok: true, added: 0 };
  const saved = await run(async (tx) => {
    const { ids } = await addChangesIn(tx, actor, target.draftId, c.changes, { source: "MANUAL" });
    const loaded = await loadDraft(tx, target.draftId);
    if (loaded) refuseRetired(loaded.state, c.changes);
    return { added: ids.length };
  });
  // Someone changed the same field since the form was loaded: name it and its value, for a person whose edits are still in front of them.
  if (!saved.ok && saved.conflict && "current" in saved.conflict) {
    const { index = 0, current, setBy } = saved.conflict;
    const field = fieldLabel("INITIATIVE", c.changes[index].field);
    return { ...saved, error: `${setBy?.by ?? "Someone"} changed ${field} in the draft since you opened this form. It is now: ${fullValue(current, 200)}. Nothing was saved and your edits are still here. Put ${field} back as it was to save the rest, or reload the page for the draft's latest values.` };
  }
  return saved;
}

/** MCP has no source of its own in the draft (MANUAL is a person's edit, which this is); the note says how it came. */
const MCP_NOTE = "Through Claude (MCP update_initiative).";

/**
 * Sets charter fields in the draft without a form (MCP): only those given that
 * differ. A field someone else already changed in the draft is refused unless
 * `expected` names the draft's value, so their change is never replaced unseen.
 */
export function saveCharterFields(actor: Actor, target: SiTarget, fields: Partial<Record<FormField, string | null>>, expected: Partial<Record<FormField, string | null>> = {}): Promise<DraftResult<{ added: number }>> {
  return run(async (tx) => {
    await lock(tx, target.draftId);
    const loaded = await loadDraft(tx, target.draftId);
    if (!loaded) throw new DraftRefused("Not found.", 404);
    const open = openChanges(loaded.changes);
    const changes: NewChange[] = [];
    for (const field of FORM_FIELDS) {
      if (fields[field] === undefined) continue;
      const t: Target = { entity: "INITIATIVE", key: target.code, field };
      const current = valueAt(loaded.state, t) ?? null;
      const after = fields[field]?.trim() || null;
      if ((typeof current === "string" ? current.trim() || null : current) === after) continue;
      const last = open.filter((c) => slotOf(c) === slotOf(t)).at(-1);
      if (last && expected[field] === undefined) {
        const row = await tx.planChange.findUnique({ where: { id: last.id }, select: { createdById: true, createdBy: true } });
        if (row?.createdById !== actor.id) throw new DraftRefused(`The draft already changes ${target.code} ${field} (by ${row?.createdBy ?? "someone"}). Read ${target.code} with get_plan_draft (name the initiative: its charter there has each value whole), then send that value in expected to replace it.`);
      }
      changes.push({ ...t, before: current, after, expectedBefore: expected[field] === undefined ? current : expected[field] });
    }
    if (changes.length === 0) throw new NothingToDo({ added: 0 });
    const { ids } = await addChangesIn(tx, actor, target.draftId, changes, { source: "MANUAL", note: MCP_NOTE });
    refuseRetired(loaded.state, changes);
    return { added: ids.length };
  });
}

/** Saves a pillar form's name, objective and owner into the draft. */
export async function saveAreaForm(actor: Actor, target: AreaTarget, post: { shown: unknown; fields: Record<string, string | null> }): Promise<DraftResult<{ added: number }>> {
  const shown = readShownArea(post.shown);
  if (!shown) return { ok: false, error: DRAFT_SWITCHED, status: 409 };
  const changes = areaChanges(target.code, shown, post.fields);
  if (changes.length === 0) return { ok: true, added: 0 };
  return run(async (tx) => ({ added: (await addChangesIn(tx, actor, target.draftId, changes, { source: "MANUAL" })).ids.length }));
}

const openWhere = (draftId: string) => ({ draftId, undoneAt: null, releaseId: null });

/**
 * The unpublished changes to one SI, for its page's notice, as this person's own
 * row allows: `sees` the draft (app access), `edits` this charter in it. Null when its edits go live.
 */
export async function siDraftNotice(initiativeId: string, actor: Actor): Promise<{ planCode: string; code: string; count: number; sees: boolean; edits: boolean } | null> {
  const t = await siTarget(initiativeId);
  if (t.kind !== "draft") return null;
  const access = await loadDraftAccess(db, actor, t.plan.id);
  if (!access.app) return { planCode: t.plan.code, code: t.code, count: 0, sees: false, edits: false };
  return { planCode: t.plan.code, code: t.code, count: await prisma.planChange.count({ where: { ...openWhere(t.draftId), entity: "INITIATIVE", targetKey: t.code } }), sees: true, edits: mayChange(access, charterOf(t)) };
}

export type ReviewDraft = { planId: string; planCode: string; openChanges: number; areas: Record<string, { name: string | null; goal: string | null; owner: string | null }>; max: { name: number; goal: number; owner: number } };

/** What the review pages show editors of the draft: how much is unpublished, and each pillar's draft values for its form. */
export async function reviewDraft(): Promise<ReviewDraft | null> {
  const draft = await activeDraft(db);
  if (!draft) return null;
  let loaded;
  try {
    loaded = await loadDraft(db, draft.draftId);
  } catch (e) {
    if (e instanceof DraftRefused) return null;
    throw e;
  }
  if (!loaded) return null;
  const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    planId: draft.plan.id,
    planCode: draft.plan.code,
    openChanges: openChanges(loaded.changes).length,
    // The name keeps the live form's shorter limit.
    max: { name: 120, goal: CHARTER_RULES.area.goal.max, owner: CHARTER_RULES.area.owner.max },
    areas: Object.fromEntries(Object.entries(loaded.state.areas).map(([code, a]) => [code, { name: text(a.name), goal: text(a.goal), owner: text(a.owner) }])),
  };
}
