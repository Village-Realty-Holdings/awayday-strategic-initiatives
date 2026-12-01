import { describe, expect, it, vi } from "vitest";

// Effective-date retirement rules (lib/retirement.ts) and the active-plan
// filter every live-plan listing goes through.

const m = vi.hoisted(() => ({ planFindFirst: vi.fn(async () => ({ id: "fy27", code: "FY27", title: "FY27" })) }));
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/prisma", () => ({ prisma: { planVersion: { findFirst: m.planFindFirst } } }));
vi.mock("@/lib/clock", () => ({ appNow: () => new Date("2026-12-05T12:00:00.000Z") }));

import {
  isRetired,
  notRetiredWhere,
  periodBounds,
  retiredLabel,
  retiredUpdateError,
  retiredWithinReview,
  reviewPeriodInitiativeWhere,
} from "./retirement";
import { activePlanInitiativeWhere } from "./active-plan";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("retirement rules", () => {
  it("reads a month's bounds in UTC and refuses anything else", () => {
    expect(periodBounds("2026-11")).toEqual({ start: day("2026-11-01"), end: day("2026-12-01") });
    expect(periodBounds("2026-12")).toEqual({ start: day("2026-12-01"), end: day("2027-01-01") });
    expect(periodBounds("2026-13")).toBeNull();
    expect(periodBounds("2026-1")).toBeNull();
  });

  it("treats a retirement as effective from its own instant onwards", () => {
    expect(isRetired(null, day("2030-01-01"))).toBe(false);
    expect(isRetired(day("2026-11-24"), day("2026-11-23"))).toBe(false);
    expect(isRetired(day("2026-11-24"), day("2026-11-24"))).toBe(true);
    expect(isRetired(day("2026-11-24"), day("2026-12-01"))).toBe(true);
  });

  it("keeps a scheduled retirement in the active plan until it takes effect", () => {
    const at = day("2026-11-30");
    expect(notRetiredWhere(at)).toEqual({ OR: [{ retiredAt: null }, { retiredAt: { gt: at } }] });
  });

  it("shows an SI in the review of every month it was live in, marked in the month it retired", () => {
    // Retired 24 Nov: October and November show it, December does not.
    expect(reviewPeriodInitiativeWhere("2026-11")).toEqual(notRetiredWhere(day("2026-11-01")));
    expect(reviewPeriodInitiativeWhere("2026-12")).toEqual(notRetiredWhere(day("2026-12-01")));
    expect(retiredWithinReview(day("2026-11-24"), "2026-10")).toBeNull();
    expect(retiredWithinReview(day("2026-11-24"), "2026-11")).toEqual(day("2026-11-24"));
    expect(retiredWithinReview(null, "2026-11")).toBeNull();
    // Retired from 1 Nov: October shows it unmarked; November leaves it out.
    expect(retiredWithinReview(day("2026-11-01"), "2026-10")).toBeNull();
    // An unreadable month hides nothing.
    expect(reviewPeriodInitiativeWhere("bad")).toEqual({});
  });

  it("accepts monthly updates only for months the SI was live in", () => {
    const now = day("2026-12-05");
    expect(retiredUpdateError(null, "2027-01", now)).toBeNull();
    expect(retiredUpdateError(day("2026-11-24"), "2026-10", now)).toBeNull();
    expect(retiredUpdateError(day("2026-11-24"), "2026-11", now)).toBeNull();
    expect(retiredUpdateError(day("2026-11-24"), "2026-12", now)).toMatch(/retired on 24 Nov 2026/);
    expect(retiredUpdateError(day("2026-11-01"), "2026-11", now)).toMatch(/retired/);
    // Without a month, "now" decides.
    expect(retiredUpdateError(day("2026-12-31"), null, now)).toBeNull();
    expect(retiredUpdateError(day("2026-11-24"), null, now)).toMatch(/takes no updates for now/);
  });

  it("labels the effective day", () => {
    expect(retiredLabel(day("2026-11-24"))).toBe("Retired 24 Nov 2026");
  });
});

describe("activePlanInitiativeWhere", () => {
  it("scopes to the active plan and leaves out SIs already retired", async () => {
    const now = new Date("2026-12-05T12:00:00.000Z");
    expect(await activePlanInitiativeWhere()).toEqual({ AND: [{ planVersionId: "fy27" }, notRetiredWhere(now)] });
    expect(await activePlanInitiativeWhere({ valueType: "VALUE" })).toEqual({
      AND: [{ AND: [{ planVersionId: "fy27" }, notRetiredWhere(now)] }, { valueType: "VALUE" }],
    });
  });

  it("still applies the retirement filter with no active plan", async () => {
    m.planFindFirst.mockResolvedValueOnce(null as never);
    expect(await activePlanInitiativeWhere()).toEqual({ AND: [{}, notRetiredWhere(new Date("2026-12-05T12:00:00.000Z"))] });
  });
});
