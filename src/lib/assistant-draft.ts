import { getAiFeatures } from "@/lib/ai-features";
import { cutTo } from "@/lib/assistant-diff";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { mayStage, mayUseAssistant, loadDraftAccess, type DraftAccess } from "@/lib/plan-draft-access";
import { applyChange, checkStale, retiredEdit, SI_ACTIONS, validateChange, valueAt, type DraftChange, type Target } from "@/lib/plan-draft";
import { activeDraft, addChangesIn, DraftRefused, lastSetBy, loadDraft, lock, NothingToDo, run, type ActiveDraft, type LoadedDraft, type NewChange, type Tx } from "@/lib/plan-draft-db";
import { fieldLabel, fullValue, namesAt, targetLabel } from "@/lib/plan-draft-list";
import type { Actor } from "@/lib/review-edits";

// ---------------------------------------------------------------------------
// What the review assistant staged for the plan draft (scope B1, PR B-2): who
// may use it, the one check each staged change passes, and what a person does
// with the Staged changes card. The assistant stages through
// assistant-draft-tools.ts, which can't add: only a person's click reaches
// addStaged, and that writes through addChangesIn (its lock, rights, expected
// values, charter rules and audit) like any other edit.
//
// Everything needs the AI features and the `plan.draft` setting on. Rights are
// read from the person's own row each time, in the transaction that writes.
// ---------------------------------------------------------------------------

export const STAGED_LIMITS = { perTurn: 50, open: 100, valueChars: 30_000, reasonChars: 2000, basisChars: 500 } as const;

export type AssistantDraft = ActiveDraft & { access: DraftAccess };

const json = (v: unknown) => (v === undefined || v === null ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));
/** The app's client where a transaction's is asked for; reads only. */
export const db = prisma as unknown as Tx;

/** Why AI can't be used now, or null. */
export async function aiOff(): Promise<string | null> {
  const ai = await getAiFeatures();
  return ai.available ? null : (ai.reason ?? "AI features are unavailable.");
}

/** The active plan's draft and what this person may write in it; refused when it is off or the assistant isn't theirs to use. */
export async function assistantDraftIn(tx: Tx, actor: Actor): Promise<AssistantDraft> {
  const draft = await activeDraft(tx);
  if (!draft) throw new DraftRefused("The plan draft is switched off.", 403);
  const access = await loadDraftAccess(tx, actor, draft.plan.id);
  if (!mayUseAssistant(access)) throw new DraftRefused("You can't use the assistant on the plan draft.", 403);
  return { ...draft, access };
}

/** The same, or null when today's assistant is all there is: AI or the plan draft off, or not this person's to use. */
export async function assistantDraft(actor: Actor): Promise<AssistantDraft | null> {
  if (await aiOff()) return null;
  try {
    return await assistantDraftIn(db, actor);
  } catch (e) {
    if (e instanceof DraftRefused) return null;
    throw e;
  }
}

// Characters that show as nothing, or turn the text around them (the C1 controls, every format and default-ignorable
// character, the line and paragraph separators): with one, the card could show other text than it would add. An emoji's
// variation selectors stay.
const HIDDEN = /[\u0080-\u009f\u2028\u2029\p{Cf}]|(?![\uFE0E\uFE0F])\p{Default_Ignorable_Code_Point}/u;

/** Why a value's text can't be shown as it is stored, or null. */
export function hiddenText(v: unknown): string | null {
  if (v && typeof v === "object") return Object.values(v).map(hiddenText).find((x) => x !== null) ?? null;
  const at = typeof v === "string" ? HIDDEN.exec(v)?.[0] : undefined;
  return at ? `an invisible or text-direction character (U+${at.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}) isn't allowed; leave it out.` : null;
}

/** Why this person's assistant may not change something, or null: asked when it is staged and again when it is added. The state is copied once, for all of a call's changes. */
export function stageRefusal(access: DraftAccess, state: LoadedDraft["state"]): (c: Target & { after: unknown }) => string | null {
  const trial = structuredClone(state);
  return (c) => refusalOf(access, state, trial, c);
}

