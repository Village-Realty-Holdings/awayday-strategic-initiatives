import { describe, expect, it } from "vitest";
import { parseStack, screenBefore, screenHref, visit } from "./last-screen";

const walk = (...hrefs: string[]) => hrefs.reduce<string[]>((s, h) => visit(s, h), []);
const back = (stack: string[], path: string) => screenBefore(stack, path);

describe("last screen", () => {
  it("goes back to the screen the charter was opened from, with its query", () => {
    expect(back(walk("/admin/initiatives", "/?period=2026-10", "/initiatives/a"), "/initiatives/a")).toBe("/?period=2026-10");
    expect(back(walk("/initiatives/a", "/initiatives/b"), "/initiatives/b")).toBe("/initiatives/a");
  });

  it("keeps the open charter (hash) of the screen it goes back to", () => {
    const stack = visit(["/?period=2026-10#charter-a"], "/initiatives/a");
    expect(back(stack, "/initiatives/a")).toBe("/?period=2026-10#charter-a");
  });

  it("walks back one screen at a time instead of bouncing", () => {
    let s = walk("/", "/initiatives/a", "/initiatives/b");
    s = visit(s, "/initiatives/a");
    expect(s).toEqual(["/", "/initiatives/a"]);
    expect(back(s, "/initiatives/a")).toBe("/");
  });

  it("skips a form after saving, cancelling or leaving it", () => {
    expect(walk("/", "/initiatives/a", "/admin/initiatives/a/edit", "/initiatives/a")).toEqual(["/", "/initiatives/a"]);
    expect(walk("/admin/initiatives", "/admin/initiatives/new", "/initiatives/n")).toEqual(["/admin/initiatives", "/initiatives/n"]);
    const onForm = walk("/admin/initiatives", "/admin/initiatives/a/edit");
    expect(back(onForm, "/admin/initiatives/a/edit")).toBe("/admin/initiatives");
  });

  it("goes from a saved form back past the charter it opened from", () => {
    const s = walk("/admin/initiatives", "/admin/initiatives/a/edit", "/initiatives/a");
    expect(back(s, "/initiatives/a")).toBe("/admin/initiatives");
  });

  it("updates the query of the screen it is on, and has no last screen on a first visit", () => {
    expect(walk("/", "/?period=2026-09")).toEqual(["/?period=2026-09"]);
    expect(back(walk("/initiatives/a"), "/initiatives/a")).toBeNull();
    expect(back([], "/initiatives/a")).toBeNull();
  });

  it("drops one-shot messages and ignores stored values that are not in-app paths", () => {
    expect(screenHref("/initiatives/a", "draft=saved&tab=x")).toBe("/initiatives/a?tab=x");
    expect(parseStack('["/a","//evil.example","/\\\\evil","https://x",3]')).toEqual(["/a"]);
    expect(parseStack("nope")).toEqual([]);
  });
});
