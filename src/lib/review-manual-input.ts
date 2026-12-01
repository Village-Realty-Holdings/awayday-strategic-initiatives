import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { audit } from "@/lib/audit";
import { loadBriefState } from "@/lib/review-brief-state";
import { planReviewBrief } from "@/lib/review-brief-plan";
import { buildFieldRows, type VersionPlan } from "@/lib/review-fields";
import { PERIOD_PATTERN } from "@/lib/review-model";
import { getSiAppPriority } from "@/lib/review-resource-priority";

// Manual input as a Resource (plan: docs/plan-manual-sources-ask-roles.md, part 1).
// A value someone types on the review is a source that names them: each person
// has one "Manual · <name>" resource in the ranked Resources list, and each save
// on the review adds a version to it (the month, who, when) holding a small
// review brief that states only the fields they changed. The save is also
// recorded as the field's decision, so priority never overrides it in bulk.
// The edit itself is written by review-edits.ts as before; this only records
// where the value came from. It never throws and never blocks the edit: a brief
// that doesn't lint (unusual text) is skipped and logged.

export const MANUAL_KIND = "manual";

export type ManualParts = {
  details?: { preparedBy?: string | null; dataAsOf?: string | null; meetingDate?: string | null };
  /** A section's so-whats and/or status. `heading` is the brief heading: Reading, Summary, Financials, Pillar <code>, Enabler <code>. */
  sections?: { heading: string; status?: string | null; items?: { headline: string; body: string | null; tone: string | null }[] }[];
  /** A pillar's measure value, typed on the review (stored as a point-in-time, consolidated figure). */
  figures?: { heading: string; metric: string; key: string; value: string }[];
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => oneLine(s).replace(/\|/g, "/");

/** The brief stating only these parts. Pure. */
export function manualBrief(period: string, parts: ManualParts): string {
  const front = [`period: ${period}`];
  const d = parts.details ?? {};
  if (d.preparedBy) front.push(`prepared_by: ${oneLine(d.preparedBy)}`);
  if (d.dataAsOf) front.push(`data_as_of: ${d.dataAsOf}`);
  if (d.meetingDate) front.push(`meeting_date: ${d.meetingDate}`);
  const out = ["---", ...front, "---", ""];
  const byHeading = new Map<string, string[]>();
  const add = (heading: string, lines: string[]) => byHeading.set(heading, [...(byHeading.get(heading) ?? []), ...lines]);
  for (const s of parts.sections ?? []) {
    const lines: string[] = [];
    if (s.status) lines.push(`status: ${oneLine(s.status)}`);
    for (const i of s.items ?? []) lines.push(`- **${oneLine(i.headline)}**${i.body ? ` ${oneLine(i.body)}` : ""}${i.tone ? ` {tone: ${i.tone.toLowerCase()}}` : ""}`);
    add(s.heading, lines);
  }
  for (const f of parts.figures ?? []) add(f.heading, ["figures: Awayday consolidated", "| Metric | Key | As of |", "|---|---|---|", `| ${cell(f.metric)} | ${cell(f.key)} | ${cell(f.value)} |`]);
  for (const [heading, lines] of byHeading) out.push(`# ${heading}`, ...lines, "");
  return out.join("\n");
}

/** The person's manual resource, created at the top of the ranked list the first time. */
async function manualSource(actor: { id: string; name: string }): Promise<string> {
  const found = await prisma.reviewSubmittedSource.findUnique({ where: { kind_ownerUserId: { kind: MANUAL_KIND, ownerUserId: actor.id } }, select: { id: true } });
  if (found) return found.id;
  // Above every resource and SI App (whose rank is a setting).
  const [top, appRank] = await Promise.all([
    prisma.reviewSubmittedSource.findFirst({ where: { kind: { not: "chat" } }, orderBy: { priority: "asc" }, select: { priority: true } }),
    getSiAppPriority(),
  ]);
  try {
    const created = await prisma.reviewSubmittedSource.create({
      data: { title: `Manual · ${actor.name}`, kind: MANUAL_KIND, ownerUserId: actor.id, priority: Math.min(top?.priority ?? 1, appRank, 1) - 1, createdById: actor.id, createdBy: actor.name },
      select: { id: true },
    });
    return created.id;
  } catch {
    // Created by a concurrent save.
    const again = await prisma.reviewSubmittedSource.findUnique({ where: { kind_ownerUserId: { kind: MANUAL_KIND, ownerUserId: actor.id } }, select: { id: true } });
    if (!again) throw new Error("manual resource");
    return again.id;
  }
}

/**
 * Records a save on the review as the person's manual input: a new version of
 * their manual resource stating the fields, and those fields' decisions. Returns
 * the fields recorded, or null when nothing was (never throws).
 */
export async function recordManualInput(actor: { id: string; name: string }, period: string, parts: ManualParts): Promise<{ versionId: string; fields: string[] } | null> {
  try {
    if (!PERIOD_PATTERN.test(period)) return null;
    const text = manualBrief(period, parts);
    const state = await loadBriefState(text);
    if (!state) return null;
    const plan = planReviewBrief(text, state);
    // A manual brief is stored, never applied: a details-only save has no sections, and a published month is checked by the edit itself.
    const errors = plan.diagnostics.filter((d) => d.severity === "error" && d.rule !== "month-published" && d.rule !== "no-sections");
    if (errors.length) {
      console.error("manual input not recorded: the brief does not lint", period, errors.map((e) => e.rule).join(","));
      return null;
    }
    const vp: VersionPlan = { versionId: "manual", sourceId: "", title: "Manual", priority: 0, version: 0, fileName: "manual.md", values: text, createdAt: new Date(), plan };
    const stated = buildFieldRows(state, [vp], []).filter((r) => r.candidates[0]);
    if (stated.length === 0) return null;

    const sourceId = await manualSource(actor);
    const now = new Date();
    const versionId = await prisma.$transaction(async (tx) => {
      const last = await tx.reviewSourceVersion.findFirst({ where: { sourceId }, orderBy: { version: "desc" }, select: { version: true } });
      const v = await tx.reviewSourceVersion.create({
        data: {
          sourceId,
          version: (last?.version ?? 0) + 1,
          periodId: period,
          fileName: `manual-${period}.md`,
          markdownFrom: "none",
          values: text,
          valuesFrom: "manual",
          valuesAt: now,
          contentHash: createHash("sha256").update(text).digest("hex"),
          via: "MANUAL",
          submittedById: actor.id,
          submittedBy: actor.name,
        },
        select: { id: true },
      });
      for (const r of stated) {
        const data = { versionId: v.id, value: r.candidates[0].display, decidedById: actor.id, decidedBy: actor.name, decidedAt: now };
        await tx.reviewFieldDecision.upsert({ where: { periodId_field: { periodId: period, field: r.key } }, create: { periodId: period, field: r.key, ...data }, update: data });
      }
      return v.id;
    });
    await audit(actor.id, "CREATE", "ReviewSourceVersion", versionId, { after: { period, via: "MANUAL", fields: stated.map((r) => r.key) } });
    return { versionId, fields: stated.map((r) => r.key) };
  } catch (e) {
    console.error("manual input not recorded", period, e instanceof Error ? e.message : e);
    return null;
  }
}
