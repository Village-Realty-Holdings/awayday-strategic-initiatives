import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findMany: vi.fn(async () => []), write: vi.fn(), version: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewSubmittedSource: { findMany: m.findMany }, reviewSourceVersion: { findUnique: m.version }, reviewFieldDecision: { findMany: vi.fn(async () => []) }, kpiObservation: { findMany: vi.fn(async () => []) }, setting: { findUnique: vi.fn(async () => null) } } }));
vi.mock("@/lib/review-brief-state", () => ({ loadBriefState: vi.fn(async () => null) }));
vi.mock("@/lib/review-brief-apply", () => ({ writeBriefPlan: m.write }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { decideFields, acceptVersionFields } from "./review-field-decisions";

describe("choosing field values", () => {
  it("is admin-only and reads nothing for anyone else", async () => {
    for (const role of ["editor", "member", null]) expect(await decideFields({ id: "u", name: "U", role }, { period: "2026-10", acceptSingle: true })).toMatchObject({ ok: false, status: 403 });
    expect(m.findMany).not.toHaveBeenCalled();
  });

  it("refuses a pick no source offers, and writes nothing", async () => {
    expect(await decideFields({ id: "u", name: "U", role: "admin" }, { period: "2026-10", picks: [{ field: "figure:x", versionId: "v" }] })).toMatchObject({ ok: false, status: 409 });
    expect(await decideFields({ id: "u", name: "U", role: "admin" }, { period: "bad" })).toMatchObject({ ok: false, status: 400 });
    expect(m.write).not.toHaveBeenCalled();
  });
});

describe("acceptVersionFields (the review assistant's suggestions)", () => {
  const admin = { id: "u1", name: "Ada", role: "admin" };
  it("is for admins, and only for the chat's own suggestion briefs in that month", async () => {
    expect(await acceptVersionFields({ ...admin, role: "editor" }, "2026-10", "c1", ["f"])).toMatchObject({ ok: false, status: 403 });
    m.version.mockResolvedValueOnce({ id: "v1", periodId: "2026-10", version: 1, fileName: "p.pdf", values: "---", source: { title: "Pack", kind: "pdf" } });
    expect(await acceptVersionFields(admin, "2026-10", "v1", ["f"])).toMatchObject({ ok: false, status: 404 });
    m.version.mockResolvedValueOnce({ id: "c1", periodId: "2026-09", version: 1, fileName: "chat.md", values: "---", source: { title: "AI chat", kind: "chat" } });
    expect(await acceptVersionFields(admin, "2026-10", "c1", ["f"])).toMatchObject({ ok: false, status: 404 });
    expect(m.write).not.toHaveBeenCalled();
  });
});
