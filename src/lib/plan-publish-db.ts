import type { Prisma } from "@/generated/prisma/client";
import { applyCharterPlan, loadCharterState } from "@/lib/charter-import-db";
import { planCharterImport, readyToApply, readSnapshot, type Flag, type ImportPlan, type ImportSnapshot } from "@/lib/charter-import-plan";
import { baselineCounts, loadPlanRows } from "@/lib/plan-baseline";
import { openChanges, restoreChanges, slotOf, snapshotFromRows, snapshotHash, stableJson, type ChangeInput } from "@/lib/plan-draft";
import { loadDraftAccess } from "@/lib/plan-draft-access";
import { addChangesIn, DraftRefused, loadDraft, lock, MAX_CHANGES_PER_CALL, PLAN_DRAFT_SETTING_KEY, planDraftEnabled, run, type LoadedDraft, type Tx } from "@/lib/plan-draft-db";
import { classifyFlags, draftToExport, exportHash, PUBLISH_SOURCE, previewHash, previewLines, publishWarnings, reconcileLive, type LiveDrift, type PreviewLine, type Reconciled } from "@/lib/plan-publish";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/review-edits";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Publish and restore (design §7; PR P4). Admins only, with the `plan.draft`
// setting on: the session's role is a first gate, the person's own row decides.
//
// Publish: the draft becomes the next published version. In one serializable
// transaction (the importer's rule: a live edit committed while it runs fails
// it, and the retry sees the edit, so the preview is stale and nothing is
// overwritten) that takes the draft's lock first: recheck the preview, write
// live through the charter importer with the base version as its prior (so a
// live edit made outside the draft is a drift flag the admin decided),
// snapshot live as version n+1, mark the included changes published, and move
// the draft onto it. Any failure rolls everything back.
//
// Restore: version k's values come back into the draft as one RESTORE batch;
// the next publish makes them live. Nothing is deleted.
// ---------------------------------------------------------------------------

export type DriftItem = { key: string; subject: string; field: string; reason: Flag["reason"] | LiveDrift["reason"]; live: unknown; draft: unknown; base: unknown };
export type DriftChoice = "keep" | "take";

/** An unpublished change accepted from an AI-inferred proposal, for the admin to check; `note` quotes its slide. */
export type AiInferredLine = { id: string; subject: string; field: string; before: unknown; after: unknown; note: string | null; replaced: boolean };

export type PublishPreview = {
  draftId: string;
  baseNumber: number;
  nextNumber: number;
  openChanges: number;
  hash: string;
  lines: PreviewLine[];
  drift: DriftItem[];
  /** The publish needs the admin's tick when there are any. */
  aiInferred: AiInferredLine[];
  errors: string[];
  warnings: string[];
};

const PUBLISH_TIMEOUT = 120_000;
const OFF = "The plan draft is switched off.";
const ADMINS = "Only admins can publish or restore the plan.";

async function guardAdmin(db: Tx, actor: Actor) {
  if (!(await planDraftEnabled(db))) throw new DraftRefused(OFF, 403);
  if (actor.role !== "admin") throw new DraftRefused(ADMINS, 403);
}

/** From the person's own row, in this transaction (a write's, after the draft's lock): a session's role may be out of date. */
async function mustBeAdmin(tx: Tx, actor: Actor, loaded: LoadedDraft) {
  if (!(await loadDraftAccess(tx, actor, loaded.draft.planVersionId)).admin) throw new DraftRefused(ADMINS, 403);
}

type Prepared = {
  loaded: LoadedDraft;
  plan: { id: string; code: string; title: string };
  baseNumber: number;
  nextNumber: number;
  hash: string;
  errors: string[];
  warnings: string[];
  drift: Flag[];
  live: Reconciled | null;
  importPlan: ImportPlan | null;
  state: Awaited<ReturnType<typeof loadCharterState>> | null;
  data: Extract<ReturnType<typeof draftToExport>, { ok: true }>["data"] | null;
};

