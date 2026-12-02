import { beforeEach, describe, expect, it, vi } from "vitest";

// Financials table cells typed in on the review: shown as written, for one
// month, locked with it, and never a figure.

const m = vi.hoisted(() => ({ row: null as { value: string } | null, period: vi.fn(), audit: vi.fn(), report: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/active-plan", () => ({ getActivePlan: vi.fn() }));
vi.mock("@/lib/review-data", () => ({ getReviewPlan: vi.fn() }));
vi.mock("@/lib/si-updates", () => ({ recordSiUpdate: vi.fn() }));
vi.mock("@/lib/review-report-data", () => ({ getReviewedReport: m.report, chartMonths: () => [] }));
vi.mock("@/lib/prisma", () => {
  const setting = {
    findUnique: async () => m.row,
    upsert: async ({ create }: { create: { value: string } }) => {
      m.row = { value: create.value };
    },
  };
  return { prisma: { setting, reviewPeriod: { findUnique: m.period }, $transaction: async (f: (tx: unknown) => unknown) => f({ setting }) } };
});

import { setTableCells } from "@/lib/review-edits";
import { applyTypedCells, parseTableCells } from "@/lib/review-table-cells";
import type { ReportTableRow } from "@/lib/review-report";

const editor = { id: "u-e", name: "Erin", role: "editor" };
const cell = (text: string, tone: string | null = null, was: { text: string; tone: string | null } | null = null, over: object = {}) => ({ metric: "user_review:rev", cell: "monthVsBudget", text, tone, was, ...over });
const save = (cells: unknown, actor = editor) => setTableCells(actor, { periodId: "2026-10", sectionId: "base-business", cells });
const stored = () => parseTableCells(m.row?.value)["base-business"]?.["user_review:rev"];

beforeEach(() => {
  vi.clearAllMocks();
  m.row = null;
  m.period.mockResolvedValue({ status: "DRAFT" });
  m.report.mockResolvedValue({ sections: [{ id: "base-business", rows: [{ metricKey: "user_review:rev" }], unlisted: [{ metricKey: "user_review:ttm" }] }] });
});

describe("setTableCells", () => {
  it("stores the text as written with its colour, audits it, and takes it off with a blank", async () => {
    expect(await save([cell("+5%", "POSITIVE"), cell("9", "POSITIVE", null, { cell: "monthActual" }), cell("1%", null, null, { metric: "user_review:ttm" })])).toEqual({ ok: true });
    expect(stored()?.monthVsBudget).toMatchObject({ text: "+5%", tone: "POSITIVE", by: "Erin" });
    expect(stored()?.monthActual?.tone).toBeNull();
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(await save([cell("", null, { text: "+5%", tone: "POSITIVE" })])).toEqual({ ok: true });
    expect(stored()?.monthVsBudget).toBeUndefined();
  });

  it("refuses viewers, published months, unknown lines and cells, and stale forms, without writing", async () => {
    expect((await save([cell("1")], { ...editor, role: "user" })).ok).toBe(false);
    m.period.mockResolvedValue({ status: "PUBLISHED" });
    expect(await save([cell("1")])).toEqual({ ok: false, error: expect.stringMatching(/published/) });
    m.period.mockResolvedValue({ status: "DRAFT" });
    expect((await save([cell("1", null, null, { metric: "other" })])).ok).toBe(false);
    expect((await save([cell("1", null, null, { cell: "label" })])).ok).toBe(false);
    expect((await save("x")).ok).toBe(false);
    expect((await setTableCells(editor, { periodId: "2026-10", sectionId: "x", cells: [cell("1")] })).ok).toBe(false);
    expect((await save([cell("1", null, { text: "older", tone: null })])).ok).toBe(false);
    expect(m.row).toBeNull();
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("applyTypedCells", () => {
  const none = { display: null, value: null };
  const row = { metricKey: "k", monthActual: { display: "$5", value: 5 }, monthVsBudget: { display: "+$1", value: 1, against: 4 }, monthVsPriorYear: none, ytdActual: none, ytdVsBudget: { display: "+$2", value: 2 }, ytdVsPriorYear: none } as unknown as ReportTableRow;
  const typed = (text: string) => ({ text, tone: null, by: "Erin", at: "" });

  it("replaces the cell and keeps the loaded text", () => {
    expect(applyTypedCells(row, { monthVsBudget: typed("+9%") }).monthVsBudget).toEqual({ display: "+9%", value: null, typed: { by: "Erin", tone: null, loaded: "+$1" } });
    expect(applyTypedCells(row, undefined)).toBe(row);
  });

  it("hides the comparisons calculated from an actual that was typed over, for that period only", () => {
    const out = applyTypedCells(row, { monthActual: typed("$6") });
    expect(out.monthVsBudget.display).toBeNull();
    expect(out.ytdVsBudget.display).toBe("+$2");
  });

  it("leaves out stored cells that can't be read", () => {
    expect(parseTableCells("{oops")).toEqual({});
    expect(parseTableCells('{"s":{"k":{"monthActual":{"text":""},"x":{"text":"1"},"ytdActual":{"text":"2","tone":"PINK"}}}}')).toEqual({ s: { k: { ytdActual: { text: "2", tone: null, by: "", at: "" } } } });
  });
});
