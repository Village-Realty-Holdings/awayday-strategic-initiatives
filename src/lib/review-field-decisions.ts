import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { audit } from "@/lib/audit";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { planReviewBrief, type BriefState } from "@/lib/review-brief-plan";
import { loadBriefState } from "@/lib/review-brief-state";
import { writeBriefPlan } from "@/lib/review-brief-apply";
import { buildFieldRows, fieldCounts, planForFields, priorityProposals, SI_APP, singleSourceProposals, type AppFigure, type Decision, type FieldRow, type VersionPlan } from "@/lib/review-fields";
import { PUBLICATION_APPROVED, PUBLICATION_SUPERSEDED } from "@/lib/kpi";
import { BRIEF_SOURCE_CATEGORY } from "@/lib/review-brief-plan";
import type { Actor } from "@/lib/review-edits";
import { CHAT_KIND } from "@/lib/review-submitted-sources";
import { getSiAppPriority } from "@/lib/review-resource-priority";

// Per-field choices (Resources and the review): for each field a Resource states, an
// admin picks which source version's value the review uses. Nothing is filled
// in automatically. Each choice writes through the brief writer (observations
// with revisions, so-whats, statuses, an ImportRun, audit), with the source
// version as the document, and records a ReviewFieldDecision.

export type FieldReview = { state: BriefState | null; versions: VersionPlan[]; rows: FieldRow[]; counts: ReturnType<typeof fieldCounts>; app: AppFigure[] };

/** The latest version (with values) for the month of every Resource, planned against the stored review. */
async function loadVersionPlans(period: string): Promise<{ versions: VersionPlan[]; states: Map<string, BriefState> }> {
  const sources = await prisma.reviewSubmittedSource.findMany({
    where: { kind: { not: CHAT_KIND }, versions: { some: { periodId: period, values: { not: null } } } },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    take: 50,
    select: {
      id: true,
      title: true,
      priority: true,
      versions: { where: { periodId: period, values: { not: null } }, orderBy: { version: "desc" }, take: 1, select: { id: true, version: true, fileName: true, values: true, createdAt: true } },
    },
  });
  const versions: VersionPlan[] = [];
  const states = new Map<string, BriefState>();
  for (const s of sources) {
    const v = s.versions[0];
    if (!v?.values) continue;
    const state = await loadBriefState(v.values);
    if (!state || state.period !== period) continue;
    states.set(v.id, state);
    versions.push({ versionId: v.id, sourceId: s.id, title: s.title, priority: s.priority, version: v.version, fileName: v.fileName, values: v.values, createdAt: v.createdAt, plan: planReviewBrief(v.values, state) });
  }
  return { versions, states };
}

/**
 * The month's figures from the app's automatic imports (anything not written by
 * a review brief or a submitted source), newest per fact: the approved one, or
 * the one a source's value superseded.
 */
export async function loadAppFigures(period: string): Promise<AppFigure[]> {
  const rows = await prisma.kpiObservation.findMany({
    where: { reportingPeriod: period, entityId: null, publicationState: { in: [PUBLICATION_APPROVED, PUBLICATION_SUPERSEDED] }, NOT: { sourceCategory: BRIEF_SOURCE_CATEGORY } },
    orderBy: [{ refreshedAt: "desc" }, { observedAt: "desc" }],
    take: 5000,
    select: { id: true, kpiId: true, value: true, timeBasis: true, comparisonBasis: true, reportingScope: true, entityScope: true, publicationState: true, sourceDocumentName: true, refreshedAt: true, observedAt: true, kpi: { select: { metricKey: true } } },
  });
  const out = new Map<string, AppFigure>();
  for (const o of rows) {
    const factId = `${o.kpi.metricKey}|${o.timeBasis ?? ""}|${o.comparisonBasis ?? "ACTUAL"}|${o.reportingScope ?? ""}|${o.entityScope ?? ""}`;
    const approved = o.publicationState === PUBLICATION_APPROVED;
    const seen = out.get(factId);
    // The approved row wins; otherwise the newest superseded one.
    if (seen && (seen.approved || !approved)) continue;
    out.set(factId, { factId, observationId: o.id, kpiId: o.kpiId, raw: o.value, document: o.sourceDocumentName, at: o.refreshedAt ?? o.observedAt, approved });
  }
  return [...out.values()];
}

export async function loadFieldReview(period: string): Promise<FieldReview> {
  const [{ versions, states }, app, appRank] = await Promise.all([loadVersionPlans(period), loadAppFigures(period), getSiAppPriority()]);
  const decisions = await prisma.reviewFieldDecision.findMany({ where: { periodId: period }, take: 5000, select: { field: true, versionId: true, value: true, decidedBy: true, decidedAt: true } });
  const state = versions.length ? states.get(versions[0].versionId)! : await loadBriefState(`---\nperiod: ${period}\n---\n`);
  const rows = state ? buildFieldRows(state, versions, decisions as Decision[], app, appRank) : [];
  return { state, versions, rows, counts: fieldCounts(rows), app };
}

