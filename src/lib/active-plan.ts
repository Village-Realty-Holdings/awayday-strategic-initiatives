import { cache } from "react";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { appNow } from "@/lib/clock";
import { notRetiredWhere } from "@/lib/retirement";

// The active plan (fiscal year) is the single source of truth for which
// initiatives the dashboard shows. Every initiative listing / aggregate goes
// through activePlanInitiativeWhere() so all views agree on the fiscal year.
// Memoized per request (React cache()); no cross-request caching so switching
// the active plan is reflected immediately.
export const getActivePlan = cache(async () =>
  prisma.planVersion.findFirst({
    where: { active: true },
    orderBy: { updatedAt: "desc" },
    select: { id: true, code: true, title: true },
  }),
);

// Where-clause scoping initiatives to a plan. With no plan (none active) the
// clause is empty, i.e. every initiative is listed rather than hiding data.
export function planInitiativeWhere(plan: { id: string } | null): Prisma.InitiativeWhereInput {
  return plan ? { planVersionId: plan.id } : {};
}

// Scope to the active plan's live initiatives, AND-ed with any extra filter.
// An SI whose retirement has taken effect is left out (see lib/retirement.ts);
// its history stays reachable from its own page and from past reviews.
export async function activePlanInitiativeWhere(extra?: Prisma.InitiativeWhereInput): Promise<Prisma.InitiativeWhereInput> {
  const scope: Prisma.InitiativeWhereInput = { AND: [planInitiativeWhere(await getActivePlan()), notRetiredWhere(appNow())] };
  return extra ? { AND: [scope, extra] } : scope;
}

// Strategic areas of a plan, in display order, for the initiative form's Area picker.
export async function getPlanAreas(planId: string | null | undefined) {
  if (!planId) return [];
  const areas = await prisma.strategicArea.findMany({
    where: { planVersionId: planId },
    orderBy: [{ kind: "asc" }, { order: "asc" }],
    select: { id: true, code: true, name: true, kind: true, kpis: { orderBy: { name: "asc" }, select: { name: true, target: true } } },
  });
  // "KPI → target", the shape the initiative form's KPI picker splits on.
  return areas.map(({ kpis, ...area }) => ({
    ...area,
    kpis: kpis.map((k) => (k.target ? `${k.name} → ${k.target}` : k.name)),
  }));
}
