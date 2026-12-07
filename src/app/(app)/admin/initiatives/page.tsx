import Link from "next/link";
import { appNow } from "@/lib/clock";
import { notRetiredWhere } from "@/lib/retirement";
import { RetiredBadge } from "@/components/badges";
import { prisma } from "@/lib/prisma";
import { getActivePlan, planInitiativeWhere } from "@/lib/active-plan";
import { requireAdmin, canEdit } from "@/lib/session";
import { formatDateDay, pace } from "@/lib/initiatives";
import { InitiativesTable, type InitiativeRow, NewInitiativeButton } from "@/components/initiatives-table";
import { PAGE_FRAME, PageHeader, Stat } from "@/components/shell/page-header";
import { siLabel } from "@/lib/si-label";
import { splitLeads } from "@/lib/lead-names";

export const dynamic = "force-dynamic";

export const metadata = { title: "Initiatives — Awayday" };

export default async function InitiativesPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string }>;
}) {
  // The active plan doesn't depend on the session: look both up at once.
  const [session, { group }, activePlan] = await Promise.all([requireAdmin(), searchParams, getActivePlan()]);
  const editable = canEdit(session.user.role);
  const now = appNow();
  const plan = planInitiativeWhere(activePlan);
  // Live SIs fill the table and its figures; retired ones are listed below it,
  // linked to their charters, so their history stays one click away.
  const where = { AND: [plan, notRetiredWhere(now)] };
  const [initiatives, groups, retired] = await Promise.all([
    // Project only what the table needs (#34) — avoids pulling the large text
    // columns (problem / objective / deliverables) on every list load.
    prisma.initiative.findMany({
      where,
      orderBy: { code: "asc" },
      select: {
        id: true, code: true, name: true, cimDriver: true, teamLead: true, supports: true,
        strategicArea: { select: { code: true, name: true } },
        quadrant: true, value: true, lift: true, progressTarget: true, valueType: true,
        status: true, pctComplete: true, startDate: true, endDate: true,
        groups: { select: { id: true } },
      },
    }),
    prisma.initiativeGroup.findMany({ where: { archived: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.initiative.findMany({
      where: { AND: [plan, { retiredAt: { lte: now } }] },
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, retiredAt: true, retiredReason: true, strategicArea: { select: { code: true, name: true } } },
    }),
  ]);

  const avg = initiatives.reduce((s, i) => s + i.pctComplete, 0) / Math.max(initiatives.length, 1);
  let behind = 0;

  const rows: InitiativeRow[] = initiatives.map((i) => {
    const p = pace(i.startDate, i.endDate, i.pctComplete, now);
    const isBehind = i.status !== "COMPLETE" && p !== null && p.lag < -0.15;
    if (isBehind) behind++;
    return {
      id: i.id,
      code: i.code,
      name: i.name,
      label: siLabel(i, i.strategicArea),
      cimDriver: i.cimDriver,
      teamLead: i.teamLead,
      supports: i.supports,
      quadrant: i.quadrant,
      value: i.value,
      lift: i.lift,
      valueTargeted: i.progressTarget,
      valueType: i.valueType,
      status: i.status,
      pct: i.pctComplete,
      endLabel: formatDateDay(i.endDate),
      endTime: i.endDate ? i.endDate.getTime() : null,
      groupIds: i.groups.map((g) => g.id),
      isBehind,
    };
  });

  // One filter entry per person, also for an SI led by several.
  const owners = [...new Set(initiatives.flatMap((i) => splitLeads(i.teamLead)))].sort();
  const cims = [...new Set(initiatives.map((i) => i.cimDriver).filter(Boolean))].sort() as string[];

  return (
    <div className={PAGE_FRAME}>
      <PageHeader sticky
        title="Strategic Initiatives"
        description={<>{activePlan?.title ?? "All initiatives"}. Status updates and charter details are maintained here.</>}
        stats={
          <>
            <Stat label="Initiatives" value={String(initiatives.length)} />
            <Stat label="Avg. complete" value={`${Math.round(avg * 100)}%`} />
            <Stat label="Behind pace" value={String(behind)} tone={behind > 0 ? "risk" : "ok"} />
          </>
        }
        actions={editable && <NewInitiativeButton />}
      />

      <InitiativesTable rows={rows} owners={owners} cims={cims} groups={groups} initialGroup={group ?? ""} />

      {retired.length > 0 && (
        <section className="mt-8 grid gap-2" aria-labelledby="retired-initiatives" data-retired-list>
          <h2 id="retired-initiatives" className="text-micro font-semibold uppercase tracking-eyebrow text-ink-faint">
            Retired ({retired.length})
          </h2>
          <ul className="grid gap-1 text-sm">
            {retired.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Link href={`/initiatives/${r.id}`} className="text-ink hover:text-navy-deep">
                  {siLabel(r, r.strategicArea)}
                </Link>
                <RetiredBadge on={r.retiredAt!} reason={r.retiredReason} />
                {r.retiredReason && <span className="text-note text-ink-muted">{r.retiredReason}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

