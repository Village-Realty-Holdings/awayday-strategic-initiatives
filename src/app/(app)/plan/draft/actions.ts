"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { flash } from "@/lib/flash";
import { publishDraft, restoreVersion, type DriftChoice } from "@/lib/plan-publish-db";
import { requireApp, requireSession } from "@/lib/session";
import { activeDraft, planDraftEnabled, redoDraftChange, stepBackExactly, undoDraftChanges, undoExactly, type DraftResult, type Tx } from "@/lib/plan-draft-db";
import { filterQuery, readFilters } from "@/lib/plan-draft-list";
import { prisma } from "@/lib/prisma";

// Publish and restore (design §7; PR P4). Admins only: requireSession refuses
// anyone else by their session's role, and the service checks the person's own
// row and the `plan.draft` setting again inside its transaction.

async function admin() {
  const session = await requireSession({ role: "admin" });
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
}

/** Back to the page with the refusal; with the setting off that page is gone (a 404), so the refusal is shown on the home page instead. */
async function back(path: string, error: string): Promise<never> {
  if (!(await planDraftEnabled(prisma))) {
    await flash(error, "error");
    redirect("/");
  }
  redirect(`${path}?error=${encodeURIComponent(error.slice(0, 300))}`);
}

export async function publishAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const draftId = String(fd.get("draftId") ?? "");
  const choices: Record<string, DriftChoice> = {};
  for (const [name, value] of fd.entries()) {
    if (name.startsWith("drift:") && (value === "keep" || value === "take")) choices[name.slice(6)] = value;
  }
  const result = await publishDraft(actor, draftId, { hash: String(fd.get("hash") ?? ""), choices, note: String(fd.get("note") ?? ""), aiChecked: fd.get("aiChecked") === "yes" });
  if (!result.ok) await back("/plan/draft/publish", result.error);
  else {
    await flash(`Published version ${result.number} (${result.changes} change${result.changes === 1 ? "" : "s"}).`);
    // Live pages read the new values after the commit.
    revalidatePath("/", "layout");
    redirect("/plan/draft/versions");
  }
}

export async function restoreAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const draftId = String(fd.get("draftId") ?? "");
  const number = Number(fd.get("number"));
  const path = `/plan/draft/versions/${Number.isInteger(number) ? number : 0}/restore`;
  const result = await restoreVersion(actor, draftId, number, String(fd.get("hash") ?? ""));
  if (!result.ok) await back(path, result.error);
  else {
    await flash(`Added ${result.added} change${result.added === 1 ? "" : "s"} restoring version ${result.number} to the draft. They go live when an admin publishes.`);
    revalidatePath("/plan/draft", "layout");
    redirect("/plan/draft/versions");
  }
}

// Undo, step back and redo (design §5, §9; PR P6). Anyone with app access can
// call them; the draft checks, under its lock, that each change is theirs to
// undo or redo (plan-draft-access.ts), and that the setting is still on.

const LIST = "/plan/draft/changes";

/** The Changes list as the person had it filtered; rebuilt from known filters, so it can't lead anywhere else. */
const listPath = (fd: FormData, extra: Record<string, string> = {}) => {
  const query = new URLSearchParams(filterQuery(readFilters(Object.fromEntries(new URLSearchParams(String(fd.get("list") ?? ""))))).slice(1));
  for (const [k, v] of Object.entries(extra)) query.set(k, v);
  const s = query.toString();
  return s ? `${LIST}?${s}` : LIST;
};

/** The person, once the form's draft is the active plan's (seqs and ids are one draft's own). */
async function onDraft(fd: FormData, work: (actor: { id: string; name: string; role?: string | null }, draftId: string) => Promise<DraftResult>, done: (result: never) => string): Promise<void> {
  const { user } = await requireApp("initiatives");
  // From Edit Mode's panel: the person stays on the review, which is read again.
  const stay = fd.get("stay") === "1";
  const draft = await activeDraft(prisma as unknown as Tx);
  const draftId = String(fd.get("draftId") ?? "");
  const result: DraftResult = !draft || draft.draftId !== draftId ? { ok: false, error: "The plan draft isn't available any more. Reload the page.", status: 404 } : await work({ id: user.id, name: user.name ?? user.email ?? "User", role: user.role }, draftId);
  if (!result.ok) {
    // Later changes depend on it: list them for the person to confirm.
    const change = fd.get("change");
    if (result.conflict?.cascade && typeof change === "string") redirect(listPath(fd, { undo: change }));
    if (!draft) await back(LIST, result.error);
    if (stay) return flash(result.error, "error");
    redirect(listPath(fd, { error: result.error.slice(0, 300) }));
  }
  await flash(done(result as never));
  revalidatePath("/", "layout");
  if (!stay) redirect(listPath(fd));
}

const ids = (fd: FormData) => fd.getAll("id").map(String).slice(0, 5000);
const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

/** Undo one change (with its batch), or exactly the changes a confirmation listed. */
export async function undoAction(fd: FormData): Promise<void> {
  const listed = ids(fd);
  await onDraft(fd, (actor, draftId) => (listed.length > 0 ? undoExactly(actor, draftId, listed) : undoDraftChanges(actor, draftId, [String(fd.get("change") ?? "")])), (r: { ids: string[] }) => `Undid ${changes(r.ids.length)}.`);
}

/** Undo every change after a point: exactly those the confirmation listed. */
export async function stepBackAction(fd: FormData): Promise<void> {
  await onDraft(fd, (actor, draftId) => stepBackExactly(actor, draftId, Number(fd.get("seq")), ids(fd)), (r: { ids: string[] }) => `Stepped back: undid ${changes(r.ids.length)}.`);
}

export async function redoAction(fd: FormData): Promise<void> {
  await onDraft(fd, (actor, draftId) => redoDraftChange(actor, draftId, String(fd.get("change") ?? "")), (r: { ids: string[] }) => `Redid ${changes(r.ids.length)}.`);
}
