import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ periods: vi.fn(), published: vi.fn(), doc: vi.fn(async (p: string) => ({ p })) }));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewPeriod: { findMany: m.periods } } }));
vi.mock("@/lib/review-snapshots", () => ({ getPublishedReview: m.published, reviewTextForAsk: async (p: string) => (await m.doc(p), `# DRAFT ${p}`) }));

import { askSystem, buildAskContext, monthsInQuestion, reviewSections } from "./ask";
import { askRole, helpFor } from "./ask-help";

const PERIODS = [
  { id: "2026-11", status: "DRAFT" },
  { id: "2026-10", status: "PUBLISHED" },
  { id: "2026-09", status: "PUBLISHED" },
];

beforeEach(() => {
  vi.clearAllMocks();
  m.periods.mockResolvedValue(PERIODS);
  m.published.mockImplementation(async (p: string) => ({ period: p, markdown: `# PUBLISHED ${p}`, publishedAt: null, publishedBy: null, snapshot: true }));
});

describe("monthsInQuestion", () => {
  const known = ["2026-11", "2026-10", "2026-09", "2025-10"];
  it("finds YYYY-MM, month names with or without a year, newest first", () => {
    expect(monthsInQuestion("compare 2026-09 and October", known)).toEqual(["2026-10", "2026-09"]);
    expect(monthsInQuestion("What happened in Oct 2025?", known)).toEqual(["2025-10"]);
    expect(monthsInQuestion("sept? no: september", known)).toEqual(["2026-09"]);
  });
  it("ignores months that don't exist and 'may' the verb", () => {
    expect(monthsInQuestion("What may slip in 2031-01?", known)).toEqual([]);
  });
});

describe("what each role may read", () => {
  it("roles: anything but admin or editor is a read-only user", () => {
    expect([askRole("admin"), askRole("editor"), askRole("viewer"), askRole(null)]).toEqual(["admin", "editor", "user", "user"]);
  });

  it("help: users never get editor or admin topics", () => {
    const ids = (r: "user" | "editor" | "admin") => helpFor(r).map((t) => t.id);
    expect(ids("user")).not.toEqual(expect.arrayContaining(["edit-mode"]));
    expect(ids("user").some((i) => ["edit-mode", "publish", "resources", "assistant", "admin"].includes(i))).toBe(false);
    expect(ids("editor")).toContain("edit-mode");
    expect(ids("editor").some((i) => ["publish", "resources", "assistant", "admin"].includes(i))).toBe(false);
    expect(ids("admin")).toEqual(expect.arrayContaining(["publish", "resources", "assistant", "admin"]));
  });

  it("a user gets the newest published review and never a draft, even when the question names it", async () => {
    expect((await reviewSections("user", "How are we doing?")).used).toEqual(["October 2026 review (published)"]);
    const named = await reviewSections("user", "What does the November review say?");
    expect(named.sections.map((s) => s.text).join()).not.toContain("DRAFT");
    expect(named.sections.map((s) => s.label)).toEqual(["review 2026-10 published", "note"]);
    expect(m.doc).not.toHaveBeenCalled();
  });

  it("editors and admins also get the newer draft, labelled as a draft", async () => {
    for (const role of ["editor", "admin"] as const) {
      const r = await reviewSections(role, "How are we doing?");
      expect(r.used).toEqual(["October 2026 review (published)", "November 2026 review (draft)"]);
      expect(r.sections[1].label).toContain("DRAFT");
    }
  });

  it("a named published month is read from its snapshot", async () => {
    const r = await reviewSections("user", "Compare September with October");
    expect(r.used).toEqual(["October 2026 review (published)", "September 2026 review (published)"]);
    expect(m.published).toHaveBeenCalledWith("2026-09");
  });

  it("the context has the role's help, the reviews and the portfolio; the prompt states the role's limits", async () => {
    const ctx = await buildAskContext("user", "How do I post an update?", "EBITDA: $1M");
    expect(ctx.sections.map((s) => s.label)).toEqual(["help", "review 2026-10 published", "portfolio (live)"]);
    expect(ctx.sections[0].text).toContain("Inbox");
    expect(ctx.sections[0].text).not.toContain("Each editable section is outlined");
    expect(ctx.sections[0].text).not.toContain("Publish…");
    expect(askSystem("user", "")).toContain("can't edit the review, publish, or open Admin or Resources");
  });
});
