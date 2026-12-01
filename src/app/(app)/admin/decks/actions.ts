"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { flash } from "@/lib/flash";
import { requireSession } from "@/lib/session";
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

export async function setMappingAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const result = await setDeckMapping(actor, { id, slide: fd.get("slide"), code: fd.get("code") });
  await done(id, result, "Mapping saved; the values were compared again.", "#mapping");
}

export async function decideAction(fd: FormData): Promise<void> {
  const actor = await admin();
  const id = String(fd.get("id") ?? "");
  const scope = String(fd.get("scope") ?? "");
  const keys = scope === "all" ? "all" : fd.getAll("key").map(String);
  const decision = String(fd.get("decision") ?? "");
  const result = await decideDeckItems(actor, { id, keys, decision });
  const anchor = String(fd.get("anchor") ?? "");
  await done(id, result, decision === "CLEAR" ? "Decision cleared." : decision === "APPROVE" ? "Approved." : "Rejected.", /^#[\w-]+$/.test(anchor) ? anchor : "");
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
