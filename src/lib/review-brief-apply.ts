import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { getActivePlan } from "@/lib/active-plan";
import { PUBLICATION_APPROVED, PUBLICATION_SUPERSEDED } from "@/lib/kpi";
import { parseIsoDay } from "@/lib/review-model";
import { revalidateReview, type Actor } from "@/lib/review-edits";
import { BRIEF_SOURCE_CATEGORY, briefSourceRef, planReviewBrief, type BriefPlan } from "@/lib/review-brief-plan";
import { loadBriefState } from "@/lib/review-brief-state";

// Loading a brief's state, previewing it and applying it. Admins only: a brief
// rewrites a whole month at once. Applying re-plans against the database and
// refuses when the result differs from the preview the admin saw (planHash), so
// nothing that changed in between is overwritten unseen.

export type BriefResult = { ok: true; plan: BriefPlan } | { ok: false; error: string; plan?: BriefPlan };

const FORBIDDEN = "Only admins can preview or apply a review brief.";

/** Lint plus the checks against the app's data, for anyone who can edit the review. */
export async function lintBriefWithData(text: string): Promise<BriefPlan> {
  return planReviewBrief(text, await loadBriefState(text));
}

export async function previewReviewBrief(actor: Actor, text: string): Promise<BriefResult> {
  if (actor.role !== "admin") return { ok: false, error: FORBIDDEN };
  const plan = await lintBriefWithData(text);
  return { ok: true, plan };
}

/**
 * Applies a brief exactly as previewed. `accept` lists the conflict ids the
 * admin chose to write over figures loaded from other documents; any conflict
 * not listed blocks the whole apply.
 */
export async function applyReviewBrief(actor: Actor, input: { text: string; planHash: string; accept?: readonly string[] }): Promise<BriefResult> {
  if (actor.role !== "admin") return { ok: false, error: FORBIDDEN };
  const plan = await lintBriefWithData(input.text);
  if (!plan.ok) return { ok: false, error: "The brief has errors. Preview it and fix them first.", plan };
  if (plan.planHash !== input.planHash) return { ok: false, error: "The brief or the stored review changed since the preview. Preview it again and check the changes.", plan };
  const accepted = new Set(input.accept ?? []);
  const unaccepted = plan.figures.filter((f) => f.action === "conflict" && !accepted.has(f.id));
  if (unaccepted.length > 0) return { ok: false, error: `${unaccepted.length} figure${unaccepted.length === 1 ? "" : "s"} would replace values loaded from other documents. Accept each by id, or remove it from the brief: ${unaccepted.map((f) => f.id).join(", ")}`, plan };
  if (plan.empty) return { ok: true, plan };

  const hash = createHash("sha256").update(input.text).digest("hex");
  await writeBriefPlan(actor, plan, { accepted, hash, documentId: `${briefSourceRef(plan.period!)}:${hash.slice(0, 12)}`, documentName: `Review brief ${plan.period}` });
  return { ok: true, plan };
}

/** Where written values come from: a whole brief, or one submitted source version (field decisions). */
export type BriefDocument = {
  accepted: ReadonlySet<string>;
  hash: string;
  documentId: string;
  documentName: string;
  /** Runs inside the same transaction, after the writes (e.g. recording a field decision). */
  inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
  summary?: Record<string, unknown>;
};

/**
 * Writes a checked plan in one serializable transaction (details, sections,
 * statuses, sources, figures with revisions, an ImportRun) and audits each
 * change. Callers check the plan, the admin role and accepted conflicts first.
 */
