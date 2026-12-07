import { prisma } from "@/lib/prisma";
import { PageHeader } from "@/components/shell/page-header";
import { requireApp } from "@/lib/session";
import { activePlanInitiativeWhere } from "@/lib/active-plan";
import { ScorecardTable, type ScorecardRow as Row } from "@/components/scorecard-table";
import { splitLeads } from "@/lib/lead-names";

export const dynamic = "force-dynamic";

export const metadata = { title: "Owner Scorecard — Awayday" };

export default async function ScorecardPage() {
  const [, where] = await Promise.all([requireApp("initiatives"), activePlanInitiativeWhere()]);
  const [initiatives, people] = await Promise.all([
    prisma.initiative.findMany({
      where,
      select: { teamLead: true, status: true, pctComplete: true, progressActual: true, progressTarget: true },
    }),
    prisma.rosterMember.findMany({
      select: { name: true, position: true, department: true },
      orderBy: { name: "asc" },
    }),
  ]);

  // Rows mirror the People directory: every person appears, even with zero initiatives.
  const map = new Map<string, Row>();
  const blank = (owner: string, position: string | null, department: string | null, inDirectory: boolean): Row => ({
    owner, position, department, inDirectory,
    count: 0, complete: 0, inFlight: 0, toCreate: 0, created: 0, avgPct: 0,
  });
  for (const p of people) map.set(p.name, blank(p.name, p.position, p.department, true));

  const isDone = (i: (typeof initiatives)[number]) => i.status === "COMPLETE" || i.pctComplete >= 0.999;
  for (const i of initiatives) {
    // An SI with several leads ("A / B / C") counts on each of their rows.
    const leads = splitLeads(i.teamLead);
    for (const owner of leads.length ? leads : ["Unassigned"]) {
      let r = map.get(owner);
      // Owners not in the directory (legacy/unassigned) still show, flagged below.
      if (!r) { r = blank(owner, null, null, false); map.set(owner, r); }
      r.count++;
      if (isDone(i)) r.complete++;
      else r.inFlight++;
      // Value created = dollars done; to-create = dollar goal. Percent can come from a
      // KPI, so it never stands in for dollars nobody entered.
      r.toCreate += i.progressTarget ?? 0;
      r.created += i.progressActual ?? 0;
      r.avgPct += i.pctComplete;
    }
  }

  // Owners with work first (by value at stake, then count), then the rest of the directory A-Z.
  const rows = [...map.values()]
    .map((r) => ({ ...r, avgPct: r.count ? r.avgPct / r.count : 0 }))
    .sort((a, b) =>
      (b.count > 0 ? 1 : 0) - (a.count > 0 ? 1 : 0) ||
      b.toCreate - a.toCreate ||
      b.count - a.count ||
      a.owner.localeCompare(b.owner),
    );

  // Totals count each SI once, however many leads it has.
  const tot = initiatives.reduce(
    (a, i) => ({
      count: a.count + 1, complete: a.complete + (isDone(i) ? 1 : 0), inFlight: a.inFlight + (isDone(i) ? 0 : 1),
      toCreate: a.toCreate + (i.progressTarget ?? 0), created: a.created + (i.progressActual ?? 0),
    }),
    { count: 0, complete: 0, inFlight: 0, toCreate: 0, created: 0 },
  );
  const anyValue = tot.toCreate > 0;

  return (
    <div className="mx-auto max-w-section">
      <PageHeader
        className="mb-6"
        eyebrow="Portfolio"
        title="Owner Scorecard"
        description={
          <>
            Everyone from the People directory, with their initiatives and value creation. Value
            to-create / created come from each charter&apos;s dollar goal and dollars done (set on the
            charter&apos;s Progress block).
          </>
        }
      />

      {!anyValue && (
        <div className="mb-4 rounded-lg border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-sm text-ink">
          No dollar goals entered yet, so the value columns are empty. Add a value-to-create and value-created
          on any charter&apos;s Progress block and they will roll up here.
        </div>
      )}

      <ScorecardTable rows={rows} totals={tot} />
    </div>
  );
}
