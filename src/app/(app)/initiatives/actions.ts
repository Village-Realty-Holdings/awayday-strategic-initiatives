"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { str, date } from "@/lib/form";
import { flash } from "@/lib/flash";
import { requireAppEditor } from "@/lib/app-guards";
import { canEdit, requireAdmin, requireApp } from "@/lib/session";
import { audit } from "@/lib/audit";
import { deleteAttachment } from "@/lib/storage";
import { parseDollars, readPostedTeam } from "@/lib/initiatives";
import { initiativeOwnerMatches } from "@/lib/review-model";
import { normalizeLeads } from "@/lib/lead-names";
import { diffRows, parseDependencyRows, parseMilestoneRows, parseRiskRows, splitByWhen } from "@/lib/charter-rows";
import * as edits from "@/lib/initiative-edits";
import { CHARTER_RULES } from "@/lib/charter-export";
import type { Table } from "@/lib/charter-import-plan";
import { DRAFT_SWITCHED, saveCharterForm, siTarget, type SiTarget } from "@/lib/plan-draft-edits";
import type { Actor } from "@/lib/review-edits";

const actorOf = (session: { user: { id: string; name: string; role?: string | null } }): Actor => ({ id: session.user.id, name: session.user.name, role: session.user.role });

// Money inputs may carry "$", commas, "M"/"K" — normalize to a plain number.
function money(fd: FormData, key: string): number | null {
  return parseDollars(str(fd, key));
}

// The charter fields on the form, shared by create + update. Everything else
// (dates, deliverables, dollars, scoring, status) isn't on the form, so it
// is intentionally NOT written here and keeps its saved value.
function parseFields(fd: FormData) {
  return {
    name: str(fd, "name") ?? "Untitled initiative",
    // One or more people, stored "A / B / C".
    teamLead: normalizeLeads(str(fd, "teamLead")),
    secondaryLead: str(fd, "secondaryLead"),
    valueWhenComplete: str(fd, "valueWhenComplete"),
    quantMetric: str(fd, "quantMetric"),
    quantTarget: str(fd, "quantTarget"),
    baseline: str(fd, "baseline"),
    ebitdaValue: str(fd, "ebitdaValue"),
    investmentCost: str(fd, "investmentCost"),
  };
}

/** The working team the form posted: undefined when it wasn't on the form, null when it can't be read. */
function postedTeam(fd: FormData): string[] | null | undefined {
  return fd.has("teamJson") ? readPostedTeam(String(fd.get("teamJson"))) : undefined;
}