export async function writeBriefPlan(actor: Actor, plan: BriefPlan, doc: BriefDocument): Promise<void> {
  const { accepted, hash, documentId, documentName } = doc;
  const period = plan.period!;
  const sourceRef = briefSourceRef(period);
  const now = new Date();
  const toWrite = plan.figures.filter((f) => f.action === "create" || f.action === "revise" || (f.action === "conflict" && accepted.has(f.id)));
  const citedBy = new Map(plan.sections.map((s) => [s.heading, s.citationsAfter]));
  const sourceTitles = new Map((plan.sources.after ?? plan.sources.before).map((s) => [s.key, s.title]));
  const writtenFigures: { observationId: string; figure: (typeof toWrite)[number]; before: string | null }[] = [];

  await prisma.$transaction(
    async (tx) => {
      await tx.reviewPeriod.upsert({ where: { id: period }, create: { id: period, preparedBy: actor.name }, update: {} });
      if (plan.details.length > 0) {
        const data: { preparedBy?: string | null; dataAsOf?: Date | null; meetingDate?: Date | null } = {};
        for (const d of plan.details) {
          if (d.field === "preparedBy") data.preparedBy = d.after;
          else data[d.field] = parseIsoDay(d.after);
        }
        await tx.reviewPeriod.update({ where: { id: period }, data });
      }
      for (const section of plan.sections.filter((s) => s.changed)) {
        await tx.reviewSoWhat.deleteMany({ where: { periodId: period, scope: section.scope } });
        if (section.after.length) await tx.reviewSoWhat.createMany({ data: section.after.map((s, order) => ({ periodId: period, scope: section.scope, order, headline: s.headline, body: s.body, tone: s.tone })) });
        await tx.reviewCitation.deleteMany({ where: { periodId: period, scope: section.scope } });
        if (section.citationsAfter.length) await tx.reviewCitation.createMany({ data: section.citationsAfter.map((sourceKey, order) => ({ periodId: period, scope: section.scope, sourceKey, order })) });
      }
      for (const status of plan.statuses) {
        const where = { periodId_strategicAreaId: { periodId: period, strategicAreaId: status.areaId } };
        if (status.after) await tx.reviewPillarStatus.upsert({ where, create: { periodId: period, strategicAreaId: status.areaId, status: status.after, updatedBy: actor.name }, update: { status: status.after, updatedBy: actor.name } });
        else await tx.reviewPillarStatus.deleteMany({ where: { periodId: period, strategicAreaId: status.areaId } });
      }
      if (plan.sources.changed && plan.sources.after) {
        await tx.reviewSource.deleteMany({ where: { periodId: period } });
        await tx.reviewSource.createMany({
          data: plan.sources.after.map((s, order) => ({ periodId: period, key: s.key, order, title: s.title, kind: s.kind, location: s.location, retrieved: parseIsoDay(s.retrieved), covers: s.covers })),
        });
      }
      for (const figure of toWrite) {
        const identity = {
          reportingScope: figure.reportingScope,
          entityScope: figure.entityScope,
          comparisonBasis: figure.comparisonBasis,
          timeBasis: figure.timeBasis,
          entityId: null,
        };
        // An accepted conflict supersedes the other document's figure first: the
        // database allows one approved value per fact, and history is kept.
        if (figure.action === "conflict" && figure.existing) {
          await tx.kpiObservation.update({ where: { id: figure.existing.id }, data: { publicationState: PUBLICATION_SUPERSEDED, supersededAt: now } });
        }
        const cited = (citedBy.get(figure.section) ?? []).map((key) => `${key} ${sourceTitles.get(key) ?? ""}`.trim());
        const evidence = `${documentName}, "${figure.section}", line ${figure.line}: ${figure.label} ${figure.column} = ${figure.text}.${cited.length ? ` Cited sources: ${cited.join("; ")}.` : ""} Applied by ${actor.name}.`;
        const fields = {
          value: figure.value,
          observedAt: now,
          refreshedAt: now,
          quality: "VALID",
          publicationState: PUBLICATION_APPROVED,
          supersededAt: null,
          sourceDocumentId: documentId,
          sourceDocumentName: documentName,
          sourceDocumentVersion: hash.slice(0, 12),
          sourceContentHash: hash,
          sourceCategory: BRIEF_SOURCE_CATEGORY,
          sourceLocation: `${figure.section}, line ${figure.line}`,
          evidence,
          valueDerivation: "REPORTED",
        };
        const own = await tx.kpiObservation.findFirst({ where: { kpiId: figure.kpiId, reportingPeriod: period, sourceRef, ...identity }, select: { id: true, value: true } });
        const row = own
          ? await tx.kpiObservation.update({ where: { id: own.id }, data: { ...fields, revision: { increment: 1 } }, select: { id: true, revision: true } })
          : await tx.kpiObservation.create({ data: { kpiId: figure.kpiId, reportingPeriod: period, sourceRef, ...identity, ...fields }, select: { id: true, revision: true } });
        await tx.kpiObservationRevision.create({
          data: {
            observationId: row.id,
            revision: row.revision,
            value: figure.value,
            reportingScope: figure.reportingScope,
            comparisonBasis: figure.comparisonBasis,
            timeBasis: figure.timeBasis,
            entityId: null,
            sourceDocumentId: documentId,
            sourceDocumentVersion: hash.slice(0, 12),
            sourceContentHash: hash,
            sourceCategory: BRIEF_SOURCE_CATEGORY,
            sourceLocation: fields.sourceLocation,
            evidence,
            valueDerivation: "REPORTED",
            observedAt: now,
          },
        });
        writtenFigures.push({ observationId: row.id, figure, before: figure.existing?.value ?? own?.value ?? null });
      }
      if (plan.period) {
        const active = await getActivePlan();
        if (active) {
          await tx.importRun.create({
            data: {
              planVersionId: active.id,
              sourceFileName: `${documentName}.md`,
              sourceHash: hash,
              sourceRevision: hash.slice(0, 12),
              status: "CONFIRMED",
              summary: { kind: "review-brief", period, counts: plan.counts, accepted: [...accepted], sections: plan.sections.filter((s) => s.changed).map((s) => s.scope), ...doc.summary },
              createdBy: actor.name,
            },
          });
        }
      }
      await doc.inTransaction?.(tx);
    },
    { timeout: 60_000, isolationLevel: "Serializable" },
  );

  // One audit entry per kind of change, and one per figure written.
  await audit(actor.id, "IMPORT", "ReviewBrief", period, { after: { hash, counts: plan.counts, accepted: [...accepted] } });
  for (const d of plan.details) await audit(actor.id, "UPDATE", "ReviewPeriod", period, { before: { [d.field]: d.before }, after: { [d.field]: d.after } });
  for (const s of plan.sections.filter((x) => x.changed)) {
    await audit(actor.id, "UPDATE", "ReviewSoWhat", `${period}:${s.scope}`, {
      before: { items: s.before.map((i) => ({ headline: i.headline, tone: i.tone })), sources: s.citationsBefore },
      after: { items: s.after.map((i) => ({ headline: i.headline, tone: i.tone })), sources: s.citationsAfter },
    });
  }
  for (const s of plan.statuses) await audit(actor.id, s.after ? "UPDATE" : "DELETE", "ReviewPillarStatus", `${period}:${s.areaCode}`, { before: { status: s.before }, after: { status: s.after } });
  if (plan.sources.changed) await audit(actor.id, "UPDATE", "ReviewSource", period, { before: plan.sources.before.map((s) => s.key), after: plan.sources.after?.map((s) => s.key) });
  for (const w of writtenFigures) {
    await audit(actor.id, w.figure.action === "create" ? "CREATE" : "UPDATE", "KpiObservation", w.observationId, {
      before: { value: w.before, replaced: w.figure.action === "conflict" ? w.figure.existing?.source : undefined },
      after: { metricKey: w.figure.metricKey, reportingPeriod: period, fact: w.figure.id, value: w.figure.value },
    });
  }
  revalidateReview();
}
