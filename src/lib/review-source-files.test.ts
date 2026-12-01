import { beforeEach, describe, expect, it, vi } from "vitest";
import { reviewSourceFileError, reviewSourceKey } from "./review-source-files";

describe("review source files", () => {
  it("keeps upload names out of the key's path", () => {
    expect(reviewSourceKey("2026-10", "id1", "Reporting Pack vFinal.pdf")).toBe("review-sources/2026-10/id1-Reporting-Pack-vFinal.pdf");
    expect(reviewSourceKey("2026-10", "id1", "../../etc/passwd")).toBe("review-sources/2026-10/id1-etc-passwd");
    expect(reviewSourceKey("2026-10", "id1", "///")).toBe("review-sources/2026-10/id1-file");
  });
  it("accepts documents and refuses empty, oversized and active files", () => {
    expect(reviewSourceFileError({ name: "pack.pdf", size: 10 })).toBeNull();
    expect(reviewSourceFileError({ name: "pack.xlsb", size: 10 })).toBeNull();
    expect(reviewSourceFileError({ name: "pack.pdf", size: 0 })).toBe("empty");
    expect(reviewSourceFileError({ name: "pack.pdf", size: 26 * 1024 * 1024 })).toBe("size");
    for (const name of ["page.html", "logo.svg", "run.js", "noextension"]) expect(reviewSourceFileError({ name, size: 10 })).toBe("type");
  });
});

const m = vi.hoisted(() => ({
  role: "admin",
  put: vi.fn(),
  upsert: vi.fn(),
  create: vi.fn(async () => ({ id: "f1", filename: "pack.pdf" })),
  audit: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/flash", () => ({ flash: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/storage", () => ({ putAttachment: m.put }));
vi.mock("@/lib/review-brief-apply", () => ({ applyReviewBrief: vi.fn(), previewReviewBrief: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async (options?: { role?: string }) => {
    if (options?.role === "admin" && m.role !== "admin") throw new Error("FORBIDDEN");
    return { user: { id: "u1", name: "Ada", role: m.role } };
  }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { reviewPeriod: { upsert: m.upsert }, reviewSourceFile: { create: m.create } } }));

import { uploadReviewSourceAction } from "@/app/(app)/admin/review-brief/actions";

const form = (period: string, file: File) => {
  const fd = new FormData();
  fd.set("period", period);
  fd.set("file", file);
  return fd;
};

describe("uploadReviewSourceAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.role = "admin";
  });
  it("stores the file under review-sources/ with the allowlisted type, records and audits it", async () => {
    await expect(uploadReviewSourceAction(form("2026-10", new File(["x"], "pack.pdf", { type: "text/html" })))).rejects.toThrow("REDIRECT /admin/review-brief?period=2026-10#files");
    const [key, stored] = m.put.mock.calls[0] as [string, File];
    expect(key).toMatch(/^review-sources\/2026-10\/[0-9a-f-]{36}-pack\.pdf$/);
    expect(stored.type).toBe("application/pdf");
    expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ periodId: "2026-10", storageKey: key, contentType: "application/pdf" }) });
    expect(m.audit).toHaveBeenCalledWith("u1", "CREATE", "ReviewSourceFile", "f1", expect.anything());
  });
  it("refuses non-admins, bad months and active files without storing anything", async () => {
    m.role = "editor";
    await expect(uploadReviewSourceAction(form("2026-10", new File(["x"], "pack.pdf")))).rejects.toThrow("FORBIDDEN");
    m.role = "admin";
    await expect(uploadReviewSourceAction(form("Oct", new File(["x"], "pack.pdf")))).rejects.toThrow("error=period");
    await expect(uploadReviewSourceAction(form("2026-10", new File(["<script>"], "page.html")))).rejects.toThrow("error=type");
    expect(m.put).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
});