// The charter's risk, dependency and milestone tables, posted as JSON rows.
// Posted rows update their stored row by id, new rows are created and stored
// rows missing from the post are deleted. A table the form didn't post is left
// alone. Milestone completion and dependency status are kept on update.
// Dependencies are the DEPENDENCY action items; plain actions aren't touched.
async function saveCharterRows(userId: string, initiativeId: string, fd: FormData) {
  const [risks, deps, milestones] = await Promise.all([
    prisma.initiativeRisk.findMany({ where: { initiativeId }, select: { id: true, risk: true, mitigation: true, owner: true, order: true } }),
    prisma.initiativeActionItem.findMany({ where: { initiativeId, kind: "DEPENDENCY" }, select: { id: true, title: true, owner: true, dueAt: true, byWhen: true, order: true } }),
    prisma.initiativeMilestone.findMany({ where: { initiativeId }, select: { id: true, title: true, owner: true, dueAt: true, order: true } }),
  ]);
  const ops = [];
  // What each table gained, changed and lost, for the audit row (who removed which risk, and when).
  const tables: Record<string, { created: number; updated: string[]; removed: { id: string; text: string }[] }> = {};
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(b).every((k) => (a[k] instanceof Date ? (a[k] as Date).getTime() : (a[k] ?? null)) === (b[k] instanceof Date ? (b[k] as Date).getTime() : (b[k] ?? null)));
  /** The rows of one table that really change, and what the audit says of it. */
  function plan<S extends { id: string }, P extends { id?: string }>(name: string, stored: S[], posted: P[], data: (r: P) => Record<string, unknown>, text: (s: S) => string) {
    const { create, update, remove } = diffRows(posted, stored.map((r) => r.id));
    const byId = new Map(stored.map((r) => [r.id, r]));
    const changed = update.filter((r) => !same(byId.get(r.id) as Record<string, unknown>, data(r)));
    if (create.length > 0 || changed.length > 0 || remove.length > 0) tables[name] = { created: create.length, updated: changed.map((r) => r.id), removed: remove.map((id) => ({ id, text: text(byId.get(id)!).slice(0, 300) })) };
    return { create, changed, remove };
  }

  if (fd.has("risksJson")) {
    const posted = parseRiskRows(str(fd, "risksJson"));
    const data = (r: (typeof posted)[number]) => ({ risk: r.risk, mitigation: r.mitigation || null, owner: r.owner || null, order: posted.indexOf(r) });
    const { create, changed, remove } = plan("risks", risks, posted, data, (r) => r.risk);
    if (remove.length) ops.push(prisma.initiativeRisk.deleteMany({ where: { initiativeId, id: { in: remove } } }));
    ops.push(...changed.map((r) => prisma.initiativeRisk.update({ where: { id: r.id }, data: data(r) })));
    if (create.length) ops.push(prisma.initiativeRisk.createMany({ data: create.map((r) => ({ initiativeId, ...data(r) })) }));
  }

  if (fd.has("dependenciesJson")) {
    const posted = parseDependencyRows(str(fd, "dependenciesJson"));
    const data = (r: (typeof posted)[number]) => ({ title: r.need, owner: r.fromWhom, ...splitByWhen(r.byWhen), order: posted.indexOf(r) });
    const { create, changed, remove } = plan("dependencies", deps, posted, data, (r) => r.title);
    if (remove.length) ops.push(prisma.initiativeActionItem.deleteMany({ where: { initiativeId, kind: "DEPENDENCY", id: { in: remove } } }));
    ops.push(...changed.map((r) => prisma.initiativeActionItem.update({ where: { id: r.id }, data: data(r) })));
    if (create.length) ops.push(prisma.initiativeActionItem.createMany({ data: create.map((r) => ({ initiativeId, kind: "DEPENDENCY", ...data(r) })) }));
  }

  if (fd.has("milestonesJson")) {
    const posted = parseMilestoneRows(str(fd, "milestonesJson"));
    const data = (r: (typeof posted)[number]) => ({
      title: r.title,
      owner: r.owner || null,
      dueAt: r.dueAt ? new Date(`${r.dueAt}T00:00:00.000Z`) : null,
      order: posted.indexOf(r),
    });
    const { create, changed, remove } = plan("milestones", milestones, posted, data, (r) => r.title);
    if (remove.length) ops.push(prisma.initiativeMilestone.deleteMany({ where: { initiativeId, id: { in: remove } } }));
    ops.push(...changed.map((r) => prisma.initiativeMilestone.update({ where: { id: r.id }, data: data(r) })));
    if (create.length) ops.push(prisma.initiativeMilestone.createMany({ data: create.map((r) => ({ initiativeId, ...data(r) })) }));
  }

  if (ops.length === 0) return;
  // The audit row in the same transaction: rows never change without it.
  ops.push(prisma.auditLog.create({ data: { userId, action: "UPDATE", entity: "Initiative", entityId: initiativeId, after: { charterTables: tables } } }));
  await prisma.$transaction(ops);
}

/** Why the form's posted tables can't be saved, or null: a table that can't be read, or is longer than a charter holds, is refused rather than read as fewer rows (the rows it left out would be deleted). */
function postedTablesError(fd: FormData): string | null {
  for (const [field, name] of [["risksJson", "risks"], ["dependenciesJson", "dependencies"], ["milestonesJson", "milestones"]] as const) {
    if (!fd.has(field)) continue;
    let raw: unknown = null;
    try {
      raw = JSON.parse(String(fd.get(field) ?? ""));
    } catch {
      raw = null;
    }
    if (!Array.isArray(raw)) return `The ${name} couldn't be read; nothing was saved.`;
    if (raw.length > CHARTER_RULES.rowsMax) return `At most ${CHARTER_RULES.rowsMax} rows in ${name}; nothing was saved. Remove some on the initiative's page first.`;
  }
  return null;
}

