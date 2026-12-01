import { prerender } from "react-dom/static";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/dev-testing/dev-testing-tool", () => ({ DevTestingTool: () => null }));
vi.mock("@/components/flash-toaster", () => ({ FlashToaster: () => null }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));

import { canScrollWithin, wheelPixels } from "./sidebar-wheel";
import { AppShell } from "./app-shell";

type Fake = { overflowY: string; scrollTop: number; clientHeight: number; scrollHeight: number; parentElement: Fake | null };
const el = (overflowY: string, scrollTop: number, clientHeight: number, scrollHeight: number, parentElement: Fake | null = null): Fake => ({ overflowY, scrollTop, clientHeight, scrollHeight, parentElement });

afterEach(() => vi.unstubAllGlobals());

describe("sidebar wheel", () => {
  it("converts line and page deltas to pixels", () => {
    expect(wheelPixels({ deltaY: 120, deltaMode: 0 }, 800)).toBe(120);
    expect(wheelPixels({ deltaY: 3, deltaMode: 1 }, 800)).toBe(48);
    expect(wheelPixels({ deltaY: 1, deltaMode: 2 }, 800)).toBe(800);
  });

  it("lets the sidebar's own scroller keep a scroll it can take, and hands the rest on", () => {
    vi.stubGlobal("getComputedStyle", (n: Fake) => ({ overflowY: n.overflowY }));
    const aside = el("visible", 0, 900, 900);
    const list = el("auto", 0, 300, 600, aside); // nav list taller than its box
    const link = el("visible", 0, 20, 20, list);
    const as = (f: Fake) => f as unknown as Element;
    expect(canScrollWithin(as(link), as(aside), 100)).toBe(true); // can scroll down
    expect(canScrollWithin(as(link), as(aside), -100)).toBe(false); // already at the top
    list.scrollTop = 300;
    expect(canScrollWithin(as(link), as(aside), 100)).toBe(false); // at the bottom
    const short = el("auto", 0, 300, 300, aside); // the usual case: nav fits
    expect(canScrollWithin(as(el("visible", 0, 20, 20, short)), as(aside), 100)).toBe(false);
  });
});

describe("AppShell sidebar", () => {
  it("has no Settings or Admin links; they are in the account menu", async () => {
    const { prelude } = await prerender(<AppShell user={{ name: "Ada Lovelace", role: "admin" }}>page</AppShell>);
    const html = await new Response(prelude).text();
    const aside = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(aside).toContain('href="/inbox"');
    expect(aside).not.toContain('href="/settings"');
    expect(aside).not.toContain('href="/admin"');
  });
});
