import { prisma } from "@/lib/prisma";
import { requireAdmin, canEdit } from "@/lib/session";
import { activePlanInitiativeWhere } from "@/lib/active-plan";
import { GroupsManager } from "@/components/groups-manager";
import { PAGE_FRAME } from "@/components/shell/page-header";
import { labelledSi, SI_LABEL_SELECT } from "@/lib/si-label";

export const dynamic = "force-dynamic";

export const metadata = { title: "Groups — Awayday" };

export default async function GroupsPage() {
  const [session, where] = await Promise.all([requireAdmin(), activePlanInitiativeWhere()]);
  const editable = canEdit(session.user.role);
  const [groups, initiatives] = await Promise.all([
    prisma.initiativeGroup.findMany({
      orderBy: [{ archived: "asc" }, { name: "asc" }],
      include: { initiatives: { select: SI_LABEL_SELECT, orderBy: { code: "asc" } } },
    }),
    prisma.initiative.findMany({ where, orderBy: { code: "asc" }, select: SI_LABEL_SELECT }),
  ]);

  const data = groups.map((g) => ({
    id: g.id,
    name: g.name,
    description: g.description,
    archived: g.archived,
    members: g.initiatives.map(labelledSi),
  }));

  return (
    <div className={PAGE_FRAME}>
      <GroupsManager groups={data} initiatives={initiatives.map(labelledSi)} editable={editable} />
    </div>
  );
}