function refusalOf(access: DraftAccess, state: LoadedDraft["state"], trial: LoadedDraft["state"], c: Target & { after: unknown }): string | null {
  if ((SI_ACTIONS as readonly string[]).includes(c.field)) return "The assistant can't add, retire or bring back an initiative.";
  if (!mayStage(access, c)) return `You can't change ${c.key} ${c.field} in the plan draft.`;
  const invalid = validateChange({ ...c });
  if (invalid) return invalid;
  const hidden = hiddenText(c.after);
  if (hidden) return hidden;
  if (valueAt(state, c) === undefined) return `The draft has no ${c.entity === "INITIATIVE" ? "initiative" : c.entity === "AREA" ? "pillar" : "measure"} ${c.key}.`;
  const retired = retiredEdit(state, [c]);
  if (retired) return `${retired} is retired in the draft; bring it back there before editing its charter.`;
  return applyChange(trial, { ...c, before: null });
}

// A staged row names its target within its plan ("PLAN:key", as a measure's key
// already reads), so it can't be added to another plan's draft.
const prefix = (planCode: string) => `${planCode}:`;
export const stagedKey = (planCode: string, t: Target) => (t.entity === "KPI" ? t.key : `${prefix(planCode)}${t.key}`);

type StagedRow = { id: string; threadId: string; messageId: string | null; entity: string; targetKey: string; field: string; before: unknown; after: unknown; reason: string; basis: string | null; createdAt: Date };
/** The target a staged row names in this plan's draft, or null when it is another plan's. */
export function stagedTarget(planCode: string, r: Pick<StagedRow, "entity" | "targetKey" | "field">): Target | null {
  if (r.entity !== "INITIATIVE" && r.entity !== "AREA" && r.entity !== "KPI") return null;
  if (!r.targetKey.startsWith(prefix(planCode))) return null;
  return { entity: r.entity, key: r.entity === "KPI" ? r.targetKey : r.targetKey.slice(prefix(planCode).length), field: r.field };
}

/** "Alpha › SI-001, Name › Target", as the Changes list names a target. Long names are cut, never the field. The names are worked out once, for all of a call's labels. */
export function stagedLabel(loaded: Pick<LoadedDraft, "base" | "changes" | "state">): (t: Target) => string {
  const names = namesAt(loaded);
  const name = (s: string | null) => s && cutTo(s, LABEL_NAME, () => "…");
  return (t) => {
    const l = targetLabel({ id: "", entity: t.entity, targetKey: t.key, field: t.field }, loaded, names);
    return [name(l.pillar), name(l.subject), fieldLabel(t.entity, t.field)].filter(Boolean).join(" › ");
  };
}

const LABEL_NAME = 120;

// --- The Staged changes card ------------------------------------------------------------

export type StagedView = { id: string; label: string; before: string; after: string; reason: string; basis: string; createdAt: string };
export type StagedCard = { planCode: string; rows: StagedView[] };

const OPEN_SELECT = { id: true, threadId: true, messageId: true, entity: true, targetKey: true, field: true, before: true, after: true, reason: true, basis: true, createdAt: true } as const;
const oldestFirst = [{ createdAt: "asc" as const }, { id: "asc" as const }];

/** The thread's open staged changes; null (no card) when the assistant has no draft to work on. */
export async function loadStaged(actor: Actor, threadId: string): Promise<StagedCard | null> {
  const draft = await assistantDraft(actor);
  if (!draft) return null;
  let loaded: LoadedDraft | null;
  try {
    loaded = await loadDraft(db, draft.draftId);
  } catch (e) {
    if (e instanceof DraftRefused) return null;
    throw e;
  }
  if (!loaded) return null;
  const rows = (await prisma.reviewChatStagedChange.findMany({ where: { threadId, status: "open", targetKey: { startsWith: prefix(draft.plan.code) }, thread: { userId: actor.id } }, orderBy: oldestFirst, take: STAGED_LIMITS.open, select: OPEN_SELECT })) as StagedRow[];
  const label = stagedLabel(loaded);
  return {
    planCode: draft.plan.code,
    rows: rows.flatMap((r) => {
      const t = stagedTarget(draft.plan.code, r);
      // In full: what the person adds is what they were shown.
      return t ? [{ id: r.id, label: label(t), before: fullValue(r.before, STAGED_LIMITS.valueChars * 2, t.field), after: fullValue(r.after, STAGED_LIMITS.valueChars * 2, t.field), reason: r.reason, basis: r.basis ?? "", createdAt: r.createdAt.toISOString() }] : [];
    }),
  };
}

/** A staged change whose field moved on: the draft's value now, and who set it (null: as last published, or an undo). */
export type StagedConflict = { id: string; label: string; current: string; by: string | null; at: string | null };
export type DecideStagedResult = { ok: true; added: number; rejected: number; planCode: string } | { ok: false; error: string; status: number; conflicts?: StagedConflict[] };

