"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { flash } from "@/lib/flash";
import { requireSession } from "@/lib/session";
import { fillDeckGaps } from "@/lib/deck-ai-fill-db";
import { acceptDeckItems, refreshDeckDraft, undoDeckItem } from "@/lib/deck-draft-db";
import { applyDeck, decideDeckItems, discardDeck, setDeckMapping } from "@/lib/deck-extraction";

// Deck review actions. Admins only: requireSession refuses anyone else, and
// every service function checks the role again.

async function admin() {
  const session = await requireSession({ role: "admin" });
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
}

const page = (id: string) => `/admin/decks/${encodeURIComponent(id)}`;

async function done(id: string, result: { ok: boolean; error?: string }, ok: string, anchor = "") {
  if (!result.ok) await flash(result.error ?? "That did not work.", "error");
  else await flash(ok);
  revalidatePath(page(id));
  redirect(`${page(id)}${anchor}`);
}

const anchorOf = (fd: FormData) => {
  const anchor = String(fd.get("anchor") ?? "");
  return /^#[\w-]+$/.test(anchor) ? anchor : "";
};

export async function setMappingAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  // "slide|the SI it showed", so one picker can carry both.
  const [slide, from] = String(fd.get("slide") ?? "").split("|");
  const result = await setDeckMapping(actor, { id, slide, from, code: fd.get("code"), key: fd.get("key"), token: fd.get("token") });
  await done(id, result, "Mapping saved; the values were compared again.", "#mapping");
}

export async function decideAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const scope = String(fd.get("scope") ?? "");
  const keys = scope === "all" ? "all" : fd.getAll("key").map(String);
  const decision = String(fd.get("decision") ?? "");
  const result = await decideDeckItems(actor, { id, keys, tokens: fd.getAll("token").map(String), decision });
  const kept = keys !== "all" && keys.length > 0 && keys.every((key) => key.startsWith("missing:"));
  const said = kept ? "Kept. Nothing in the draft changed." : "Rejected.";
  await done(id, result, decision === "CLEAR" ? "Decision cleared." : decision === "APPROVE" ? "Approved." : said, anchorOf(fd));
}

/** Accepts proposals into the plan draft (PR P5). */
export async function acceptAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const result = await acceptDeckItems(actor, { id, keys: fd.getAll("key").map(String), tokens: fd.getAll("token").map(String), retirement: { reason: fd.get("reason"), effectiveDate: fd.get("effectiveDate"), noteSlide: fd.get("noteSlide") } });
  await done(id, result, result.ok ? `Added ${result.accepted} change${result.accepted === 1 ? "" : "s"} to the draft. Live after an admin publishes.` : "", anchorOf(fd));
}

export async function undoAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const result = await undoDeckItem(actor, { id, key: fd.get("key"), changeId: fd.get("changeId") });
  await done(id, result, result.ok ? `Undone in the draft (${result.undone} change${result.undone === 1 ? "" : "s"}).` : "", anchorOf(fd));
}

export async function compareAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  await done(id, await refreshDeckDraft(actor, id), "Compared with the draft again.");
}

/** Asks Claude for the deck's blank charter fields (A-2). Only ever on this button; it adds proposals, never draft changes. */
export async function fillGapsAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const r = await fillDeckGaps(actor, id);
  if (!r.ok) return done(id, r, "");
  const found = `AI proposed ${r.items} value${r.items === 1 ? "" : "s"} (${r.dropped} left out by the checks). Check each one against its slide.`;
  await done(id, r.stopped ? { ok: false, error: `${found} It stopped early: ${r.stopped}` } : r, found, "#values");
}

export async function applyAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const result = await applyDeck(actor, id);
  if (result.ok) {
    const s = result.summary;
    await done(id, result, `Applied: ${s.created} created, ${s.updated} updated, ${s.retired} retired (import run ${s.run}).`);
  }
  await done(id, result, "");
}

export async function discardAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const result = await discardDeck(actor, id);
  if (!result.ok) await done(id, result, "");
  await flash("Deck review discarded. Nothing was written to the plan.");
  revalidatePath("/admin/decks");
  redirect("/admin/decks");
}
