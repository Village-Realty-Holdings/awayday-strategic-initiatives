import { prisma } from "@/lib/prisma";
import { PUBLICATION_APPROVED } from "@/lib/kpi";
import { metricKind } from "@/lib/review-format";
import { scopeLabel } from "@/lib/review-report";

// What a brief's figure tables can use: every KPI definition (key, name, kind,
// area), the populations the app knows, and the figures already stored for the
// month. The MCP tool list_review_metrics returns it; Claude reading a source
// file is given it too.

export type BriefMetricCatalog = {
  period: string;
  populations: { label: string; pair: string }[];
  metrics: { key: string; name: string; kind: string; area: string | null; stored: { population: string; timeBasis: string | null; comparisonBasis: string; value: string }[] }[];
  storedCount: number;
};

export async function briefMetricCatalog(period: string): Promise<BriefMetricCatalog> {
  const [definitions, stored, scopes] = await Promise.all([
    prisma.kpiDefinition.findMany({ orderBy: { name: "asc" }, take: 1000, select: { id: true, metricKey: true, name: true, unit: true, displayFormat: true, strategicArea: { select: { code: true } } } }),
    prisma.kpiObservation.findMany({
      where: { reportingPeriod: period, publicationState: PUBLICATION_APPROVED, entityId: null },
      select: { kpiId: true, timeBasis: true, comparisonBasis: true, reportingScope: true, entityScope: true, value: true },
      take: 5000,
    }),
    prisma.kpiObservation.groupBy({ by: ["reportingScope", "entityScope"], where: { publicationState: PUBLICATION_APPROVED, reportingScope: { not: null } } }),
  ]);
  const byKpi = new Map<string, typeof stored>();
  for (const row of stored) byKpi.set(row.kpiId, [...(byKpi.get(row.kpiId) ?? []), row]);
  const label = (r: { reportingScope: string | null; entityScope: string | null }) => scopeLabel({ reportingScope: r.reportingScope ?? "", entityScope: r.entityScope ?? "" });
  return {
    period,
    populations: scopes.filter((s) => s.reportingScope).map((s) => ({ label: label(s), pair: `${s.reportingScope}|${s.entityScope ?? ""}` })),
    metrics: definitions.map((d) => ({
      key: d.metricKey,
      name: d.name,
      kind: metricKind(d),
      area: d.strategicArea?.code ?? null,
      stored: (byKpi.get(d.id) ?? []).map((r) => ({ population: label(r), timeBasis: r.timeBasis, comparisonBasis: r.comparisonBasis ?? "ACTUAL", value: r.value })),
    })),
    storedCount: stored.length,
  };
}
