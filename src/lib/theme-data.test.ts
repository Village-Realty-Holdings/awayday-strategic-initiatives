import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  userId: null as string | null,
  row: null as { theme: string | null } | null,
  rowCalls: [] as string[],
  update: vi.fn(),
  findUnique: vi.fn(async () => ({ theme: null as string | null })),
  audit: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => (name === "awayday_theme" && m.cookie !== undefined ? { value: m.cookie } : undefined) }) }));
vi.mock("@/lib/session", () => ({
  getOptionalSessionUserId: async () => m.userId,
  getSessionUserRow: async (id: string) => {
    m.rowCalls.push(id);
    return m.row;
  },
  requireSession: m.requireSession,
}));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { update: m.update, findUnique: m.findUnique } } }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));

import { getThemePreference } from "./theme-data";
import { resolveThemePreference } from "./theme";
import { saveThemePreference } from "@/app/(app)/theme-actions";

beforeEach(() => {
  vi.clearAllMocks();
  m.cookie = undefined;
  m.userId = null;
  m.row = null;
  m.rowCalls = [];
  m.requireSession.mockResolvedValue({ user: { id: "u1" } });
});

describe("resolveThemePreference", () => {
  it("prefers the account's choice, and falls back to the cookie, then System", () => {
    expect(resolveThemePreference("dark", "light")).toBe("dark");
    expect(resolveThemePreference(null, "light")).toBe("light");
    expect(resolveThemePreference("neon", "light")).toBe("light");
    expect(resolveThemePreference(undefined, undefined)).toBe("system");
  });
});

describe("getThemePreference", () => {
  it("uses the cookie on a signed-out page, without reading any account", async () => {
    m.cookie = "dark";
    expect(await getThemePreference()).toBe("dark");
    expect(m.rowCalls).toEqual([]);
  });

  it("uses the signed-in account's saved theme over the cookie", async () => {
    m.cookie = "light";
    m.userId = "u1";
    m.row = { theme: "dark" };
    expect(await getThemePreference()).toBe("dark");
    expect(m.rowCalls).toEqual(["u1"]);
  });

  it("falls back to the cookie when the account has no theme saved yet", async () => {
    m.cookie = "light";
    m.row = { theme: null };
    expect(await getThemePreference("u1")).toBe("light");
  });
});

describe("saveThemePreference", () => {
  it("saves a valid choice on the caller's own account only", async () => {
    expect(await saveThemePreference("dark")).toEqual({ ok: true });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { theme: "dark" } });
    expect(m.audit).toHaveBeenCalledWith("u1", "UPDATE", "User", "u1", { before: { theme: null }, after: { theme: "dark" } });
    // Choosing the same theme again writes nothing.
    m.update.mockClear();
    m.findUnique.mockResolvedValueOnce({ theme: "dark" });
    expect(await saveThemePreference("dark")).toEqual({ ok: true });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("refuses anything that is not Light, Dark or System, writing nothing", async () => {
    expect(await saveThemePreference("<script>")).toEqual({ ok: false });
    expect(await saveThemePreference({ theme: "dark" })).toEqual({ ok: false });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("needs a session", async () => {
    m.requireSession.mockRejectedValue(new Error("REDIRECT /login"));
    await expect(saveThemePreference("light")).rejects.toThrow("REDIRECT");
    expect(m.update).not.toHaveBeenCalled();
  });
});
