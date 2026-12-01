import { prisma } from "@/lib/prisma";
import { getActivePlan } from "@/lib/active-plan";
import { PUBLICATION_APPROVED } from "@/lib/kpi";
import { formatMetricValue } from "@/lib/review-format";
import { scopeLabel } from "@/lib/review-report";
import { isoDay, NOTES_SCOPE, READING_SCOPE, SUMMARY_SCOPE, FINANCIALS_SCOPE } from "@/lib/review-model";
import type { ReviewDocInput } from "@/lib/review-markdown";

// The stored review for one month, read in a bounded number of queries, as the
// input of the Markdown document and the AI chat: details, every
// section's so-whats, citations and status, and every approved month figure
// (with the document it was loaded from).

const SECTION_HEADING: Record<string, string> = { [READING_SCOPE]: "Reading the month", [SUMMARY_SCOPE]: "Summary", [FINANCIALS_SCOPE]: "Financials", [NOTES_SCOPE]: "Data notes" };

export type ReviewDoc = ReviewDocInput & {
  figureMeta: { observationId: string; metricKey: string; appliedAt: Date; location: string | null; versionId: string | null }[];
  areas: { code: string; name: string }[];
};

export async function loadReviewDoc(period: string): Promise<ReviewDoc> {
  const plan = await getActivePlan();
  const [review, areas, observations] = await Promise.all([
    prisma.reviewPeriod.findUnique({
      where: { id: period },
      select: {
        preparedBy: true,
        dataAsOf: true,
        meetingDate: true,
        soWhats: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, headline: true, body: true, tone: true } },
        citations: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, sourceKey: true } },
        pillarStatuses: { select: { strategicAreaId: true, status: true } },
      },
    }),
    plan ? prisma.strategicArea.findMany({ where: { planVersionId: plan.id }, orderBy: [{ kind: "desc" }, { order: "asc" }], select: { id: true, code: true, name: true } }) : [],
    prisma.kpiObservation.findMany({
      where: { reportingPeriod: period, publicationState: PUBLICATION_APPROVED, entityId: null },
      orderBy: [{ kpiId: "asc" }, { timeBasis: "asc" }, { comparisonBasis: "asc" }],
      take: 2000,
      select: {
        id: true,
        value: true,
        timeBasis: true,
        comparisonBasis: true,
        reportingScope: true,
        entityScope: true,
        sourceDocumentName: true,
        sourceDocumentId: true,
        sourceLocation: true,
        refreshedAt: true,
        observedAt: true,
        kpi: { select: { metricKey: true, name: true, unit: true, displayFormat: true, strategicArea: { select: { code: true } } } },
      },
    }),
  ]);

  const statusByArea = new Map((review?.pillarStatuses ?? []).map((s) => [s.strategicAreaId, s.status]));
  const items = new Map<string, ReviewDocInput["sections"][number]["items"]>();
  for (const s of review?.soWhats ?? []) items.set(s.scope, [...(items.get(s.scope) ?? []), { headline: s.headline, body: s.body, tone: s.tone }]);
  const cites = new Map<string, string[]>();
  for (const c of review?.citations ?? []) cites.set(c.scope, [...(cites.get(c.scope) ?? []), c.sourceKey]);

  const scopes = [READING_SCOPE, SUMMARY_SCOPE, FINANCIALS_SCOPE, ...areas.map((a) => a.code), NOTES_SCOPE];
  for (const scope of items.keys()) if (!scopes.includes(scope)) scopes.push(scope);
  const areaByCode = new Map(areas.map((a) => [a.code, a]));
  const sections = scopes
    .map((scope) => {
      const area = areaByCode.get(scope);
      return {
        scope,
        heading: area ? `${area.code} · ${area.name}` : (SECTION_HEADING[scope] ?? scope),
        status: area ? (statusByArea.get(area.id) ?? null) : null,
        items: items.get(scope) ?? [],
        citations: cites.get(scope) ?? [],
      };
    })
    .filter((s) => s.items.length || s.status || s.citations.length);

  const column = (o: { timeBasis: string | null; comparisonBasis: string | null }) => [o.timeBasis ?? "", o.comparisonBasis && o.comparisonBasis !== "ACTUAL" ? o.comparisonBasis : ""].filter(Boolean).join(" ") || "—";
  return {
    period,
    details: { preparedBy: review?.preparedBy ?? null, dataAsOf: isoDay(review?.dataAsOf) ?? null, meetingDate: isoDay(review?.meetingDate) ?? null },
    sections,
    figures: observations.map((o) => ({
      group: o.kpi.strategicArea?.code ?? "Other measures",
      label: o.kpi.name,
      column: column(o),
      population: o.reportingScope ? scopeLabel({ reportingScope: o.reportingScope, entityScope: o.entityScope ?? "" }) : "—",
      value: formatMetricValue(o.kpi, o.value),
      source: o.sourceDocumentName,
    })),
    figureMeta: observations.map((o) => ({ observationId: o.id, metricKey: o.kpi.metricKey, appliedAt: o.refreshedAt ?? o.observedAt, location: o.sourceLocation, versionId: o.sourceDocumentId?.startsWith("review-source:") ? o.sourceDocumentId.slice("review-source:".length) : null })),
    areas: areas.map((a) => ({ code: a.code, name: a.name })),
  };
}
