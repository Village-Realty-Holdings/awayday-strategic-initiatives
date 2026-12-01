import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/review-field-decisions", () => ({ loadFieldReview: vi.fn() }));

import { buildMonthSteps, statusText } from "./review-month-status";
import type { BriefState } from "./review-brief-plan";
import type { Candidate, FieldRow } from "./review-fields";

const state = (over: Partial<BriefState> = {}): BriefState =>
  ({
    period: "2026-10",
    published: false,
    details: { preparedBy: "Ada", dataAsOf: null, meetingDate: "2026-11-10" },
    areas: [{ code: "GROW" }],
    soWhats: { READING: [{ headline: "x" }], SUMMARY: [{ headline: "x" }], FINANCIALS: [{ headline: "x" }] },
    ...over,
  }) as unknown as BriefState;

const cand = (versionId: string, display: string, rank: number): Candidate => ({ versionId, sourceId: versionId, title: versionId, version: 1, fileName: "f", display, raw: null, sameAsCurrent: false, where: "", createdAt: new Date(), rank });
const row = (key: string, candidates: Candidate[], over: Partial<FieldRow> = {}): FieldRow => ({
  key,
  kind: "figure",
  group: "G",
  label: key,
  current: null,
  currentSource: null,
  scope: "GROW",
  candidates,
  decision: null,
  state: "waiting",
  pick: candidates[0] ?? null,
  contested: new Set(candidates.map((c) => c.display)).size > 1,
  ...over,
} as FieldRow);

describe("buildMonthSteps", () => {
  it("walks sources → values → priority → exceptions → narrative → details → publish", () => {
    const s = buildMonthSteps({
      period: "2026-10",
      previous: "2026-09",
      state: state(),
      rows: [row("figure:a", [cand("v1", "1", 1), cand("v2", "2", 2)]), row("figure:b", [cand("v1", "3", 1)])],
      inMonth: 1,
      missing: [{ sourceId: "s9", title: "Finance pack" }],
      unread: [{ versionId: "v3", title: "Deck" }],
    });
    expect(s.steps.map((x) => x.key)).toEqual(["sources", "values", "priority", "exceptions", "narrative", "details", "publish"]);
    expect(s.steps.map((x) => x.done)).toEqual([false, false, false, false, false, false, false]);
    expect(s.steps[0].detail).toContain("Finance pack");
    expect(s.counts).toMatchObject({ proposals: 2, contested: 1, empty: 2 });
    expect(s.emptySections).toEqual(["GROW"]);
    expect(s.missingDetails).toEqual(["Data as of"]);
    expect(statusText(s)).toContain("- [ ] Priority: Priority proposes 2 values");
  });

  it("marks a finished, published month done and says it is read-only", () => {
    const s = buildMonthSteps({
      period: "2026-10",
      previous: null,
      state: state({ published: true, details: { preparedBy: "A", dataAsOf: "B", meetingDate: "C" }, soWhats: { READING: [{}], SUMMARY: [{}], FINANCIALS: [{}], GROW: [{}] } as never }),
      rows: [],
      inMonth: 2,
      missing: [],
      unread: [],
    });
    expect(s.steps.every((x) => x.done)).toBe(true);
    expect(statusText(s)).toContain("published (read-only");
  });
});
