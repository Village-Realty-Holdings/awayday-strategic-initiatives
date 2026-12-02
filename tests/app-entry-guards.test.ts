import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Every page and server action of the app checks app access itself. The (app)
// layout's check doesn't cover them: a server action runs without the layout,
// and a page is rendered alone when the request says its layouts are already
// on screen. A guard that reads only the session (requireSession, requireEditor)
// lets through someone whose Strategic Initiatives access was withdrawn.
const ROOT = join(__dirname, "..", "src", "app", "(app)");
// Account pages and actions, for anyone signed in, whatever apps they hold; and the local testing tool, which is off on
// every deployment (lib/dev-testing.ts) and switches accounts, so it can't ask for one account's access.
const ACCOUNT = ["settings/", "theme-actions.ts", "dev-testing-actions.ts"];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}
const all = files(ROOT)
  .map((f) => ({ path: relative(ROOT, f), text: readFileSync(f, "utf8") }))
  .filter((f) => !/\.test\.tsx?$/.test(f.path) && !ACCOUNT.some((a) => f.path.startsWith(a)));

const APP_GUARD = /\b(requireApp\("initiatives"\)|requireAppEditor\(\)|requireAdmin\(\)|requireSession\(\{ role: "admin" \}\))/;
const SESSION_ONLY = /\b(requireSession\(\)|requireEditor\(\))/;

describe("app entry guards", () => {
  it("every page calls a guard that checks app access", () => {
    const pages = all.filter((f) => f.path.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThan(30);
    expect(pages.filter((f) => !APP_GUARD.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it("no page or server action relies on a guard that reads only the session", () => {
    const entries = all.filter((f) => f.path.endsWith("page.tsx") || /^["']use server["'];?/m.test(f.text));
    expect(entries.filter((f) => SESSION_ONLY.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it("every server action file calls a guard that checks app access", () => {
    const actions = all.filter((f) => /^["']use server["'];?/m.test(f.text));
    expect(actions.length).toBeGreaterThan(10);
    expect(actions.filter((f) => !APP_GUARD.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
