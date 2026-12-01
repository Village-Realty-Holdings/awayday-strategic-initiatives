"use server";

import { audit } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isThemePreference } from "@/lib/theme";

/**
 * Saves the colour theme on the signed-in person's own account (audited like
 * every account change). Nobody can set another person's.
 */
export async function saveThemePreference(value: unknown): Promise<{ ok: boolean }> {
  if (!isThemePreference(value)) return { ok: false };
  const session = await requireSession();
  const before = await prisma.user.findUnique({ where: { id: session.user.id }, select: { theme: true } });
  if (before?.theme === value) return { ok: true };
  await prisma.user.update({ where: { id: session.user.id }, data: { theme: value } });
  await audit(session.user.id, "UPDATE", "User", session.user.id, { before: { theme: before?.theme ?? null }, after: { theme: value } });
  return { ok: true };
}
