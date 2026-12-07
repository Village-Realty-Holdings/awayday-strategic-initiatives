import { appNow } from "@/lib/clock";
import { prisma } from "@/lib/prisma";
import { activePlanInitiativeWhere } from "@/lib/active-plan";
import type { GanttRow, UnscheduledInitiative } from "@/components/gantt-chart";
import { siLabel } from "@/lib/si-label";
import { splitLeads } from "@/lib/lead-names";

function quarterStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1));
}
function addMonths(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}

const DAY = 24 * 60 * 60 * 1000;

// Rows, quarter ticks and filters for <GanttChart />, scoped to the active plan.
// An initiative with no start/target date borrows its window from its
// milestones (earliest to latest due date, or the month before a lone one);
// those bars are flagged `derived`. Initiatives with neither come back in
// `unscheduled` so the chart can say what's missing instead of looking empty.
export async function loadGanttData() {
  const all = await prisma.initiative.findMany({
    where: await activePlanInitiativeWhere(),
    orderBy: [{ startDate: "asc" }, { code: "asc" }],
    include: {
      milestones: { where: { dueAt: { not: null } }, select: { dueAt: true } },
      strategicArea: { select: { code: true, name: true } },
    },
  });

  const items: ((typeof all)[number] & { start: Date; end: Date; derived: boolean })[] = [];
  const unscheduled: UnscheduledInitiative[] = [];
  for (const i of all) {
    const due = i.milestones.map((m) => m.dueAt!.getTime()).sort((x, y) => x - y);
    const endT = i.endDate?.getTime() ?? (due.length ? due[due.length - 1] : null);
    let startT = i.startDate?.getTime() ?? (due.length ? due[0] : null);
    if (endT === null || startT === null) {
      unscheduled.push({ id: i.id, label: siLabel(i, i.strategicArea), teamLead: i.teamLead });
      continue;
    }
    // A lone milestone (or a start on the target day) still gets a visible bar.
    if (startT >= endT) startT = endT - 30 * DAY;
    items.push({ ...i, start: new Date(startT), end: new Date(endT), derived: !i.startDate || !i.endDate });
  }
  items.sort((x, y) => y.start.getTime() - x.start.getTime() || x.code.localeCompare(y.code));

  // A plan with no dated initiatives would make Math.min/max return +/-Infinity (Invalid Date).
  const today = appNow().getTime();
  const minStart = new Date(items.length ? Math.min(...items.map((i) => i.start.getTime())) : today);
  const maxEnd = new Date(items.length ? Math.max(...items.map((i) => i.end.getTime())) : today);
  const domainStart = quarterStart(minStart);
  const domainEnd = addMonths(quarterStart(maxEnd), 3);
  const span = domainEnd.getTime() - domainStart.getTime();
  const pos = (d: Date) => ((d.getTime() - domainStart.getTime()) / span) * 100;

  // Axis ticks: quarters, or months when the whole range is two quarters or less.
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const byMonth = span <= 190 * DAY;
  const quarters: { left: number; label: string }[] = [];
  for (let q = domainStart; q < domainEnd; q = addMonths(q, byMonth ? 1 : 3)) {
    const yy = String(q.getUTCFullYear()).slice(2);
    quarters.push({
      left: pos(q),
      label: byMonth ? `${MONTHS[q.getUTCMonth()]} '${yy}` : `Q${Math.floor(q.getUTCMonth() / 3) + 1} '${yy}`,
    });
  }

  const now = appNow();
  const todayPct = now >= domainStart && now <= domainEnd ? pos(now) : null;

  const rows: GanttRow[] = items.map((i) => {
    const left = pos(i.start);
    return {
      id: i.id,
      label: siLabel(i, i.strategicArea),
      teamLead: i.teamLead,
      cimDriver: i.cimDriver,
      quadrant: i.quadrant,
      status: i.status,
      leftPct: left,
      widthPct: Math.max(pos(i.end) - left, 1.2),
      pct: i.pctComplete,
      derived: i.derived,
    };
  });

  // One filter entry per person, also for an SI led by several.
  const owners = [...new Set(items.flatMap((i) => splitLeads(i.teamLead)))].sort();
  const cims = [...new Set(items.map((i) => i.cimDriver).filter(Boolean))].sort() as string[];

  return { rows, quarters, todayPct, owners, cims, unscheduled };
}
