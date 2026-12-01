import { TriangleAlert } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { requireAdmin } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getAiFeatures } from "@/lib/ai-features";
import { InitiativeForm } from "@/components/initiative-form";
import { createInitiative } from "@/app/(app)/initiatives/actions";
import { getCimKpiMap } from "@/lib/strategy-reference-data";
import { getActivePlan, getPlanAreas } from "@/lib/active-plan";

export const dynamic = "force-dynamic";

async function loadFormData() {
  const activePlan = await getActivePlan();
  const [initiatives, roster, areas, cimKpis] = await Promise.all([
    prisma.initiative.findMany({ select: { code: true, teamLead: true } }),
    prisma.rosterMember.findMany({ select: { name: true, position: true } }),
    getPlanAreas(activePlan?.id),
    getCimKpiMap(),
  ]);
  const usedCodes = initiatives.map((x) => x.code);
  // Owners are people from the People directory.
  const owners = [...new Set(roster.map((r) => r.name).filter(Boolean))].sort() as string[];
  return { usedCodes, owners, cimKpis, areas };
}

const ERRORS: Record<string, string> = {
  code: "A code is required (e.g. MRG-05).",
  duplicate: "That code is already in use. Pick a unique one.",
  area: "That area isn't part of the active plan. Pick one from the list.",
};

export default async function NewInitiativePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  await requireAdmin();
  const { error } = await searchParams;
  const { usedCodes, owners, cimKpis, areas } = await loadFormData();

  return (
    <div className={PAGE_FRAME}>
      <PageHeader sticky back={{ href: "/admin/initiatives", label: "Initiatives" }} eyebrow="Initiatives" title="New initiative" description="Laid out like the one-page SI charter. Only the code and name are required." />
      <div className="w-full max-w-section">

        {error && ERRORS[error] && (
          <Alert variant="risk" className="mb-4">
            <TriangleAlert size={16} aria-hidden />
            {ERRORS[error]}
          </Alert>
        )}

        <InitiativeForm
          aiDraft={(await getAiFeatures()).available} action={createInitiative} submitLabel="Create initiative" cancelHref="/admin/initiatives" owners={owners} usedCodes={usedCodes} cimKpis={cimKpis} areas={areas} />
      </div>
    </div>
  );
}
