import { cookies } from "next/headers";
import { getOptionalSessionUserId, getSessionUserRow } from "@/lib/session";
import { resolveThemePreference, THEME_COOKIE, type ThemePreference } from "@/lib/theme";

/**
 * The theme to render for this request: the signed-in account's saved choice,
 * else the cookie (signed-out pages, or no choice saved yet). Pass the user id
 * when the caller already has it, so no second session lookup is made.
 */
export async function getThemePreference(userId?: string | null): Promise<ThemePreference> {
  const cookie = (await cookies()).get(THEME_COOKIE)?.value;
  const id = userId === undefined ? await getOptionalSessionUserId() : userId;
  const account = id ? (await getSessionUserRow(id))?.theme : null;
  return resolveThemePreference(account, cookie);
}
