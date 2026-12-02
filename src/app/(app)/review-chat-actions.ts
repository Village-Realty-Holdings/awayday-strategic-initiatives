"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { periodLabel } from "@/lib/review-model";
import { CHAT_KIND } from "@/lib/review-submitted-sources";
import { addStaged, rejectStaged, type DecideStagedResult } from "@/lib/assistant-draft";
import { decideSuggestions, loadChat, type ChatData, type DecideSuggestionsResult } from "@/lib/review-chat";

// The review assistant's server actions (admins only): load the month's thread,
// accept or reject suggestions, add staged changes to the plan draft or reject
// them (the only way one gets there). (The checklist's "accept priority" reuses
// the Resources action.)

function actorOf(session: Awaited<ReturnType<typeof requireSession>>) {
  return { id: session.user.id, name: session.user.name ?? session.user.email ?? "Admin", role: session.user.role };
}

function revalidate(period: string) {
  revalidatePath(`/review/${period}`);
  revalidatePath("/");
  revalidatePath("/resources");
}

/** What the @ picker offers: Resource versions (newest first) and review months. */
export type ChatOptions = { versions: { id: string; title: string; month: string }[]; months: { id: string; title: string }[] };
export type LoadChatResult = { ok: true; data: ChatData; options: ChatOptions } | { ok: false; error: string };

export async function loadChatAction(period: string): Promise<LoadChatResult> {
  const session = await requireSession({ role: "admin" });
  const result = await loadChat(actorOf(session), period);
  if (!result.ok) return { ok: false, error: result.error };
  const [versions, months] = await Promise.all([
    prisma.reviewSourceVersion.findMany({
      where: { source: { kind: { not: CHAT_KIND } } },
      orderBy: [{ periodId: "desc" }, { version: "desc" }],
      take: 80,
      select: { id: true, version: true, periodId: true, source: { select: { title: true } } },
    }),
    prisma.reviewPeriod.findMany({ orderBy: { id: "desc" }, take: 24, select: { id: true } }),
  ]);
  return {
    ok: true,
    data: result.data,
    options: {
      versions: versions.map((v) => ({ id: v.id, title: `${v.source.title} v${v.version}`, month: periodLabel(v.periodId) })),
      months: months.map((m) => ({ id: m.id, title: `${periodLabel(m.id)} review` })),
    },
  };
}

export async function decideSuggestionsAction(period: string, ids: string[], decision: "accept" | "reject"): Promise<DecideSuggestionsResult> {
  const session = await requireSession({ role: "admin" });
  const result = await decideSuggestions(actorOf(session), period, ids, decision);
  if (result.ok && result.accepted > 0) revalidate(period);
  return result;
}

/** The Staged changes card's Add to draft and Reject: the signed-in person's own click, on ids only. */
export async function decideStagedAction(ids: string[], decision: "add" | "reject"): Promise<DecideStagedResult> {
  const session = await requireSession({ role: "admin" });
  const actor = actorOf(session);
  if (decision !== "add" && decision !== "reject") return { ok: false, error: "Add or reject.", status: 400 };
  const result = decision === "add" ? await addStaged(actor, ids) : await rejectStaged(actor, ids);
  // Every page that says what the draft holds, as after a form's save into it.
  if (result.ok && result.added > 0) revalidatePath("/", "layout");
  return result;
}
