// The screens visited in this tab, newest last, so "Back" can return to the
// last one instead of a fixed parent. Kept in sessionStorage: it survives a
// full page load and belongs to the tab.

const KEY = "si-screens";
const MAX = 30;
// Result messages of a save; going back must not show them again.
const ONE_SHOT = ["draft", "conflict", "error"];

const pathOf = (href: string) => href.split(/[?#]/)[0];
const isForm = (href: string) => /\/(edit|new)$/.test(pathOf(href));

/** The stack after showing `href`. Forms are dropped once left, and returning to the previous screen pops. */
export function visit(stack: readonly string[], href: string): string[] {
  const path = pathOf(href);
  const top = stack.at(-1);
  if (top !== undefined && pathOf(top) === path) {
    // Same screen: only its query may have changed.
    return top.split("#")[0] === href ? [...stack] : [...stack.slice(0, -1), href];
  }
  const past = top !== undefined && isForm(top) ? stack.slice(0, -1) : [...stack];
  const beneath = past.at(-1);
  if (beneath !== undefined && pathOf(beneath) === path) return [...past.slice(0, -1), href];
  // Back from a screen that is still on the stack: drop it.
  if (pathOf(past.at(-2) ?? "") === path) return [...past.slice(0, -2), href];
  return [...past, href].slice(-MAX);
}

/** The screen before `path`, or null when this tab has none. */
export function screenBefore(stack: readonly string[], path: string): string | null {
  const top = stack.at(-1);
  if (top === undefined) return null;
  return (pathOf(top) === path ? stack.at(-2) : top) ?? null;
}

/** The address to remember for a screen: no one-shot messages. */
export function screenHref(path: string, query: string): string {
  const params = new URLSearchParams(query);
  for (const k of ONE_SHOT) params.delete(k);
  const rest = params.toString();
  return rest ? `${path}?${rest}` : path;
}

export function parseStack(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list) ? list.filter((h): h is string => typeof h === "string" && /^\/(?![/\\])/.test(h)) : [];
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();

export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function readRaw(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function write(stack: string[]) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(stack));
  } catch {
    // Storage off: Back uses its fixed link.
  }
  listeners.forEach((fn) => fn());
}

export function recordVisit(href: string) {
  write(visit(parseStack(readRaw()), href));
}

/** Going back to this screen lands on `hash` (an SI card on the review), by the page's Back or the browser's. */
export function returnTo(hash: string) {
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", `${pathname}${search}#${hash}`);
  const stack = parseStack(readRaw());
  const top = stack.at(-1);
  if (top !== undefined && pathOf(top) === pathname) write([...stack.slice(0, -1), `${top.split("#")[0]}#${hash}`]);
}