const readIds = (ids: unknown): string[] | null => {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > STAGED_LIMITS.open || ids.some((i) => typeof i !== "string" || i === "" || i.length > 60)) return null;
  return [...new Set(ids as string[])];
};
const DECIDED = "Some of these were already decided. Look again.";

const auditStaged = (tx: Tx, actor: Actor, threadId: string, after: object) =>
  tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "ReviewChatStagedChange", entityId: threadId, after: { via: "assistant", ...after } as Prisma.InputJsonValue } });

/** Marks open rows stale and says which. */
const markStale = async (tx: Tx, where: Prisma.ReviewChatStagedChangeWhereInput) =>
  (await tx.reviewChatStagedChange.updateManyAndReturn({ where: { AND: [where, { status: "open" }] }, data: { status: "stale", decidedAt: new Date() }, select: { id: true } })).map((r) => r.id);

/** The person's own open rows, all of one thread, or a refusal. */
async function ownOpen(tx: Tx, actor: Actor, ids: string[]): Promise<{ rows: StagedRow[]; threadId: string }> {
  const rows = (await tx.reviewChatStagedChange.findMany({ where: { id: { in: ids }, status: "open", thread: { userId: actor.id } }, orderBy: oldestFirst, select: OPEN_SELECT })) as StagedRow[];
  if (rows.length !== ids.length) throw new DraftRefused(DECIDED);
  const threadId = rows[0].threadId;
  if (rows.some((r) => r.threadId !== threadId)) throw new DraftRefused("Decide one conversation's changes at a time.", 400);
  return { rows, threadId };
}

/**
 * Adds staged changes to the draft as one batch, as the signed-in person: the
 * card's "Add to draft". One whose field changed in the draft since it was
 * staged refuses the whole call: it is marked stale and comes back with the
 * newer value and who set it, and nothing is added.
 */
export async function addStaged(actor: Actor, rawIds: unknown): Promise<DecideStagedResult> {
  const ids = readIds(rawIds);
  if (!ids) return { ok: false, error: "Nothing to add.", status: 400 };
  const off = await aiOff();
  if (off) return { ok: false, error: off, status: 409 };
  const result = await run(async (tx) => {
    const draft = await assistantDraftIn(tx, actor);
    // The lock first, then the rows: a second click sees the first one's.
    await lock(tx, draft.draftId);
    const { rows, threadId } = await ownOpen(tx, actor, ids);
    const loaded = await loadDraft(tx, draft.draftId);
    if (!loaded) throw new DraftRefused("Not found.", 404);
    const conflicts: StagedConflict[] = [];
    const changes: NewChange[] = [];
    const refusal = stageRefusal(draft.access, loaded.state);
    const label = stagedLabel(loaded);
    for (const r of rows) {
      const t = stagedTarget(draft.plan.code, r);
      if (!t) throw new DraftRefused("These changes were staged for another plan.");
      const refused = refusal({ ...t, after: r.after });
      if (refused) throw new DraftRefused(`${label(t)}: ${refused}`, mayStage(draft.access, t) ? 409 : 403);
      const stale = checkStale(loaded.state, t, r.before);
      if (!stale.ok) {
        const set = await lastSetBy(tx, loaded.changes as DraftChange[], t);
        conflicts.push({ id: r.id, label: label(t), current: fullValue(stale.current, 2000, t.field), by: set?.by ?? null, at: set?.at.toISOString() ?? null });
      }
      changes.push({ ...t, before: r.before ?? null, after: r.after ?? null, expectedBefore: r.before ?? null, assistantMessageId: r.messageId, note: `${r.reason} (Basis: ${r.basis ?? "none"})` });
    }
    // Rolled back, so the draft's revision (which other screens watch) doesn't move: nothing in the draft changed.
    if (conflicts.length > 0) throw new NothingToDo({ added: 0, planCode: draft.plan.code, threadId, conflicts });
    const { ids: changeIds, batchId } = await addChangesIn(tx, actor, draft.draftId, changes, { source: "ASSISTANT", batch: true, via: { via: "assistant", thread: threadId } });
    const decidedAt = new Date();
    for (const [i, r] of rows.entries()) {
      // Only a row still open: one rejected or replaced since it was read refuses the add, and the draft with it.
      const { count } = await tx.reviewChatStagedChange.updateMany({ where: { id: r.id, status: "open" }, data: { status: "added", changeId: changeIds[i], decidedAt } });
      if (count !== 1) throw new DraftRefused(DECIDED);
    }
    await auditStaged(tx, actor, threadId, { added: ids, batch: batchId });
    return { added: rows.length, planCode: draft.plan.code, threadId, conflicts };
  });
  if (!result.ok) return { ok: false, error: result.error, status: result.status };
  if (result.conflicts.length > 0) {
    const { threadId, conflicts } = result;
    const marked = await run(async (tx) => {
      const stale = await markStale(tx, { id: { in: conflicts.map((c) => c.id) } });
      if (stale.length > 0) await auditStaged(tx, actor, threadId, { stale });
      return {};
    });
    if (!marked.ok) return { ok: false, error: marked.error, status: marked.status };
    return { ok: false, error: "Someone changed this in the draft since it was staged. Nothing was added.", status: 409, conflicts };
  }
  return { ok: true, added: result.added, rejected: 0, planCode: result.planCode };
}