export type DecideResult = { ok: true; decided: number; written: number } | { ok: false; error: string; status: number };

/**
 * Uses the chosen version's value for each field. `picks` maps field → version;
 * "single" picks every waiting field that only one value is offered for.
 */
export async function decideFields(
  actor: Actor,
  input: { period: unknown; picks?: { field: string; versionId: string }[]; acceptSingle?: boolean; acceptPriority?: boolean | string[] },
): Promise<DecideResult> {
  if (actor.role !== "admin") return { ok: false, error: "Only admins can choose values for the review.", status: 403 };
  const period = typeof input.period === "string" && PERIOD_PATTERN.test(input.period) ? input.period : null;
  if (!period) return { ok: false, error: "Unknown month.", status: 400 };
  const review = await loadFieldReview(period);
  const rowsByKey = new Map(review.rows.map((r) => [r.key, r]));
  let picks = (input.picks ?? []).slice(0, 2000);
  if (input.acceptSingle) {
    picks = singleSourceProposals(review.rows).map(({ field, versionId }) => ({ field, versionId }));
  }
  if (input.acceptPriority) {
    // What the Resources' priority proposes (all of it, or the listed fields), as of now.
    const only = Array.isArray(input.acceptPriority) ? new Set(input.acceptPriority) : null;
    picks = priorityProposals(review.rows).filter((p) => !only || only.has(p.field)).map(({ field, versionId }) => ({ field, versionId }));
  }
  if (picks.length === 0) return { ok: true, decided: 0, written: 0 };
  for (const p of picks) {
    const r = rowsByKey.get(p.field);
    if (!r || !r.candidates.some((c) => c.versionId === p.versionId)) return { ok: false, error: `No source offers a value for ${p.field} in that version.`, status: 409 };
  }

  if (review.state?.published) return { ok: false, error: `${period} is published. Unpublish it before choosing values.`, status: 409 };
  let written = 0;
  const byVersion = new Map<string, Set<string>>();
  for (const p of picks) byVersion.set(p.versionId, (byVersion.get(p.versionId) ?? new Set()).add(p.field));
  const appFields = byVersion.get(SI_APP);
  byVersion.delete(SI_APP);
  if (appFields) written += await chooseAppFigures(actor, period, review, appFields);
  for (const [versionId, fields] of byVersion) {
    const v = review.versions.find((x) => x.versionId === versionId)!;
    const displays = new Map([...fields].map((f) => [f, rowsByKey.get(f)!.candidates.find((c) => c.versionId === versionId)!.display]));
    const r = await writeVersionFields(actor, period, v, displays);
    if (!r.ok) return r;
    written += r.written;
  }
  return { ok: true, decided: picks.length, written };
}

/**
 * Writes one version's values for the given fields through the brief writer
 * (observations with revisions, so-whats, statuses, an ImportRun, audit), with
 * the version as the document, and records the decisions. The version's brief
 * is planned again now, so anything changed since is caught by the checks.
 */
async function writeVersionFields(
  actor: Actor,
  period: string,
  v: Pick<VersionPlan, "versionId" | "title" | "version" | "fileName" | "values">,
  displays: ReadonlyMap<string, string>,
): Promise<{ ok: true; written: number } | { ok: false; error: string; status: number }> {
  const { versionId } = v;
  const fields = new Set(displays.keys());
  const state = await loadBriefState(v.values);
  if (!state) return { ok: false, error: "The source's values could not be read.", status: 409 };
  const full = planReviewBrief(v.values, state);
  if (!full.ok) return { ok: false, error: full.diagnostics.some((d) => d.rule === "month-published") ? `${period} is published. Unpublish it before choosing values.` : "The source's values no longer pass the checks.", status: 409 };
  const plan = planForFields(full, fields, v.values, state);
  const meta = await prisma.reviewSourceVersion.findUniqueOrThrow({ where: { id: versionId }, select: { contentHash: true } });
  const record = async (tx: Prisma.TransactionClient) => {
    for (const [field, value] of displays) {
      await tx.reviewFieldDecision.upsert({
        where: { periodId_field: { periodId: period, field } },
        create: { periodId: period, field, versionId, value, decidedById: actor.id, decidedBy: actor.name },
        update: { versionId, value, decidedById: actor.id, decidedBy: actor.name, decidedAt: new Date() },
      });
    }
  };
  let written = 0;
  if (plan.empty) {
    await prisma.$transaction(async (tx) => record(tx));
  } else {
    // The admin chose this value, so it replaces a figure loaded from another document.
    const accepted = new Set(plan.figures.filter((f) => f.action === "conflict").map((f) => f.id));
    await writeBriefPlan(actor, plan, {
      accepted,
      hash: meta.contentHash,
      documentId: `review-source:${versionId}`,
      documentName: `${v.title} v${v.version} (${v.fileName})`,
      inTransaction: record,
      summary: { via: "resources", versionId, fields: [...fields] },
    });
    written = plan.figures.length + plan.sections.filter((s) => s.changed).length + plan.statuses.length + plan.details.length;
  }
  await audit(actor.id, "UPDATE", "ReviewFieldDecision", `${period}:${versionId}`, { after: { fields: [...fields] } });
  return { ok: true, written };
}