// Form actions for the initiative pages. The edits themselves (permissions,
// validation, audit) live in lib/initiative-edits.ts, shared with the MCP
// endpoint; these read the form, then flash and redirect.

type Result = edits.InitiativeEditResult;

async function back(initiativeId: string, result: Result, success?: string): Promise<never> {
  if (result.ok) {
    if (success) await flash(success);
  } else {
    await flash(result.error, "error");
  }
  redirect(`/initiatives/${initiativeId}`);
}

/** A refusal the form shows in place, with the person's edits kept. */
type Refused = { error: string };

/** A charter form into the plan draft: only what the person changed; live rows aren't touched. */
async function updateInitiativeInDraft(actor: Actor, target: SiTarget, id: string, formData: FormData): Promise<Refused> {
  const tables: Partial<Record<Table, string>> = {};
  for (const [table, key] of [["risks", "risksJson"], ["dependencies", "dependenciesJson"], ["milestones", "milestonesJson"]] as const) {
    if (formData.has(key)) tables[table] = str(formData, key) ?? "";
  }
  const result = await saveCharterForm(actor, target, { shown: formData.get("draftShown"), fields: { ...parseFields(formData), name: str(formData, "name") }, tables });
  if (!result.ok) return { error: result.error };
  if (result.added === 0) {
    await flash("Nothing changed");
    redirect(`/initiatives/${id}`);
  }
  revalidatePath("/", "layout");
  redirect(`/initiatives/${id}?draft=saved`);
}

export async function updateInitiative(formData: FormData): Promise<Refused> {
  const id = String(formData.get("id"));
  // While the plan draft holds this SI its charter saves there (an SI's own lead may too; the draft checks who).
  const person = await requireApp("initiatives");
  const target = await siTarget(id);
  if (target.kind === "draft") return updateInitiativeInDraft(actorOf(person), target, id, formData);
  // A form filled with draft values must never be saved live.
  if (formData.has("draftShown")) return { error: target.kind === "error" ? target.error : DRAFT_SWITCHED };
  const session = await requireAppEditor();
  if (target.kind === "error") return { error: target.error };
  const tables = postedTablesError(formData);
  if (tables) return { error: tables };
  const team = postedTeam(formData);
  if (team === null) return { error: "The working team couldn't be read; nothing was saved." };
  const result = await edits.updateInitiativeCharter(session.user, id, { ...parseFields(formData), team }, String(formData.get("updatedAt")));
  if (!result.ok) {
    // Optimistic concurrency: someone else saved since this form was loaded.
    if (result.reason === "conflict") redirect(`/admin/initiatives/${id}/edit?conflict=1`);
    redirect("/admin/initiatives");
  }
  await saveCharterRows(session.user.id, id, formData);
  revalidatePath("/admin/initiatives");
  revalidatePath(`/initiatives/${id}`);
  await flash("Initiative saved");
  redirect(`/initiatives/${id}`);
}

export async function createInitiative(formData: FormData) {
  const session = await requireAdmin();
  const result = await edits.createInitiative(session.user, {
    code: str(formData, "code") ?? "",
    cimDriver: str(formData, "cimDriver"),
    strategicAreaId: str(formData, "strategicAreaId"),
    ...parseFields(formData),
    team: postedTeam(formData) ?? undefined,
  });
  if (!result.ok) redirect(`/admin/initiatives/new?error=${result.reason ?? "code"}`);
  await saveCharterRows(session.user.id, result.id!, formData);
  revalidatePath("/admin/initiatives");
  await flash("Initiative created");
  redirect(`/initiatives/${result.id}`);
}

// Inline charter progress update. Percent is value created ÷ value to create (may
// exceed 100%), or the first KPI's progress without both, unless the lead enters it (setPctSource).
export async function updateProgress(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("initiativeId"));
  // Dollar inputs may carry commas / $ / M-K suffixes.
  const result = await edits.updateInitiativeProgress(session.user, id, { actual: money(formData, "actual"), target: money(formData, "target") });
  if (!result.ok) redirect("/admin/initiatives");
  await back(id, result, "Progress updated");
}

