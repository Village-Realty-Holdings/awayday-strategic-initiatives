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

  it("every exported server action calls a guard that checks app access, itself or through a helper of its file that does", () => {
    const actions = all.filter((f) => /^["']use server["'];?/m.test(f.text));
    expect(actions.length).toBeGreaterThan(10);
    // A guard named in a comment guards nothing.
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    const unguarded: string[] = [];
    let seen = 0;
    for (const f of actions) {
      const text = code(f.text);
      // Top-level declarations, each with its body (up to the next one).
      const parts = text.split(/^(?=(?:export\s+)?(?:async\s+)?function\s+\w+|(?:export\s+)?const\s+\w+\s*=)/m);
      const name = (part: string) => /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)/.exec(part)?.slice(1).find(Boolean);
      const helpers = parts.filter((p) => !p.startsWith("export") && APP_GUARD.test(p)).map(name).filter((n): n is string => !!n);
      const viaHelper = helpers.length > 0 ? new RegExp(`\\b(?:${helpers.join("|")})\\(`) : null;
      for (const part of parts.filter((p) => /^export\s+(?:async\s+function|const\s+\w+\s*=\s*(?:async|\w+\())/.test(p))) {
        seen++;
        if (!APP_GUARD.test(part) && !(viaHelper && viaHelper.test(part))) unguarded.push(`${f.path}: ${name(part)}`);
      }
    }
    expect(seen).toBeGreaterThan(80);
    expect(unguarded).toEqual([]);
  });
});