/** Works out what a publish would write, with the admin's drift choices. Reads only; refuses anyone who isn't an admin now. */
async function prepare(tx: Tx, actor: Actor, draftId: string, choices: Readonly<Record<string, DriftChoice>>): Promise<Prepared> {
  const loaded = await loadDraft(tx, draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  await mustBeAdmin(tx, actor, loaded);
  const { active, ...plan } = await tx.planVersion.findUniqueOrThrow({ where: { id: loaded.draft.planVersionId }, select: { id: true, code: true, title: true, active: true } });
  const base = await tx.planRelease.findUniqueOrThrow({ where: { id: loaded.draft.baseReleaseId }, select: { number: true } });
  const last = await tx.planRelease.findFirst({ where: { planVersionId: plan.id }, orderBy: { number: "desc" }, select: { number: true } });
  const nextNumber = (last?.number ?? 0) + 1;
  const open = openChanges(loaded.changes);
  const liveRows = await loadPlanRows(tx, plan);
  const live = snapshotFromRows(liveRows);
  const hash = previewHash({ baseReleaseId: loaded.draft.baseReleaseId, open, live });
  const out: Prepared = { loaded, plan, baseNumber: base.number, nextNumber, hash, errors: [], warnings: [], drift: [], live: null, importPlan: null, state: null, data: null };
  // A publish makes its plan the active one, as every import does: refuse rather than switch back a plan an admin moved away from.
  if (!active) out.errors.push(`${plan.code} is no longer the active plan; publishing would make it active again.`);
  if (open.length === 0) out.errors.push("The draft has no unpublished changes.");
  for (const p of loaded.problems) out.errors.push(`A draft change no longer applies (${p.message}); undo it first.`);
  const rec = reconcileLive(loaded.state, loaded.base, live, choices);
  out.live = rec;
  out.errors.push(...rec.errors);
  out.warnings.push(...rec.warnings);
  const exp = draftToExport(loaded.state, plan, nextNumber, { omit: rec.omit, kpiNone: rec.kpiNone });
  if (!exp.ok) {
    out.errors.push(...exp.errors);
    return out;
  }
  // An SI made live outside the draft since its base: kept as live, not retired by the publish.
  const added = liveRows.sis.filter((s) => !s.retiredAt && !Object.hasOwn(loaded.state.sis, s.code)).map((s) => s.code);
  for (const code of added) out.warnings.push(`${code} was added live outside the draft; it stays as it is.`);
  const keepUnlisted = [...added, ...rec.keepUnlisted];
  const prior = { snapshot: loaded.base, label: `version ${base.number}` };
  const first = await loadCharterState(tx, exp.data, { decisions: { accept: [], keep: [] }, prior, keepUnlisted, kpiOverride: exp.kpiOverride });
  const classified = classifyFlags(planCharterImport(first.input), loaded.base);
  // A retirement decided above (live changed it too) isn't asked again as the importer's flag: taking the draft's accepts it.
  const covered = new Set(rec.covered);
  const drift = classified.drift.filter((f) => !covered.has(f.key));
  const accept = [...classified.auto, ...classified.drift.filter((f) => covered.has(f.key) || choices[f.key] === "take").map((f) => f.key)];
  const keep = drift.filter((f) => choices[f.key] === "keep").map((f) => f.key);
  const state = { ...first, input: { ...first.input, decisions: { accept, keep } } };
  const importPlan = planCharterImport(state.input);
  out.errors.push(...importPlan.errors);
  out.warnings.push(...publishWarnings(importPlan));
  return { ...out, drift, importPlan, state, data: exp.data };
}

const driftItems = (p: Prepared): DriftItem[] => [...(p.live?.drift ?? []), ...p.drift.map((f) => ({ key: f.key, subject: f.subject, field: f.field, reason: f.reason, live: f.current, draft: f.incoming, base: f.prior ?? null }))];
const driftKeys = (p: Prepared) => driftItems(p).map((d) => d.key);

/** The draft's unpublished changes that came from AI-inferred proposals, replaced ones too. */
const aiInferredIn = (p: Prepared) => openChanges(p.loaded.changes).filter((c) => c.aiInferred);

async function aiInferredLines(tx: Tx, p: Prepared): Promise<AiInferredLine[]> {
  const open = openChanges(p.loaded.changes);
  const ai = aiInferredIn(p);
  if (ai.length === 0) return [];
  const notes = new Map((await tx.planChange.findMany({ where: { id: { in: ai.map((c) => c.id) } }, select: { id: true, note: true } })).map((r) => [r.id, r.note]));
  return ai.map((c) => ({
    id: c.id,
    subject: `${c.key} ${c.entity === "INITIATIVE" ? String(p.loaded.state.sis[c.key]?.fields.name ?? "") : ""}`.trim(),
    field: c.field,
    before: c.before,
    after: c.after,
    note: notes.get(c.id) ?? null,
    replaced: open.some((later) => later.seq > c.seq && slotOf(later) === slotOf(c)),
  }));
}

async function toPreview(tx: Tx, p: Prepared): Promise<PublishPreview> {
  return {
    draftId: p.loaded.draft.id,
    baseNumber: p.baseNumber,
    nextNumber: p.nextNumber,
    openChanges: openChanges(p.loaded.changes).length,
    hash: p.hash,
    lines: p.importPlan ? [...previewLines(p.importPlan), ...(p.live?.writes ?? []).map((w) => ({ subject: w.code, field: w.field, from: w.from, to: w.to }))] : [],
    drift: driftItems(p),
    aiInferred: await aiInferredLines(tx, p),
    errors: p.errors,
    warnings: p.warnings,
  };
}

/** The publish preview: what would be written, and the drift the admin must decide. */
export async function previewPublish(actor: Actor, draftId: string): Promise<{ ok: true; preview: PublishPreview } | { ok: false; error: string; status: number }> {
  try {
    const preview = await prisma.$transaction(
      async (tx) => {
        await guardAdmin(tx, actor);
        return toPreview(tx, await prepare(tx, actor, draftId, {}));
      },
      { isolationLevel: "RepeatableRead", timeout: 60_000 },
    );
    return { ok: true, preview };
  } catch (e) {
    if (e instanceof DraftRefused) return { ok: false, error: e.message, status: e.status };
    throw e;
  }
}

export type PublishInput = {
  hash: string;
  choices: Readonly<Record<string, DriftChoice>>;
  note?: string | null;
  /** "n AI-inferred values, I checked them": required when the draft has any. The hash ties it to the ones the preview listed. */
  aiChecked?: boolean;
};

/** Publishes the draft as the next version. Refused, writing nothing, if the draft or live moved since the preview or anything is undecided. */
export async function publishDraft(actor: Actor, draftId: string, input: PublishInput) {
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 2000) || null : null;
  return run(async (tx) => {
    await guardAdmin(tx, actor);
    const { nextSeq } = await lock(tx, draftId);
    // The lock may have waited, and a serializable transaction keeps reading from before the wait: when the writer it
    // waited for rolled back, nothing fails, and the admin's row and the setting read below would be the old ones.
    // Locking both rows fails this transaction if either changed meanwhile, and run() tries again on what is there now.
    await tx.$executeRaw`SELECT 1 FROM "user" WHERE "id" = ${actor.id} FOR SHARE`;
    await tx.$executeRaw`SELECT 1 FROM "Setting" WHERE "key" = ${PLAN_DRAFT_SETTING_KEY} FOR SHARE`;
    const p = await prepare(tx, actor, draftId, input.choices);
    if (p.hash !== input.hash) throw new DraftRefused("The draft or the live plan changed since the preview; review it again.", 409);
    if (p.errors.length) throw new DraftRefused(`Can't publish: ${p.errors.slice(0, 5).join(" ")}`, 409);
    const undecided = driftKeys(p).filter((key) => !input.choices[key]);
    if (undecided.length) throw new DraftRefused(`Choose keep live or take draft for ${undecided.length} changed value${undecided.length === 1 ? "" : "s"}.`, 400);
    const ai = aiInferredIn(p);
    if (ai.length > 0 && input.aiChecked !== true) throw new DraftRefused(`Tick that you checked the ${ai.length} AI-inferred value${ai.length === 1 ? "" : "s"}. Nothing was published.`, 400);
    if (!p.importPlan || !p.state || !p.data || !readyToApply(p.importPlan)) throw new DraftRefused("The publish isn't ready; review it again.", 409);

    const open = openChanges(p.loaded.changes);
    const written = await applyCharterPlan(tx, p.state, p.importPlan, {
      data: p.data,
      sourceHash: exportHash(p.data),
      createdBy: actor.name,
      userId: actor.id,
      extra: { kind: "draft-publish", release: p.nextNumber, draftId },
      // Every row's audit names the version it went live in; the PlanRelease audit row lists the draft changes.
      auditExtra: { release: p.nextNumber, draftId },
    });
    // Values the importer can't write (a same-day retirement reason, a cleared objective): written here, audited the same way.
    for (const w of p.live?.writes ?? []) {
      const data = w.field === "retiredReason" ? { retiredReason: w.to } : { valueWhenComplete: w.to };
      const row = await tx.initiative.update({ where: { code: w.code }, data, select: { id: true } });
      await tx.auditLog.create({ data: { userId: actor.id, action: "UPDATE", entity: "Initiative", entityId: row.id, before: { [w.field]: w.from }, after: { [w.field]: w.to, importRun: written.run, source: PUBLISH_SOURCE, revision: `v${p.nextNumber}`, release: p.nextNumber, draftId } } });
    }
    const live = snapshotFromRows(await loadPlanRows(tx, p.plan));
    const restored = await tx.planChange.findFirst({ where: { id: { in: open.map((c) => c.id) }, source: "RESTORE", restoredFromReleaseId: { not: null } }, orderBy: { seq: "desc" }, select: { restoredFromReleaseId: true } });
    const kept = driftKeys(p).filter((key) => input.choices[key] === "keep");
    const counts = { ...baselineCounts(live), changes: open.length, created: written.created, updated: written.updated, retired: written.retired, keptLive: kept.length };
    const release = await tx.planRelease.create({
      data: {
        planVersionId: p.plan.id,
        number: p.nextNumber,
        kind: restored ? "RESTORE" : "PUBLISH",
        snapshot: live as unknown as Prisma.InputJsonValue,
        snapshotHash: snapshotHash(live),
        // Every change made so far is settled by this version: published, or undone before it (history from here on, see loadDraft).
        throughSeq: nextSeq - 1,
        importRunId: written.run,
        restoredFromReleaseId: restored?.restoredFromReleaseId ?? null,
        note,
        counts,
        publishedById: actor.id,
        publishedBy: actor.name,
      },
      select: { id: true },
    });
    const { count } = await tx.planChange.updateMany({ where: { id: { in: open.map((c) => c.id) }, draftId, undoneAt: null, releaseId: null }, data: { releaseId: release.id } });
    if (count !== open.length) throw new DraftRefused("The draft changed while publishing; nothing was published. Review it again.", 409);
    await tx.planDraft.update({ where: { id: draftId }, data: { baseReleaseId: release.id } });
    await tx.auditLog.create({
      data: { userId: actor.id, action: "CREATE", entity: "PlanRelease", entityId: release.id, after: { plan: p.plan.code, release: p.nextNumber, importRun: written.run, changes: open.map((c) => c.id), keptLive: kept, ...(ai.length > 0 ? { aiInferredChecked: ai.map((c) => c.id) } : {}), source: PUBLISH_SOURCE } },
    });
    return { number: p.nextNumber, releaseId: release.id, importRun: written.run, changes: open.length };
  }, PUBLISH_TIMEOUT, "Serializable");
}

