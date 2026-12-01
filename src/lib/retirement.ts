import type { Prisma } from "@/generated/prisma/client";

// ---------------------------------------------------------------------------
// Effective-date retirement of strategic initiatives (Initiative.retiredAt).
//
// A retired SI keeps its code, charter and every monthly update, comment, ELT
// ask and attachment. What changes is where it shows:
// - Active-plan surfaces (SI lists, scorecards, quadrant, timeline, groups,
//   AI summaries, MCP list_initiatives) show an SI only while it is not yet
//   retired: retiredAt is null or later than "now".
// - A monthly review shows an SI when it was live for at least part of that
//   month: retiredAt is null or later than the month's first instant. The
//   review of the month it retired in marks it retired; later months omit it.
// - A monthly update is accepted only for a month the SI was live in.
// Pure helpers, so the rules are tested once and shared by pages and MCP.
// ---------------------------------------------------------------------------

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The first instant of a YYYY-MM month and of the month after it, in UTC. */
export function periodBounds(period: string): { start: Date; end: Date } | null {
  const m = PERIOD.exec(period);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) };
}

/** True once the retirement has taken effect at `at`. */
export function isRetired(retiredAt: Date | null | undefined, at: Date): boolean {
  return retiredAt != null && retiredAt.getTime() <= at.getTime();
}

/** Initiatives not yet retired at `at`: the active-plan filter. */
export function notRetiredWhere(at: Date): Prisma.InitiativeWhereInput {
  return { OR: [{ retiredAt: null }, { retiredAt: { gt: at } }] };
}

/**
 * Initiatives a review of `period` shows: not retired before the month began.
 * An unreadable period falls back to every initiative rather than hiding data.
 */
export function reviewPeriodInitiativeWhere(period: string): Prisma.InitiativeWhereInput {
  const bounds = periodBounds(period);
  return bounds ? notRetiredWhere(bounds.start) : {};
}

/** The retirement to show in a review of `period`: set when it took effect before the month ended. */
export function retiredWithinReview(retiredAt: Date | null | undefined, period: string): Date | null {
  const bounds = periodBounds(period);
  if (!retiredAt || !bounds) return null;
  return retiredAt.getTime() < bounds.end.getTime() ? retiredAt : null;
}

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * Why a monthly update cannot be recorded, or null when it can. With a month,
 * the SI must have been live when that month began; without one, now.
 */
export function retiredUpdateError(retiredAt: Date | null | undefined, period: string | null, now: Date): string | null {
  if (!retiredAt) return null;
  const from = period ? periodBounds(period)?.start ?? now : now;
  if (retiredAt.getTime() > from.getTime()) return null;
  return `This SI was retired on ${fmt(retiredAt)}, so it takes no updates for ${period ? "that month" : "now"}.`;
}

/** "Retired 24 Nov 2026", for badges. */
export function retiredLabel(retiredAt: Date): string {
  return `Retired ${fmt(retiredAt)}`;
}
