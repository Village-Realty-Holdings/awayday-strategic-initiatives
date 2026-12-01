import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { SI_APP } from "@/lib/review-fields";
import { CHAT_KIND } from "@/lib/review-submitted-sources";
import type { Actor } from "@/lib/review-edits";

// The Resources' priority: one ranking (1 = first) across every Resource and SI
// App (the automatic imports). For each field of a month's review, the
// highest-ranked source that states a value proposes it. Resources keep their
// rank across months; SI App's rank is a setting.

export const SI_APP_PRIORITY_KEY = "review.siAppPriority";

export type Ranked = { id: string; priority: number };

/** SI App's rank; first (0) until an admin moves it. */
export async function getSiAppPriority(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: SI_APP_PRIORITY_KEY } });
  const n = Number(row?.value);
  return Number.isInteger(n) ? n : 0;
}

/** Every Resource and SI App, first to last (ties: SI App first, then the older Resource). */
export async function rankedSources(): Promise<Ranked[]> {
  const [rows, app] = await Promise.all([
    prisma.reviewSubmittedSource.findMany({ where: { kind: { not: CHAT_KIND } }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }], take: 500, select: { id: true, priority: true } }),
    getSiAppPriority(),
  ]);
  const at = rows.findIndex((r) => r.priority >= app);
  const list = [...rows];
  list.splice(at < 0 ? list.length : at, 0, { id: SI_APP, priority: app });
  return list;
}

/** The order after moving one entry up or down (pure). Null when it cannot move. */
export function reorder(list: readonly Ranked[], id: string, direction: "up" | "down"): string[] | null {
  const ids = list.map((r) => r.id);
  const i = ids.indexOf(id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= ids.length) return null;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return ids;
}

/** Moves a Resource (or SI App) one place up or down and renumbers the ranking 1..n. Admins only; audited. */
export async function moveResource(actor: Actor, id: unknown, direction: unknown): Promise<{ ok: true; order: string[] } | { ok: false; error: string; status: number }> {
  if (actor.role !== "admin") return { ok: false, error: "Only admins can rank resources.", status: 403 };
  if (typeof id !== "string" || (direction !== "up" && direction !== "down")) return { ok: false, error: "Nothing to move.", status: 400 };
  const before = await rankedSources();
  const order = reorder(before, id, direction);
  if (!order) return { ok: false, error: "It is already at that end.", status: 409 };
  await prisma.$transaction(async (tx) => {
    for (const [i, rid] of order.entries()) {
      if (rid === SI_APP) await tx.setting.upsert({ where: { key: SI_APP_PRIORITY_KEY }, create: { key: SI_APP_PRIORITY_KEY, value: String(i + 1) }, update: { value: String(i + 1) } });
      else await tx.reviewSubmittedSource.update({ where: { id: rid }, data: { priority: i + 1 } });
    }
  });
  await audit(actor.id, "UPDATE", "ReviewSubmittedSource", id, { before: { order: before.map((r) => r.id) }, after: { order, moved: direction } });
  return { ok: true, order };
}
