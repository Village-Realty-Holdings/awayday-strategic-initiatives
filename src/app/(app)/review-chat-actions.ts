"use server";

import { revalidatePath } from "next/cache";
import { requireApp, requireSession } from "@/lib/session";
import { loadDraftChat, type DraftChatData } from "@/lib/assistant-draft-chat";
import { chatOptions, type ChatOptions } from "@/lib/assistant-reads";
import { addStaged, rejectStaged, type DecideStagedResult } from "@/lib/assistant-draft";
import { clearChat, decideSuggestions, loadChat, type ChatData, type DecideSuggestionsResult } from "@/lib/review-chat";

// The assistant's server actions. The month's (admins only): load or
// clear its thread, accept or reject suggestions, add its staged changes to the plan draft or
// reject them. (The checklist's "accept priority" reuses the Resources action.)
// The draft's own thread's: the same two, for anyone with app access; who may
// use it is read from the person's own row. A click on Add to draft is the only
// way a staged change gets into the draft, and each action decides its own
// threads' changes only.

function actorOf(session: Awaited<ReturnType<typeof requireSession>>, unnamed = "Admin") {
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? unnamed, role: session.user.role };
}

function revalidate(period: string) {
  revalidatePath(`/review/${period}`);
  revalidatePath("/");
  revalidatePath("/resources");
}

export type LoadChatResult = { ok: true; data: ChatData; options: ChatOptions } | { ok: false; error: string };

export async function loadChatAction(period: string): Promise<LoadChatResult> {
  const session = await requireSession({ role: "admin" });
  const result = await loadChat(actorOf(session), period);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, data: result.data, options: await chatOptions() };
}

/** Starts the admin's own chat for the month again; what it suggested or staged stays. */
export async function clearChatAction(period: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession({ role: "admin" });
  const result = await clearChat(actorOf(session), period);
  return result.ok ? result : { ok: false, error: result.error };
}

export async function decideSuggestionsAction(period: string, ids: string[], decision: "accept" | "reject"): Promise<DecideSuggestionsResult> {
  const session = await requireSession({ role: "admin" });
  const result = await decideSuggestions(actorOf(session), period, ids, decision);
  if (result.ok && result.accepted > 0) revalidate(period);
  return result;
}

/** The Staged changes card's Add to draft and Reject, in a month's thread: the signed-in person's own click, on ids only. */
export async function decideStagedAction(ids: string[], decision: "add" | "reject"): Promise<DecideStagedResult> {
  return decideStaged(actorOf(await requireSession({ role: "admin" })), ids, decision, "month");
}

/** The same in the draft's own thread. */
export async function decideDraftStagedAction(ids: string[], decision: "add" | "reject"): Promise<DecideStagedResult> {
  return decideStaged(actorOf(await requireApp("initiatives"), "User"), ids, decision, "draft");
}

export async function loadDraftChatAction(): Promise<{ ok: true; data: DraftChatData } | { ok: false; error: string }> {
  const result = await loadDraftChat(actorOf(await requireApp("initiatives"), "User"));
  return result.ok ? result : { ok: false, error: result.error };
}

async function decideStaged(actor: ReturnType<typeof actorOf>, ids: string[], decision: "add" | "reject", surface: "month" | "draft"): Promise<DecideStagedResult> {
  if (decision !== "add" && decision !== "reject") return { ok: false, error: "Add or reject.", status: 400 };
  const result = decision === "add" ? await addStaged(actor, ids, surface) : await rejectStaged(actor, ids, surface);
  // Every page that says what the draft holds, as after a form's save into it.
  if (result.ok && result.added > 0) revalidatePath("/", "layout");
  return result;
}
