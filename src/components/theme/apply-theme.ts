import { themeAttributeValue, themeCookie, type ThemePreference } from "@/lib/theme";

/**
 * Applies a colour-theme choice in the browser: stamps `data-theme` on <html>
 * (or removes it for "system", so the media query follows the device) and saves
 * the choice in the preference cookie the server reads on the next request.
 */
export function applyThemePreference(next: ThemePreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const attribute = themeAttributeValue(next);
  if (attribute) root.setAttribute("data-theme", attribute);
  else root.removeAttribute("data-theme");
  // Secure is harmless over http://localhost and required in production.
  document.cookie = themeCookie(next, window.location.protocol === "https:");
}
