import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("@/app/(app)/theme-actions", () => ({ saveThemePreference: vi.fn(async () => ({ ok: true })) }));

import { chooseTheme, initials, UserMenu, UserMenuPanel } from "./user-menu";

const noop = () => {};

describe("UserMenu", () => {
  it("shows the avatar and an accessible name on the top-right trigger", () => {
    const html = renderToStaticMarkup(<UserMenu user={{ name: "Ada Lovelace", role: "admin" }} theme="system" />);
    expect(html).toContain('aria-label="Account menu for Ada Lovelace"');
    expect(html).toContain(">AL<");
  });

  it("offers Light, Dark and System with the saved choice checked, then Settings and sign out", () => {
    const html = renderToStaticMarkup(<UserMenuPanel user={{ name: "Ada", email: "ada@example.com", role: "member" }} theme="dark" onTheme={noop} onSignOut={noop} />);
    expect(html).toContain('aria-label="Colour theme"');
    expect(html.match(/role="radio"/g)).toHaveLength(3);
    // One row: a horizontal segmented control, not three menu items.
    expect(html).toContain("data-theme-row");
    expect(html).toContain('aria-orientation="horizontal"');
    for (const label of ["Light", "Dark", "System"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toMatch(/aria-checked="true"[^>]*value="dark"|value="dark"[^>]*aria-checked="true"/);
    expect(html).toContain('href="/settings"');
    expect(html).toContain("Sign out");
    expect(html).toContain("ada@example.com");
  });

  it("links Admin only for admins, and has no app switcher", () => {
    const member = renderToStaticMarkup(<UserMenuPanel user={{ name: "Ada", role: "member" }} theme="system" onTheme={noop} onSignOut={noop} />);
    const admin = renderToStaticMarkup(<UserMenuPanel user={{ name: "Ada", role: "admin" }} theme="system" onTheme={noop} onSignOut={noop} />);
    expect(member).not.toContain('href="/admin"');
    expect(admin).toContain('href="/admin"');
    expect(admin).not.toMatch(/switch app/i);
  });

  it("escapes the user's name and makes initials", () => {
    expect(renderToStaticMarkup(<UserMenuPanel user={{ name: "<b>x</b>" }} theme="light" onTheme={noop} onSignOut={noop} />)).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(initials("Ada King Lovelace")).toBe("AL");
    expect(initials("  ")).toBe("?");
  });

  it("saves a theme choice on the account as well as in the cookie", async () => {
    const save = vi.fn(async () => ({ ok: true }));
    chooseTheme("dark", save);
    expect(save).toHaveBeenCalledWith("dark");
    // A failed save is swallowed: the cookie already holds the choice on this device.
    const failing = vi.fn(async () => Promise.reject(new Error("offline")));
    expect(() => chooseTheme("light", failing)).not.toThrow();
    await Promise.resolve();
  });
});