// --- Restore -------------------------------------------------------------------------

export type RestorePreview = { number: number; changes: ChangeInput[]; problems: string[]; hash: string };

/** Version numbers past this are not looked up (the column is a 32-bit int). */
export const MAX_VERSION = 1_000_000;
const today = () => new Date().toISOString().slice(0, 10);
const restoreHash = (changes: readonly ChangeInput[]) => createHash("sha256").update(stableJson(changes)).digest("hex");

/** What a restore would add. Reads only; refuses anyone who isn't an admin now. */
async function restorePlan(tx: Tx, actor: Actor, draftId: string, number: number): Promise<{ release: { id: string }; loaded: LoadedDraft; preview: RestorePreview }> {
  const loaded = await loadDraft(tx, draftId);
  if (!loaded) throw new DraftRefused("Not found.", 404);
  await mustBeAdmin(tx, actor, loaded);
  const release = Number.isInteger(number) && number > 0 && number <= MAX_VERSION ? await tx.planRelease.findUnique({ where: { planVersionId_number: { planVersionId: loaded.draft.planVersionId, number } }, select: { id: true, snapshot: true } }) : null;
  const snapshot: ImportSnapshot | null = release ? readSnapshot(release.snapshot) : null;
  if (!release || !snapshot) throw new DraftRefused("There is no such version.", 404);
  const { changes, problems } = restoreChanges(loaded.state, snapshot, { number, effectiveDate: today(), base: loaded.base });
  if (changes.length > MAX_CHANGES_PER_CALL) problems.push(`Restoring version ${number} takes ${changes.length} changes, more than the ${MAX_CHANGES_PER_CALL} one restore can add; publish or undo part of the draft first.`);
  return { release, loaded, preview: { number, changes, problems, hash: restoreHash(changes) } };
}