/** Rejects staged changes: they leave the card, and the draft is untouched. */
export async function rejectStaged(actor: Actor, rawIds: unknown): Promise<DecideStagedResult> {
  const ids = readIds(rawIds);
  if (!ids) return { ok: false, error: "Nothing to reject.", status: 400 };
  const off = await aiOff();
  if (off) return { ok: false, error: off, status: 409 };
  const result = await run(async (tx) => {
    const draft = await assistantDraftIn(tx, actor);
    const { threadId } = await ownOpen(tx, actor, ids);
    const { count } = await tx.reviewChatStagedChange.updateMany({ where: { id: { in: ids }, status: "open" }, data: { status: "rejected", decidedAt: new Date() } });
    if (count !== ids.length) throw new DraftRefused(DECIDED);
    await auditStaged(tx, actor, threadId, { rejected: ids });
    return { rejected: count, planCode: draft.plan.code };
  });
  if (!result.ok) return { ok: false, error: result.error, status: result.status };
  return { ok: true, added: 0, rejected: result.rejected, planCode: result.planCode };
}

/** Keeps what the assistant staged, replacing the thread's open rows for the same fields. In the caller's transaction. */
export async function stageIn(tx: Tx, actor: Actor, at: { threadId: string; messageId: string; planCode: string }, staged: readonly (Target & { before: unknown; after: unknown; reason: string; basis: string })[]): Promise<{ replaced: number }> {
  // Only the person's own thread; updated so that turns staging into it at once queue here, and each counts and replaces what the one before kept.
  const { count: own } = await tx.reviewChatThread.updateMany({ where: { id: at.threadId, userId: actor.id }, data: { updatedAt: new Date() } });
  if (own !== 1) throw new DraftRefused("Not found.", 404);
  const before = await tx.reviewChatStagedChange.count({ where: { threadId: at.threadId, messageId: at.messageId } });
  if (before + staged.length > STAGED_LIMITS.perTurn) throw new DraftRefused(`At most ${STAGED_LIMITS.perTurn} changes can be staged in one turn (${before} so far). Nothing was staged by this call.`, 400);
  const replaced = await markStale(tx, { threadId: at.threadId, OR: staged.map((s) => ({ entity: s.entity, targetKey: stagedKey(at.planCode, s), field: s.field })) });
  const open = await tx.reviewChatStagedChange.count({ where: { threadId: at.threadId, status: "open", targetKey: { startsWith: prefix(at.planCode) } } });
  if (open + staged.length > STAGED_LIMITS.open) throw new DraftRefused(`${open} staged changes are waiting; the user must add or reject some first (at most ${STAGED_LIMITS.open}). Nothing was staged by this call.`, 400);
  await tx.reviewChatStagedChange.createMany({
    data: staged.map((s) => ({ threadId: at.threadId, messageId: at.messageId, entity: s.entity, targetKey: stagedKey(at.planCode, s), field: s.field, before: json(s.before), after: json(s.after), reason: s.reason, basis: s.basis })),
  });
  await tx.auditLog.create({
    data: { userId: actor.id, action: "CREATE", entity: "ReviewChatStagedChange", entityId: at.threadId, after: { via: "assistant", message: at.messageId, staged: staged.map((s) => ({ entity: s.entity, key: s.key, field: s.field })), replaced } },
  });
  return { replaced: replaced.length };
}
