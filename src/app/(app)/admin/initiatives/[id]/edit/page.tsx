import { notFound, redirect } from "next/navigation";
import { TriangleAlert } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { prisma } from "@/lib/prisma";
import { getAiFeatures } from "@/lib/ai-features";
import { mayEditCharter, siTarget, tablesUnlikeLive } from "@/lib/plan-draft-edits";
import { FORM_MAX, formatByWhen, formTables, shownCharter } from "@/lib/plan-draft-form";
import { requireAppEditor } from "@/lib/app-guards";
import { requireApp } from "@/lib/session";
import { InitiativeForm } from "@/components/initiative-form";
import { updateInitiative } from "@/app/(app)/initiatives/actions";
import { getCimKpiMap } from "@/lib/strategy-reference-data";
import { getActivePlan, getPlanAreas } from "@/lib/active-plan";
import { BreadcrumbTitle } from "@/components/shell/breadcrumbs";

export const dynamic = "force-dynamic";

export default async function EditInitiativePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ conflict?: string; error?: string }>;
}) {
  const { id } = await params;
  // While the plan draft holds this SI the form edits the draft, and the SI's own lead may use it too.
  const { user } = await requireApp("initiatives");
  const target = await siTarget(id);
  const actor = { id: user.id, name: user.name, role: user.role };
  // The draft's own check alone: a session's role shows no draft values without the person's own rights to them.
  if (target.kind !== "draft") await requireAppEditor();
  else if (!(await mayEditCharter(actor, target))) redirect("/");
  const { conflict, error } = await searchParams;
  const initiative = await prisma.initiative.findUnique({
    where: { id },
    include: {
      riskLog: { orderBy: { order: "asc" } },
      actionItems: { where: { kind: "DEPENDENCY" }, orderBy: { order: "asc" } },
      milestones: { orderBy: [{ order: "asc" }, { dueAt: "asc" }] },
    },
  });
  if (!initiative) notFound();

  // Areas of the initiative's own plan (or the active plan for a legacy one).
  const areaPlanId = initiative.planVersionId ?? (await getActivePlan())?.id;
  const [roster, areas, cimKpis] = await Promise.all([
    prisma.rosterMember.findMany({ select: { name: true } }),
    getPlanAreas(areaPlanId),
    getCimKpiMap(),
  ]);
  // Owners are people from the People directory.
  const owners = [...new Set(roster.map((r) => r.name).filter(Boolean))].sort() as string[];
  const held = target.kind === "draft" ? { ...target, shown: shownCharter(target.si) } : null;
  const unlikeLive = held ? await tablesUnlikeLive(id, held.si) : [];
  const charter = held ? formTables(held.shown.tables) : {
    risks: initiative.riskLog.map((r) => ({ id: r.id, risk: r.risk, mitigation: r.mitigation ?? "", owner: r.owner ?? "" })),
    dependencies: initiative.actionItems.map((a) => ({ id: a.id, need: a.title, fromWhom: a.owner, byWhen: a.byWhen ?? formatByWhen(a.dueAt) })),
    milestones: initiative.milestones.map((m) => ({ id: m.id, title: m.title, owner: m.owner ?? "", dueAt: m.dueAt ? m.dueAt.toISOString().slice(0, 10) : "" })),
  };

  return (
    <div className={PAGE_FRAME}>
      <BreadcrumbTitle path={`/initiatives/${initiative.id}`} title={initiative.name} />
      <PageHeader sticky
        back={{ href: `/initiatives/${id}`, label: "charter" }}
        eyebrow={<span className="tabular">{initiative.code}</span>}
        title="Edit initiative"
        description={
          held
            ? <>{held.shown.fields.name ?? initiative.name}. Saving goes to the {held.plan.code} draft; it is live after an admin publishes.</>
            : <>{initiative.name}. Changes are recorded in the audit log.</>
        }
      />
      <div className="w-full max-w-section">

        {conflict && (
          <Alert variant="warn" className="mb-4">
            <TriangleAlert size={16} aria-hidden />
            <span>
              {held
                ? "Someone else changed the same field in the draft while you were editing. The draft's latest values are loaded below; review them and re-apply your changes."
                : "Someone else saved this initiative while you were editing. The latest version is loaded below; review it and re-apply your changes."}
            </span>
          </Alert>
        )}

        {error === "area" && (
          <Alert variant="risk" className="mb-4">
            <TriangleAlert size={16} aria-hidden />
            That area isn&apos;t part of this initiative&apos;s plan. Pick one from the list.
          </Alert>
        )}

        {target.kind === "error" && (
          <Alert variant="risk" className="mb-4">
            <TriangleAlert size={16} aria-hidden />
            {target.error}
          </Alert>
        )}

        {held?.si.retiredAt && (
          <Alert variant="warn" className="mb-4">
            <TriangleAlert size={16} aria-hidden />
            {held.shown.fields.name ?? initiative.name} is retired in the draft. Bring it back there before editing its charter.
          </Alert>
        )}

        {unlikeLive.length > 0 && (
          <Alert variant="info" role="note" className="mb-4">
            <span>Live {unlikeLive.join(", ")} differ from the draft&apos;s below. What is live stays live until the draft is published.</span>
          </Alert>
        )}

        <InitiativeForm
          planDraft={held ? { shown: held.shown, max: FORM_MAX } : undefined}
          aiDraft={(await getAiFeatures()).available}
          action={updateInitiative}
          initiative={initiative}
          submitLabel="Save changes"
          cancelHref={`/initiatives/${id}`}
          owners={owners}
          cimKpis={cimKpis}
          areas={areas}
          charter={charter}
        />
      </div>
    </div>
  );
}
