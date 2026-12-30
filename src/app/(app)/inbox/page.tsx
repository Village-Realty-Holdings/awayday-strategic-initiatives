import { InboxView, type InboxAsk } from "@/components/review/inbox-view";
import type { MyItem, MySiRow } from "@/components/review/my-updates";
import { PeriodSwitcherQuery } from "@/components/review/period-query";
import { PageHeader } from "@/components/shell/page-header";
import { askedMonthly, monthlyFigures } from "@/lib/monthly-figures";
import { measureUpdatedInPeriod } from "@/lib/measures";
import { prisma } from "@/lib/prisma";
import { requireApp } from "@/lib/session";
import { allSis, getReviewPeriod, getReviewPlan, resolvePeriod } from "@/lib/review-data";
import { fmtDay, fmtLong, initiativeOwnerMatches, periodMonthName, todayIso } from "@/lib/review-model";
import { siLabel } from "@/lib/si-label";

export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const [session, { period: requested }] = await Promise.all([requireApp("initiatives"), searchParams]);
  // Opens on the newest month still taking updates (not yet published).
  const { id, periods, home, published } = await resolvePeriod(requested, "updates");
  const [plan, period] = await Promise.all([getReviewPlan(id), getReviewPeriod(id)]);
  const locked = published.includes(id);
  const today = todayIso();
  const me = session.user;
  const sis = allSis(plan);
  const mine = sis.filter((si) => initiativeOwnerMatches({ ownerUserId: si.ownerUserId, teamLead: si.lead }, me));
  const myIds = new Set(mine.map((s) => s.id));
  const label = (si: { name: string; areaCode: string; areaName: string }) => siLabel(si, { code: si.areaCode, name: si.areaName });

  // Milestones and action items on my SIs, plus any elsewhere that name me as owner.
  // Ticked ones stay on the list, after the open ones, so they can be seen and unticked.
  const items: MyItem[] = sis.flatMap((si) => [
    ...si.milestones
      .filter((m) => myIds.has(si.id) || m.owner === me.name)
      .map((m) => ({ id: m.id, kind: "milestone" as const, siId: si.id, siName: label(si), text: m.title, dueLabel: fmtDay(m.date), done: m.done, pastDue: Boolean(!m.done && m.date && m.date < today) })),
    ...si.actions
      .filter((a) => myIds.has(si.id) || a.owner === me.name)
      .map((a) => ({ id: a.id, kind: "action" as const, siId: si.id, siName: label(si), text: a.title, dueLabel: fmtDay(a.date), done: a.done, pastDue: Boolean(!a.done && a.date && a.date < today) })),
  ]);
  items.sort((a, b) => Number(a.done) - Number(b.done) || Number(b.pastDue) - Number(a.pastDue));

  const asks: InboxAsk[] = mine.flatMap((si) =>
    si.asks.map((a) => ({ id: a.id, siId: si.id, siLabel: label(si), request: a.request, kind: a.kind, raisedLabel: fmtDay(a.raisedOn), open: a.status === "REQUESTED" })),
  );

  const stored = mine.length
    ? await prisma.initiativeMeasure.findMany({
        where: { initiativeId: { in: mine.map((s) => s.id) } },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        include: { readings: true, initiative: { select: { valueType: true, progressActual: true, progressTarget: true } } },
      })
    : [];
  // Only metrics tracked with numbers are asked for each month.
  const measures = askedMonthly(stored);
  const kpisUpdated = measures.filter((m) => measureUpdatedInPeriod(m, id)).length;

  const byInitiative = (siId: string) => stored.filter((m) => m.initiativeId === siId);
  const rows: MySiRow[] = mine.map((si) => ({
    id: si.id,
    name: si.name,
    label: label(si),
    areaName: si.areaName,
    updated: si.updatedThisPeriod,
    status: si.status,
    latestProgress: si.latestProgress ?? "",
    whatNext: si.whatNext ?? "",
    ...monthlyFigures(byInitiative(si.id), byInitiative(si.id)[0]?.initiative, id),
  }));

  return (
    <div className="mx-auto flex max-w-page flex-col gap-6">
      <PageHeader
        eyebrow="Inbox"
        title={`Inbox · ${me.name}`}
        description="Your monthly update for each SI you lead, with its KPI values and % complete, the milestones and action items you own, and ELT asks on your SIs. Updates feed the review and Asks by leader. Ticking an item off saves it."
        actions={<PeriodSwitcherQuery periods={periods} current={id} home={home} basePath="/inbox" />}
      />
      <InboxView
        periodLabel={periodMonthName(id)}
        locked={locked}
        dueLabel={period.updatesDueDate ? fmtLong(period.updatesDueDate) : null}
        sis={rows}
        period={id}
        kpis={{ updated: kpisUpdated, total: measures.length }}
        items={items}
        asks={asks}
      />
    </div>
  );
}
