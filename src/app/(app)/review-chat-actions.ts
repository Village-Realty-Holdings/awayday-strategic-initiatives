"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { periodLabel } from "@/lib/review-model";
import { CHAT_KIND } from "@/lib/review-submitted-sources";
import { decideSuggestions, loadChat, type ChatData, type DecideSuggestionsResult } from "@/lib/review-chat";

// The review assistant's server actions (admins only): load the month's thread,
// accept or reject suggestions. (The checklist's "accept priority" reuses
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
