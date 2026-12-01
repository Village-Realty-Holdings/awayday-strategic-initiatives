import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  fileCreate: vi.fn(async () => ({ id: "f1" })),
  audit: vi.fn(),
  put: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    reviewSource: { findUnique: m.findUnique, update: m.update },
    $transaction: async (fn: (tx: unknown) => unknown) => fn({ reviewSourceFile: { create: m.fileCreate }, reviewSource: { update: m.update } }),
  },
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/storage", () => ({ putAttachment: m.put }));

import { attachSourceFile, detachSource, parseSourceLink, setSourceLink } from "./review-source-attach";

const admin = { id: "u1", name: "Ada", role: "admin" };
const editor = { id: "u2", name: "Ed", role: "editor" };
const pdf = (name = "Flash EBITDA.pdf", size = 10) => new File([new Uint8Array(size)], name, { type: "text/html" });
const S1 = { id: "rs1", key: "S1", title: "Finance pack", kind: "note", location: "location not given" };

describe("attaching review source documents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.findUnique.mockResolvedValue(S1);
  });

  it("is for admins only: editors and members are refused before anything is stored", async () => {
    for (const actor of [editor, { id: "u3", name: "Mo", role: "member" }]) {
      expect(await attachSourceFile(actor, { period: "2026-10", key: "S1", file: pdf() })).toMatchObject({ ok: false, status: 403 });
      expect(await setSourceLink(actor, { period: "2026-10", key: "S1", url: "https://contoso.sharepoint.com/a" })).toMatchObject({ ok: false, status: 403 });
      expect(await detachSource(actor, { period: "2026-10", key: "S1" })).toMatchObject({ ok: false, status: 403 });
    }
    expect(m.put).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });

  it("uploads to review-sources/<period>/, types the file from its extension, points the source at it and audits both", async () => {
    const result = await attachSourceFile(admin, { period: "2026-10", key: "S1", file: pdf() });
    expect(result).toMatchObject({ ok: true, kind: "r2", filename: "Flash EBITDA.pdf" });
    const [key, stored] = m.put.mock.calls[0];
    expect(key).toMatch(/^review-sources\/2026-10\/[0-9a-f-]{36}-Flash-EBITDA\.pdf$/);
    expect(stored.type).toBe("application/pdf");
    expect(m.update).toHaveBeenCalledWith({ where: { id: "rs1" }, data: { kind: "r2", location: key } });
    expect(m.audit.mock.calls.map((c) => [c[1], c[2]])).toEqual([["CREATE", "ReviewSourceFile"], ["UPDATE", "ReviewSource"]]);
  });

  it("refuses bad months, keys, empty, oversized and disallowed files", async () => {
    expect(await attachSourceFile(admin, { period: "../x", key: "S1", file: pdf() })).toMatchObject({ ok: false, status: 400 });
    expect(await attachSourceFile(admin, { period: "2026-10", key: "S1; drop", file: pdf() })).toMatchObject({ ok: false, status: 400 });
    expect(await attachSourceFile(admin, { period: "2026-10", key: "S1", file: "nope" })).toMatchObject({ ok: false, status: 400 });
    expect(await attachSourceFile(admin, { period: "2026-10", key: "S1", file: pdf("a.pdf", 0) })).toMatchObject({ ok: false, status: 400 });
    expect(await attachSourceFile(admin, { period: "2026-10", key: "S1", file: pdf("a.pdf", 25 * 1024 * 1024 + 1) })).toMatchObject({ ok: false, status: 413 });
    for (const name of ["page.html", "logo.svg", "x.constructor", "noext"]) {
      expect(await attachSourceFile(admin, { period: "2026-10", key: "S1", file: pdf(name) })).toMatchObject({ ok: false, status: 400 });
    }
    expect(m.put).not.toHaveBeenCalled();
  });

  it("needs the source to be on the review (the brief applied) first", async () => {
    m.findUnique.mockResolvedValue(null);
    expect(await attachSourceFile(admin, { period: "2026-10", key: "S9", file: pdf() })).toMatchObject({ ok: false, status: 409 });
    expect(m.put).not.toHaveBeenCalled();
  });

  it("saves https SharePoint and other links, refusing anything else", async () => {
    expect(await setSourceLink(admin, { period: "2026-10", key: "S1", url: " https://contoso.sharepoint.com/sites/f/pack.xlsx " })).toMatchObject({ ok: true, kind: "sharepoint" });
    expect(m.update).toHaveBeenLastCalledWith({ where: { id: "rs1" }, data: { kind: "sharepoint", location: "https://contoso.sharepoint.com/sites/f/pack.xlsx" } });
    expect(parseSourceLink("https://example.com/a")).toEqual({ kind: "link", location: "https://example.com/a" });
    for (const bad of ["http://contoso.sharepoint.com/a", "javascript:alert(1)", "https://user:pw@example.com/", "not a url", "", 42]) expect(parseSourceLink(bad)).toBeNull();
  });

  it("detaching makes the source a note again and leaves a note untouched", async () => {
    m.findUnique.mockResolvedValueOnce({ ...S1, kind: "r2", location: "review-sources/2026-10/x-a.pdf" });
    expect(await detachSource(admin, { period: "2026-10", key: "S1" })).toMatchObject({ ok: true, kind: "note" });
    expect(m.update).toHaveBeenCalledWith({ where: { id: "rs1" }, data: { kind: "note", location: null } });
    m.update.mockClear();
    expect(await detachSource(admin, { period: "2026-10", key: "S1" })).toMatchObject({ ok: true });
    expect(m.update).not.toHaveBeenCalled();
  });
});
