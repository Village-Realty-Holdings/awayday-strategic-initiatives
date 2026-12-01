import { requireAdmin } from "@/lib/session";
import { resolvePeriod } from "@/lib/review-data";
import { loadResources } from "@/lib/review-resources";
import { PAGE_FRAME, PageHeader } from "@/components/shell/page-header";
import { ResourcesView } from "@/components/resources/resources-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Resources — Awayday" };

// Resources (admins): the documents the Strategy Review draws on, across months,
// in one priority order with SI App (the automatic imports).
export default async function ResourcesPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  await requireAdmin();
  const { period: requested } = await searchParams;
  const { id, periods } = await resolvePeriod(requested);
  const data = await loadResources(id);
  return (
    <div className={PAGE_FRAME}>
      <PageHeader
        title="Resources"
        description="The documents the Strategy Review draws on. Each file is stored once; a resource keeps one version per month. Rank them: for each field, the highest-ranked resource that states a value proposes it."
      />
      <div className="mt-5">
        <ResourcesView key={id} initial={data} periods={periods} />
      </div>
    </div>
  );
}