/**
 * Accepts fields from one of the AI chat's suggestion versions (a brief Claude
 * wrote in the chat, kept as a version of the thread's "chat" resource). Same
 * writer and checks as a Resource; admins only; refused for a published month.
 */
export async function acceptVersionFields(actor: Actor, period: string, versionId: string, fields: readonly string[]): Promise<DecideResult> {
  if (actor.role !== "admin") return { ok: false, error: "Only admins can choose values for the review.", status: 403 };
  if (!PERIOD_PATTERN.test(period)) return { ok: false, error: "Unknown month.", status: 400 };
  const v = await prisma.reviewSourceVersion.findUnique({ where: { id: versionId }, select: { id: true, periodId: true, version: true, fileName: true, values: true, source: { select: { title: true, kind: true } } } });
  if (!v || v.periodId !== period || !v.values || v.source.kind !== CHAT_KIND) return { ok: false, error: "Unknown suggestion.", status: 404 };
  const state = await loadBriefState(v.values);
  if (!state) return { ok: false, error: "The suggestion could not be read.", status: 409 };
  if (state.published) return { ok: false, error: `${period} is published. Unpublish it before choosing values.`, status: 409 };
  const vp: VersionPlan = { versionId: v.id, sourceId: "", title: v.source.title, priority: Number.MAX_SAFE_INTEGER, version: v.version, fileName: v.fileName, values: v.values, createdAt: new Date(), plan: planReviewBrief(v.values, state) };
  const rows = new Map(buildFieldRows(state, [vp], []).map((r) => [r.key, r]));
  const displays = new Map<string, string>();
  for (const f of fields) {
    const c = rows.get(f)?.candidates[0];
    if (!c) return { ok: false, error: `The suggestion states no value for ${f}.`, status: 409 };
    displays.set(f, c.display);
  }
  if (displays.size === 0) return { ok: true, decided: 0, written: 0 };
  const r = await writeVersionFields(actor, period, vp, displays);
  return r.ok ? { ok: true, decided: displays.size, written: r.written } : r;
}

/**
 * Chooses SI App for figures: the automatic figure becomes the approved one
 * again (the source's figure is superseded, nothing is deleted) and the choice
 * is recorded with no version. Returns how many figures changed.
 */
async function chooseAppFigures(actor: Actor, period: string, review: FieldReview, fields: Set<string>): Promise<number> {
  const appByFact = new Map(review.app.map((a) => [a.factId, a]));
  const rowsByKey = new Map(review.rows.map((r) => [r.key, r]));
  const restored: { field: string; from: string | null; to: string }[] = [];
  const now = new Date();
  await prisma.$transaction(
    async (tx) => {
      for (const field of fields) {
        const a = appByFact.get(field.slice("figure:".length))!;
        const row = rowsByKey.get(field)!;
        if (!a.approved) {
          const auto = await tx.kpiObservation.findUniqueOrThrow({ where: { id: a.observationId }, select: { timeBasis: true, comparisonBasis: true, reportingScope: true, entityScope: true } });
          // The approved row of the same fact (a source's figure) is superseded; history is kept.
          const current = await tx.kpiObservation.findFirst({
            where: { kpiId: a.kpiId, reportingPeriod: period, entityId: null, publicationState: PUBLICATION_APPROVED, ...auto },
            select: { id: true, value: true },
          });
          if (current) await tx.kpiObservation.update({ where: { id: current.id }, data: { publicationState: PUBLICATION_SUPERSEDED, supersededAt: now } });
          await tx.kpiObservation.update({ where: { id: a.observationId }, data: { publicationState: PUBLICATION_APPROVED, supersededAt: null } });
          restored.push({ field, from: current?.value ?? null, to: a.raw });
        }
        const value = row.candidates.find((c) => c.versionId === SI_APP)!.display;
        await tx.reviewFieldDecision.upsert({
          where: { periodId_field: { periodId: period, field } },
          create: { periodId: period, field, versionId: null, value, decidedById: actor.id, decidedBy: actor.name },
          update: { versionId: null, value, decidedById: actor.id, decidedBy: actor.name, decidedAt: now },
        });
      }
    },
    { timeout: 60_000, isolationLevel: "Serializable" },
  );
  for (const r of restored) await audit(actor.id, "UPDATE", "KpiObservation", r.field, { before: { value: r.from }, after: { value: r.to, restored: "SI App" } });
  await audit(actor.id, "UPDATE", "ReviewFieldDecision", `${period}:${SI_APP}`, { after: { fields: [...fields] } });
  return restored.length;
}
