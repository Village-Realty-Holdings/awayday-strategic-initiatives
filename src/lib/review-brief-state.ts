import { prisma } from "@/lib/prisma";
import { getActivePlan } from "@/lib/active-plan";
import { PUBLICATION_APPROVED } from "@/lib/kpi";
import { isoDay, normalizeSoWhatTone } from "@/lib/review-model";
import { scopeLabel } from "@/lib/review-report";
import { lintReviewBrief } from "@/lib/review-brief";
import { briefSourceRef, type BriefState, type PlanPopulation } from "@/lib/review-brief-plan";

// The stored state a review brief is planned against, read in a bounded number
// of queries: the month, the active plan's areas, the brief's metrics and their
// figures for the month, the known populations, uploaded files and app refs.

// Populations a table may name even before any figure is stored for them.
const KNOWN_POPULATIONS: PlanPopulation[] = [
  { reportingScope: "BASE_BUSINESS", entityScope: "BASE_BUSINESS", label: "Base Business" },
  { reportingScope: "USER_REVIEWED_REPORTED", entityScope: "REPORTED", label: "Finance reported" },
  { reportingScope: "USER_REVIEWED_EX_OTA", entityScope: "EX_OTA", label: "Ex-OTA" },
  { reportingScope: "AWAYDAY_CONSOLIDATED", entityScope: "CONSOLIDATED", label: "Awayday consolidated" },
];

/** Everything planReviewBrief compares with, for one month, in a bounded number of queries. */
export async function loadBriefState(text: string): Promise<BriefState | null> {
  const { brief } = lintReviewBrief(text);
  const period = brief.period;
  if (!period) return null;
  const plan = await getActivePlan();
  const metricKeys = [...new Set(brief.sections.flatMap((s) => s.tables.flatMap((t) => t.rows.map((r) => r.metricKey))))];
  const importRefs = (brief.sources ?? []).filter((s) => s.kind === "app" && s.location?.startsWith("import-run:")).map((s) => s.location!.slice("import-run:".length));
  const extractionRefs = (brief.sources ?? []).filter((s) => s.kind === "app" && s.location?.startsWith("extraction-run:")).map((s) => s.location!.slice("extraction-run:".length));

  const [review, areas, metrics, scopePairs, files, imports, extractions] = await Promise.all([
    prisma.reviewPeriod.findUnique({
      where: { id: period },
      select: {
        status: true,
        preparedBy: true,
        dataAsOf: true,
        meetingDate: true,
        soWhats: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, headline: true, body: true, tone: true } },
        citations: { orderBy: [{ scope: "asc" }, { order: "asc" }], select: { scope: true, sourceKey: true } },
        sources: { orderBy: { order: "asc" }, select: { key: true, title: true, kind: true, location: true, retrieved: true, covers: true } },
        pillarStatuses: { select: { strategicAreaId: true, status: true } },
      },
    }),
    plan ? prisma.strategicArea.findMany({ where: { planVersionId: plan.id }, select: { id: true, code: true, kind: true } }) : [],
    metricKeys.length ? prisma.kpiDefinition.findMany({ where: { metricKey: { in: metricKeys } }, select: { id: true, metricKey: true, name: true, unit: true, displayFormat: true } }) : [],
    prisma.kpiObservation.groupBy({ by: ["reportingScope", "entityScope"], where: { publicationState: PUBLICATION_APPROVED, reportingScope: { not: null } } }),
    prisma.reviewSourceFile.findMany({ where: { periodId: period }, select: { storageKey: true } }),
    importRefs.length ? prisma.importRun.findMany({ where: { id: { in: importRefs } }, select: { id: true } }) : [],
    extractionRefs.length ? prisma.kpiObservation.findMany({ where: { extractionRunId: { in: extractionRefs } }, select: { extractionRunId: true }, distinct: ["extractionRunId"] }) : [],
  ]);
  const kpiIds = metrics.map((m) => m.id);
  const observations = kpiIds.length
    ? await prisma.kpiObservation.findMany({
        where: { kpiId: { in: kpiIds }, reportingPeriod: period, OR: [{ publicationState: PUBLICATION_APPROVED }, { sourceRef: briefSourceRef(period) }] },
        select: {
          id: true,
          kpiId: true,
          value: true,
          timeBasis: true,
          comparisonBasis: true,
          reportingScope: true,
          entityScope: true,
          entityId: true,
          publicationState: true,
          sourceRef: true,
          sourceCategory: true,
          sourceDocumentName: true,
          revision: true,
        },
        orderBy: { id: "asc" },
      })
    : [];

  const populations = new Map<string, PlanPopulation>();
  for (const p of KNOWN_POPULATIONS) populations.set(`${p.reportingScope}|${p.entityScope}`, p);
  for (const row of scopePairs) {
    if (!row.reportingScope) continue;
    const scope = { reportingScope: row.reportingScope, entityScope: row.entityScope ?? "" };
    populations.set(`${scope.reportingScope}|${scope.entityScope}`, { ...scope, label: scopeLabel(scope) });
  }

  const soWhats: BriefState["soWhats"] = {};
  for (const s of review?.soWhats ?? []) (soWhats[s.scope] ??= []).push({ headline: s.headline, body: s.body, tone: normalizeSoWhatTone(s.tone) });
  const citations: BriefState["citations"] = {};
  for (const c of review?.citations ?? []) (citations[c.scope] ??= []).push(c.sourceKey);
  const statuses: BriefState["statuses"] = {};
  for (const s of review?.pillarStatuses ?? []) statuses[s.strategicAreaId] = s.status;

  return {
    period,
    published: review?.status === "PUBLISHED",
    details: { preparedBy: review?.preparedBy ?? null, dataAsOf: isoDay(review?.dataAsOf) ?? null, meetingDate: isoDay(review?.meetingDate) ?? null },
    areas: areas.map((a) => ({ id: a.id, code: a.code, kind: a.kind === "ENABLER" ? "ENABLER" : "VALUE_DRIVER" })),
    soWhats,
    citations,
    statuses,
    sources: (review?.sources ?? []).map((s) => ({ key: s.key, title: s.title, kind: s.kind, location: s.location, retrieved: isoDay(s.retrieved) ?? null, covers: s.covers })),
    metrics,
    populations: [...populations.values()].sort((a, b) => a.label.localeCompare(b.label)),
    observations,
    sourceFiles: files.map((f) => f.storageKey),
    appRefs: [...imports.map((r) => `import-run:${r.id}`), ...extractions.map((r) => `extraction-run:${r.extractionRunId}`)],
  };
}