/** Retire an SI from a day, or restore it (admins). See lib/initiative-edits.ts. */
export async function setInitiativeRetirement(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const restore = formData.get("restore") === "1";
  const result = await edits.setInitiativeRetirement(session.user, id, {
    retiredOn: restore ? null : (str(formData, "retiredOn") ?? ""),
    reason: str(formData, "retiredReason"),
  });
  revalidatePath("/admin/initiatives");
  await back(id, result, restore ? "Initiative restored" : "Initiative retired");
}

export async function deleteInitiative(formData: FormData) {
  const session = await requireAdmin();
  const id = String(formData.get("id"));
  const before = await prisma.initiative.findUnique({ where: { id } });
  if (!before) redirect("/admin/initiatives");
  // Attachment rows cascade with the initiative; their R2 objects don't.
  const files = await prisma.attachment.findMany({
    where: { initiativeId: id, storageKey: { not: null } },
    select: { storageKey: true },
  });

  await prisma.initiative.delete({ where: { id } });
  await Promise.all(files.map((f) => deleteAttachment(f.storageKey!)));
  await audit(session.user.id, "DELETE", "Initiative", id, { before });

  revalidatePath("/admin/initiatives");
  revalidatePath("/");
  await flash("Initiative deleted");
  redirect("/admin/initiatives");
}

// ---------------------------------------------------------------------------
// Alex's SI punch list (8/31): risk log, dated milestones, dependencies and
// actions with owners, ELT support/investment requests. All per-initiative.

/** The initiative a milestone, action item or ask belongs to, for the redirect back. */
async function initiativeOf(model: "initiativeMilestone" | "initiativeActionItem" | "initiativeEltRequest", id: string): Promise<string> {
  const row = await (prisma[model] as unknown as { findUnique(a: unknown): Promise<{ initiativeId: string } | null> }).findUnique({ where: { id }, select: { initiativeId: true } });
  if (!row) redirect("/admin/initiatives");
  return row.initiativeId;
}

export async function addInitiativeMilestone(formData: FormData) {
  const session = await requireAppEditor();
  const initiativeId = String(formData.get("initiativeId"));
  const result = await edits.addMilestone(session.user, initiativeId, { title: str(formData, "title") ?? "", owner: str(formData, "owner"), dueAt: date(formData, "dueAt") });
  await back(initiativeId, result, "Milestone added");
}

export async function toggleInitiativeMilestone(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeMilestone", id);
  await back(initiativeId, await edits.setMilestoneDone(session.user, id, "toggle"));
}

export async function removeInitiativeMilestone(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeMilestone", id);
  await back(initiativeId, await edits.removeMilestone(session.user, id), "Milestone removed");
}

// Measures are the one part of a charter an SI's own lead keeps up to date, so
// they pass here as well as editors.
async function requireMeasureEditor(initiativeId: string) {
  const session = await requireApp("initiatives");
  const initiative = await prisma.initiative.findUnique({ where: { id: initiativeId }, select: { ownerUserId: true, teamLead: true } });
  if (!initiative) redirect("/admin/initiatives");
  if (!canEdit(session.user.role) && !initiativeOwnerMatches(initiative, session.user)) redirect("/");
  return session;
}

function measureInput(fd: FormData): edits.MeasureInput {
  return {
    name: str(fd, "name") ?? "",
    kind: str(fd, "kind"),
    unit: str(fd, "unit"),
    baseline: str(fd, "baseline"),
    target: str(fd, "target"),
    stretch: str(fd, "stretch"),
    baselineText: str(fd, "baselineText"),
    targetText: str(fd, "targetText"),
    stretchText: str(fd, "stretchText"),
  };
}

async function measureOf(id: string): Promise<string> {
  const row = await prisma.initiativeMeasure.findUnique({ where: { id }, select: { initiativeId: true } });
  if (!row) redirect("/admin/initiatives");
  return row.initiativeId;
}

export async function addInitiativeMeasure(formData: FormData) {
  const initiativeId = String(formData.get("initiativeId"));
  const session = await requireMeasureEditor(initiativeId);
  await back(initiativeId, await edits.addMeasure(session.user, initiativeId, measureInput(formData)), "Measure added");
}

