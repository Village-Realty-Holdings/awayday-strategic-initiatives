import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BriefState } from "./review-brief-plan";

const m = vi.hoisted(() => ({
  policy: null as { value: string } | null,
  state: null as unknown,
  create: vi.fn(async () => ({ id: "sub1" })),
  upsertPeriod: vi.fn(),
  upsertSetting: vi.fn(),
  audit: vi.fn(),
  role: "admin",
  period: { id: "2026-10" } as { id: string } | null,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    setting: { findUnique: vi.fn(async () => m.policy), upsert: m.upsertSetting },
    reviewPeriod: { upsert: m.upsertPeriod, findUnique: vi.fn(async () => m.period) },
    reviewBriefSubmission: { create: m.create },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/review-brief-state", () => ({ loadBriefState: vi.fn(async () => m.state) }));
vi.mock("@/lib/flash", () => ({ flash: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/storage", () => ({ putAttachment: vi.fn() }));
vi.mock("@/lib/review-brief-apply", () => ({ applyReviewBrief: vi.fn(), previewReviewBrief: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async (options?: { role?: string }) => {
    if (options?.role === "admin" && m.role !== "admin") throw new Error("FORBIDDEN");
    return { user: { id: "u1", name: "Ada", role: m.role } };
  }),
}));

import { canSubmitBrief, DEFAULT_BRIEF_SUBMISSION_POLICY, parseBriefSubmissionPolicy, submitReviewBrief } from "./review-brief-submissions";
import { setBriefSubmissionPolicyAction } from "@/app/(app)/admin/review-brief/actions";

const STATE: BriefState = {
  period: "2026-10",
  published: false,
  details: { preparedBy: null, dataAsOf: null, meetingDate: null },
  areas: [],
  soWhats: {},
  citations: {},
  statuses: {},
  sources: [],
  metrics: [],
  populations: [],
  observations: [],
  sourceFiles: [],
  appRefs: [],
};

const BRIEF = "---\nperiod: 2026-10\n---\n\n# Sources\n- [S1] Finance pack https://example.com/pack\n\n# Summary\nsources: S1\n- Revenue beat budget. Fees held it up.\n";
const admin = { id: "u1", name: "Ada", role: "admin" };
const editor = { id: "u2", name: "Eve", role: "editor" };

beforeEach(() => {
  vi.clearAllMocks();
  m.policy = null;
  m.state = STATE;
  m.role = "admin";
});

describe("who can send a brief", () => {
  it("lets admins send until an admin changes the setting", () => {
    expect(DEFAULT_BRIEF_SUBMISSION_POLICY).toBe("admins");
    expect(parseBriefSubmissionPolicy(undefined)).toBe("admins");
    expect(parseBriefSubmissionPolicy(null)).toBe("admins");
    expect(parseBriefSubmissionPolicy("everyone")).toBe("admins");
    expect(parseBriefSubmissionPolicy("off")).toBe("off");
    expect(canSubmitBrief("off", "admin")).toBe(false);
    expect(canSubmitBrief("admins", "admin")).toBe(true);
    expect(canSubmitBrief("admins", "editor")).toBe(false);
    expect(canSubmitBrief("editors", "editor")).toBe(true);
    expect(canSubmitBrief("editors", "viewer")).toBe(false);
  });
});

describe("submitReviewBrief", () => {
  it("with no setting stored, takes an admin's brief and refuses an editor's", async () => {
    expect(await submitReviewBrief(editor, BRIEF, "MCP")).toMatchObject({ ok: false, error: expect.stringMatching(/role/) });
    expect(m.create).not.toHaveBeenCalled();
    expect(await submitReviewBrief(admin, BRIEF, "MCP")).toMatchObject({ ok: true });
  });

  it("refuses a brief for a month that hasn't started from anyone but an admin: storing it would open the month for everyone", async () => {
    m.policy = { value: "editors" };
    m.period = null;
    const future = BRIEF.replace("period: 2026-10", "period: 2099-12");
    m.state = { ...STATE, period: "2099-12" };
    try {
      expect(await submitReviewBrief(editor, future, "MCP")).toMatchObject({ ok: false, error: expect.stringMatching(/December 2099 hasn't started/) });
      expect(m.upsertPeriod).not.toHaveBeenCalled();
      expect(m.create).not.toHaveBeenCalled();
      expect(await submitReviewBrief(admin, future, "MCP")).toMatchObject({ ok: true, period: "2099-12" });
    } finally {
      m.period = { id: "2026-10" };
      m.state = STATE;
      m.policy = null;
    }
  });

  it("refuses while sending is off, and for roles the setting excludes, storing nothing", async () => {
    m.policy = { value: "off" };
    expect(await submitReviewBrief(admin, BRIEF, "MCP")).toMatchObject({ ok: false, error: expect.stringMatching(/turned off/) });
    m.policy = { value: "admins" };
    expect(await submitReviewBrief(editor, BRIEF, "MCP")).toMatchObject({ ok: false, error: expect.stringMatching(/role/) });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("stores a clean brief as the month's latest and audits it, without touching the review", async () => {
    m.policy = { value: "editors" };
    const result = await submitReviewBrief(editor, BRIEF, "MCP");
    expect(result).toMatchObject({ ok: true, id: "sub1", period: "2026-10" });
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ periodId: "2026-10", text: BRIEF, via: "MCP", submittedById: "u2" }) }));
    expect(m.audit).toHaveBeenCalledWith("u2", "CREATE", "ReviewBriefSubmission", "sub1", expect.objectContaining({ after: expect.objectContaining({ via: "MCP" }) }));
  });

  it("returns the linter's errors and keeps nothing when the brief has errors", async () => {
    m.policy = { value: "admins" };
    const result = await submitReviewBrief(admin, BRIEF.replace("# Summary", "# Highlights"), "MCP");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.diagnostics?.some((d) => d.rule === "heading-unknown")).toBe(true);
    expect(await submitReviewBrief(admin, "<script>x</script>", "APP")).toMatchObject({ ok: false });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("accepts a brief for a published month, since sending only compares", async () => {
    m.policy = { value: "admins" };
    m.state = { ...STATE, published: true };
    expect(await submitReviewBrief(admin, BRIEF, "APP")).toMatchObject({ ok: true });
  });
});

describe("setBriefSubmissionPolicyAction", () => {
  const form = (policy: string) => {
    const fd = new FormData();
    fd.set("policy", policy);
    return fd;
  };
  it("is admin-only, rejects unknown values and audits the change", async () => {
    await expect(setBriefSubmissionPolicyAction(form("editors"))).rejects.toThrow("REDIRECT /admin/review-brief#sending");
    expect(m.upsertSetting).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "review.briefSubmission" }, update: { value: "editors" } }));
    expect(m.audit).toHaveBeenCalledWith("u1", "CREATE", "Setting", "review.briefSubmission", { before: "admins", after: "editors" });
    await expect(setBriefSubmissionPolicyAction(form("everyone"))).rejects.toThrow("error=policy");
    m.role = "editor";
    await expect(setBriefSubmissionPolicyAction(form("editors"))).rejects.toThrow("FORBIDDEN");
    expect(m.upsertSetting).toHaveBeenCalledTimes(1);
  });
});