/** What restoring version `number` would add to the draft. */
export async function previewRestore(actor: Actor, draftId: string, number: number): Promise<{ ok: true; preview: RestorePreview } | { ok: false; error: string; status: number }> {
  try {
    const preview = await prisma.$transaction(
      async (tx) => {
        await guardAdmin(tx, actor);
        return (await restorePlan(tx, actor, draftId, number)).preview;
      },
      { isolationLevel: "RepeatableRead", timeout: 30_000 },
    );
    return { ok: true, preview };
  } catch (e) {
    if (e instanceof DraftRefused) return { ok: false, error: e.message, status: e.status };
    throw e;
  }
}

/** Adds version `number`'s values to the draft as one RESTORE batch, if they are still what the preview showed. */
export async function restoreVersion(actor: Actor, draftId: string, number: number, hash: string) {
  return run(async (tx) => {
    await guardAdmin(tx, actor);
    await lock(tx, draftId);
    const { release, preview } = await restorePlan(tx, actor, draftId, number);
    if (preview.hash !== hash) throw new DraftRefused("The draft changed since the preview; review the restore again.", 409);
    if (preview.changes.length === 0) throw new DraftRefused(`The draft already matches version ${number}; nothing to restore.`, 400);
    if (preview.changes.length > MAX_CHANGES_PER_CALL) throw new DraftRefused(preview.problems.at(-1)!, 400);
    const added = await addChangesIn(
      tx,
      actor,
      draftId,
      preview.changes.map((c) => ({ ...c, expectedBefore: c.before })),
      { source: "RESTORE", batch: true, restoredFromReleaseId: release.id, note: `Restored to version ${number}.` },
    );
    return { number, added: added.ids.length, batchId: added.batchId };
  });
}