export async function updateInitiativeMeasure(formData: FormData) {
  const id = String(formData.get("id"));
  const initiativeId = await measureOf(id);
  const session = await requireMeasureEditor(initiativeId);
  await back(initiativeId, await edits.updateMeasure(session.user, id, measureInput(formData)), "Measure saved");
}

// How percent complete is set: the lead's own figure, a chosen KPI, or the SI's dollars.
export async function setPctSource(formData: FormData) {
  const initiativeId = String(formData.get("initiativeId"));
  const session = await requireMeasureEditor(initiativeId);
  if (str(formData, "source") === "own") {
    return back(initiativeId, await edits.setOwnPct(session.user, initiativeId, { pct: str(formData, "pct") }), "Percent complete saved");
  }
  const measureId = str(formData, "measureId");
  if (!measureId) return back(initiativeId, await edits.clearOwnPct(session.user, initiativeId), "Percent complete is now calculated");
  if ((await measureOf(measureId)) !== initiativeId) redirect(`/initiatives/${initiativeId}`);
  await back(initiativeId, await edits.setPrimaryMeasure(session.user, measureId), "Percent complete now follows this metric");
}

export async function removeInitiativeMeasure(formData: FormData) {
  const id = String(formData.get("id"));
  const initiativeId = await measureOf(id);
  const session = await requireMeasureEditor(initiativeId);
  await back(initiativeId, await edits.removeMeasure(session.user, id), "Measure removed");
}

export async function addInitiativeMeasureReading(formData: FormData) {
  const measureId = String(formData.get("measureId"));
  const initiativeId = await measureOf(measureId);
  const session = await requireMeasureEditor(initiativeId);
  const result = await edits.addMeasureReading(session.user, measureId, { value: str(formData, "value") ?? "", asOf: date(formData, "asOf"), note: str(formData, "note") });
  await back(initiativeId, result, "Measure updated");
}

export async function removeInitiativeMeasureReading(formData: FormData) {
  const id = String(formData.get("id"));
  const reading = await prisma.initiativeMeasureReading.findUnique({ where: { id }, select: { measure: { select: { initiativeId: true } } } });
  if (!reading) redirect("/admin/initiatives");
  const initiativeId = reading.measure.initiativeId;
  const session = await requireMeasureEditor(initiativeId);
  await back(initiativeId, await edits.removeMeasureReading(session.user, id), "Update removed");
}

export async function addInitiativeActionItem(formData: FormData) {
  const session = await requireAppEditor();
  const initiativeId = String(formData.get("initiativeId"));
  const result = await edits.addActionItem(session.user, initiativeId, {
    title: str(formData, "title") ?? "",
    owner: str(formData, "owner") ?? "",
    kind: str(formData, "kind"),
    dueAt: date(formData, "dueAt"),
  });
  await back(initiativeId, result, "Action item added");
}

export async function toggleInitiativeActionItem(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeActionItem", id);
  await back(initiativeId, await edits.setActionItemDone(session.user, id, "toggle"));
}

export async function removeInitiativeActionItem(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeActionItem", id);
  await back(initiativeId, await edits.removeActionItem(session.user, id), "Action item removed");
}

export async function addInitiativeEltRequest(formData: FormData) {
  const session = await requireAppEditor();
  const initiativeId = String(formData.get("initiativeId"));
  const result = await edits.addEltRequest(session.user, initiativeId, { request: str(formData, "request") ?? "", kind: str(formData, "kind"), amount: money(formData, "amount") });
  await back(initiativeId, result, "ELT request added");
}

export async function updateInitiativeEltRequest(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeEltRequest", id);
  // The form only ever sets the note; a blank one keeps what's saved.
  const result = await edits.updateEltRequest(session.user, id, { status: str(formData, "status"), decidedNote: str(formData, "decidedNote") ?? undefined });
  await back(initiativeId, result, "ELT request updated");
}

export async function removeInitiativeEltRequest(formData: FormData) {
  const session = await requireAppEditor();
  const id = String(formData.get("id"));
  const initiativeId = await initiativeOf("initiativeEltRequest", id);
  await back(initiativeId, await edits.removeEltRequest(session.user, id), "ELT request removed");
}
