import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  period: vi.fn(async () => ({ id: "2026-10" })),
  sourceFind: vi.fn(),
  sourceCreate: vi.fn(async () => ({ id: "src1" })),
  lastPriority: vi.fn(async () => ({ _max: { priority: 3 } })),
  byHash: vi.fn(async () => null as null | Record<string, unknown>),
  latest: vi.fn(async () => null as null | { id: string; version: number; contentHash: string; markdownFrom: string }),
  versionCreate: vi.fn(async (args: { data: { version: number } }) => ({ id: "v-new", version: args.data.version })),
  fileCreate: vi.fn(async () => ({ id: "file1" })),
  put: vi.fn(),
  audit: vi.fn(),
  policy: vi.fn(async () => "admins"),
  state: vi.fn(async () => ({})),
  plan: vi.fn(() => ({ period: "2026-10", diagnostics: [] as { severity: string; rule: string }[] })),
}));
vi.mock("@/lib/prisma", () => {
  const tx = { reviewSourceVersion: { findFirst: m.latest, create: m.versionCreate }, reviewSourceFile: { create: m.fileCreate } };
  return {
    prisma: {
      reviewPeriod: { findUnique: m.period },
      reviewSubmittedSource: { findUnique: m.sourceFind, create: m.sourceCreate, aggregate: m.lastPriority },
      reviewSourceVersion: { findFirst: m.latest, findUnique: m.byHash },
      $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
    },
  };
});
vi.mock("@/lib/storage", () => ({ putAttachment: m.put }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-brief-submissions", () => ({ getBriefSubmissionPolicy: m.policy }));
vi.mock("@/lib/review-brief-state", () => ({ loadBriefState: m.state }));
vi.mock("@/lib/review-brief-plan", () => ({ planReviewBrief: m.plan }));

import { submitReviewSource } from "./review-submitted-sources";

const admin = { id: "u1", name: "Ada", role: "admin" };
const html = (s = "<title>October results</title><h1>October</h1><script>x()</script>") => ({ name: "October.html", bytes: new TextEncoder().encode(s) });

describe("submitting a review source", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is admin-only, and over MCP also needs the sending switch on", async () => {
    for (const role of ["editor", "member", null]) expect(await submitReviewSource({ ...admin, role }, { period: "2026-10", file: html() }, "APP")).toMatchObject({ ok: false, status: 403 });
    m.policy.mockResolvedValueOnce("off");
    expect(await submitReviewSource(admin, { period: "2026-10", file: html() }, "MCP")).toMatchObject({ ok: false, status: 403 });
    expect(m.put).not.toHaveBeenCalled();
  });

  it("refuses unknown months, file types, oversize files, files that are not what they say, and empty submissions before storing anything", async () => {
    expect(await submitReviewSource(admin, { period: "2026-13", file: html() }, "APP")).toMatchObject({ ok: false });
    m.period.mockResolvedValueOnce(null as never);
    expect(await submitReviewSource(admin, { period: "2026-11", file: html() }, "APP")).toMatchObject({ ok: false, status: 404 });
    expect(await submitReviewSource(admin, { period: "2026-10", file: { name: "x.svg", bytes: new Uint8Array([1]) } }, "APP")).toMatchObject({ ok: false });
    expect(await submitReviewSource(admin, { period: "2026-10", file: { name: "x.pdf", bytes: new Uint8Array(25 * 1024 * 1024 + 1) } }, "APP")).toMatchObject({ ok: false, status: 413 });
    // A file whose content contradicts its Office extension is refused.
    expect(await submitReviewSource(admin, { period: "2026-10", file: { name: "deck.pptx", bytes: new TextEncoder().encode("not a zip") } }, "APP")).toMatchObject({ ok: false });
    expect(await submitReviewSource(admin, { period: "2026-10" }, "APP")).toMatchObject({ ok: false });
    expect(m.put).not.toHaveBeenCalled();
  });

  it("stores HTML as an octet-stream download and keeps the app's Markdown (no script text), as version 1 that needs values read", async () => {
    const r = await submitReviewSource(admin, { period: "2026-10", file: html() }, "APP");
    expect(r).toMatchObject({ ok: true, version: 1, unchanged: false, markdownFrom: "converted", needsValues: true });
    // A new Resource starts last in the priority list.
    expect(m.sourceCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ title: "October results", kind: "html", priority: 4 }) }));
    expect(m.put).toHaveBeenCalledTimes(1);
    const [[key, stored]] = m.put.mock.calls as unknown as [string, File][];
    expect(key).toMatch(/^review-sources\/2026-10\/.+-October\.html$/);
    expect(stored.type).toBe("application/octet-stream");
    const data = (m.versionCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ version: 1, periodId: "2026-10", markdown: "# October", markdownFrom: "converted", via: "APP", originalFileId: "file1", valuesFrom: null, fileHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(data).not.toHaveProperty("screenshotFileId");
  });

  it("lints the values against the app's data and refuses errors or another month", async () => {
    m.plan.mockReturnValueOnce({ period: "2026-10", diagnostics: [{ severity: "error", rule: "metric-unknown" }] });
    expect(await submitReviewSource(admin, { period: "2026-10", file: html(), values: "---\nperiod: 2026-10\n---" }, "APP")).toMatchObject({ ok: false, diagnostics: [expect.anything()] });
    m.plan.mockReturnValueOnce({ period: "2026-09", diagnostics: [] });
    expect(await submitReviewSource(admin, { period: "2026-10", file: html(), values: "x" }, "APP")).toMatchObject({ ok: false });
    // A published month's warning is not an error here: nothing is applied.
    m.plan.mockReturnValueOnce({ period: "2026-10", diagnostics: [{ severity: "error", rule: "month-published" }] });
    expect(await submitReviewSource(admin, { period: "2026-10", file: html(), values: "x" }, "APP")).toMatchObject({ ok: true });
  });

  it("adds a version to a Resource (any month); the same content again for the month adds none; the chat's suggestions are not a Resource", async () => {
    m.sourceFind.mockResolvedValue({ id: "src1", kind: "html" });
    m.latest.mockResolvedValue({ id: "v2", version: 2, contentHash: "other", markdownFrom: "converted" });
    expect(await submitReviewSource(admin, { period: "2026-10", sourceId: "src1", file: html() }, "APP")).toMatchObject({ ok: true, version: 3, unchanged: false });
    const hash = (m.versionCreate.mock.calls[0][0] as unknown as { data: { contentHash: string } }).data.contentHash;
    m.latest.mockResolvedValue({ id: "v3", version: 3, contentHash: hash, markdownFrom: "converted" });
    m.put.mockClear();
    expect(await submitReviewSource(admin, { period: "2026-10", sourceId: "src1", file: html() }, "APP")).toMatchObject({ ok: true, version: 3, unchanged: true });
    expect(m.put).not.toHaveBeenCalled();
    m.sourceFind.mockResolvedValue({ id: "src1", kind: "chat" });
    expect(await submitReviewSource(admin, { period: "2026-10", sourceId: "src1", file: html() }, "APP")).toMatchObject({ ok: false, status: 404 });
  });

  it("stores a file once: the same bytes again (any Resource, any month) return the version that holds them, uploading nothing", async () => {
    m.byHash.mockResolvedValueOnce({ id: "v9", version: 2, sourceId: "src7", periodId: "2026-09", markdownFrom: "converted" });
    const r = await submitReviewSource(admin, { period: "2026-10", file: html() }, "APP");
    expect(r).toMatchObject({ ok: true, duplicate: true, unchanged: true, sourceId: "src7", versionId: "v9", version: 2, period: "2026-09" });
    const { createHash } = await import("node:crypto");
    expect(m.byHash).toHaveBeenCalledWith(expect.objectContaining({ where: { fileHash: createHash("sha256").update(html().bytes).digest("hex") } }));
    expect(m.put).not.toHaveBeenCalled();
    expect(m.versionCreate).not.toHaveBeenCalled();
  });

  it("two uploads of the same file at once: the unique index lets one in, the other gets the stored version", async () => {
    m.byHash.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "v1", version: 1, sourceId: "src1", periodId: "2026-10", markdownFrom: "converted" });
    m.versionCreate.mockRejectedValueOnce(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    expect(await submitReviewSource(admin, { period: "2026-10", file: html() }, "APP")).toMatchObject({ ok: true, duplicate: true, versionId: "v1" });
  });

  it("keeps the sender's Markdown over the app's, and a file the app cannot read is stored with the reason", async () => {
    expect(await submitReviewSource(admin, { period: "2026-10", file: html(), markdown: "# Mine" }, "APP")).toMatchObject({ markdownFrom: "client" });
    const pdf = await submitReviewSource(admin, { period: "2026-10", file: { name: "pack.pdf", bytes: new Uint8Array([1]) } }, "APP");
    expect(pdf).toMatchObject({ ok: true, markdownFrom: "none", needsValues: false, problem: expect.any(String) });
  });
});
