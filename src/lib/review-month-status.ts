import { prisma } from "@/lib/prisma";
import { loadFieldReview } from "@/lib/review-field-decisions";
import { priorityProposals, reopenedFields, type FieldRow } from "@/lib/review-fields";
import { CHAT_KIND } from "@/lib/review-submitted-sources";
import { periodLabel, reviewSoWhatScopeList } from "@/lib/review-model";
import type { BriefState } from "@/lib/review-brief-plan";

// Where a month's review stands, as a checklist: the review assistant opens on
// it and Claude gets it every turn, so the chat can walk an admin through
// building the month (sources → values → priority → exceptions → narrative →
// details → publish). Read-only; computed from the app's own data.

export type StepKey = "sources" | "values" | "priority" | "exceptions" | "narrative" | "details" | "publish";
export type MonthStep = { key: StepKey; label: string; done: boolean; detail: string };

export type MonthStatus = {
  period: string;
  previous: string | null;
  published: boolean;
  steps: MonthStep[];
  /** Resources that had a file last month and have none this month. */
  missing: { sourceId: string; title: string }[];
  /** This month's versions with Markdown but no values yet. */
  unread: { versionId: string; title: string }[];
  /** Review sections with no so-whats. */
  emptySections: string[];
  missingDetails: string[];
  counts: { proposals: number; contested: number; empty: number; reopened: number; decided: number; fields: number };
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DETAIL_LABEL = { preparedBy: "Prepared by", dataAsOf: "Data as of", meetingDate: "Meeting date" } as const;
const SCOPE_LABEL: Record<string, string> = { READING: "How to read", SUMMARY: "Summary", FINANCIALS: "Financials" };

/** The checklist from loaded data (pure, for tests). */
export function buildMonthSteps(input: {
  period: string;
  previous: string | null;
  state: BriefState | null;
  rows: readonly FieldRow[];
  inMonth: number;
  missing: MonthStatus["missing"];
  unread: MonthStatus["unread"];
}): MonthStatus {
  const { state, rows } = input;
  const proposals = priorityProposals(rows);
  const reopened = reopenedFields(rows);
  const contested = proposals.filter((p) => p.contested).length;
  const scopes = state ? reviewSoWhatScopeList(state.areas.map((a) => a.code)) : [];
  const emptySections = scopes.filter((s) => !(state?.soWhats[s]?.length));
  const missingDetails = state ? (Object.keys(DETAIL_LABEL) as (keyof typeof DETAIL_LABEL)[]).filter((k) => !state.details[k]).map((k) => DETAIL_LABEL[k]) : [];
  const published = state?.published ?? false;
  const steps: MonthStep[] = [
    {
      key: "sources",
      label: "Sources",
      done: input.inMonth > 0 && input.missing.length === 0,
      detail:
        input.inMonth === 0
          ? `No files for ${periodLabel(input.period)} yet.`
          : input.missing.length
            ? `${plural(input.missing.length, "resource")} from ${input.previous ? periodLabel(input.previous) : "last month"} not here yet: ${input.missing.map((m) => m.title).join(", ")}.`
            : `${plural(input.inMonth, "file")} for the month.`,
    },
    {
      key: "values",
      label: "Values read",
      done: input.unread.length === 0 && input.inMonth > 0,
      detail: input.unread.length ? `${plural(input.unread.length, "file")} not read yet: ${input.unread.map((u) => u.title).join(", ")}.` : input.inMonth ? "Every file's values are read." : "Nothing to read yet.",
    },
    {
      key: "priority",
      label: "Priority",
      done: proposals.length === 0,
      detail: proposals.length ? `Priority proposes ${plural(proposals.length, "value")}${proposals.filter((p) => p.empty).length ? ` (${proposals.filter((p) => p.empty).length} where the review has none)` : ""}.` : "Nothing left to accept.",
    },
    {
      key: "exceptions",
      label: "Exceptions",
      done: contested === 0 && reopened.length === 0,
      detail:
        contested + reopened.length === 0
          ? "No disagreements between sources."
          : [contested && `sources disagree on ${plural(contested, "proposed field")}`, reopened.length && `${plural(reopened.length, "decided field")} disagree with a newer source`].filter(Boolean).join("; ") + ".",
    },
    {
      key: "narrative",
      label: "Narrative",
      done: emptySections.length === 0,
      detail: emptySections.length ? `No so-whats yet for ${emptySections.map((s) => SCOPE_LABEL[s] ?? s).join(", ")}.` : "Every section has its so-whats.",
    },
    { key: "details", label: "Details", done: missingDetails.length === 0, detail: missingDetails.length ? `Missing: ${missingDetails.join(", ")}.` : "Prepared by, data as of and meeting date are set." },
    { key: "publish", label: "Publish", done: published, detail: published ? "Published." : "Not published yet." },
  ];
  return {
    period: input.period,
    previous: input.previous,
    published,
    steps,
    missing: input.missing,
    unread: input.unread,
    emptySections,
    missingDetails,
    counts: { proposals: proposals.length, contested, empty: proposals.filter((p) => p.empty).length, reopened: reopened.length, decided: rows.filter((r) => r.decision).length, fields: rows.length },
  };
}

export async function loadMonthStatus(period: string): Promise<MonthStatus> {
  const [review, previousRow, versions] = await Promise.all([
    loadFieldReview(period),
    prisma.reviewPeriod.findFirst({ where: { id: { lt: period } }, orderBy: { id: "desc" }, select: { id: true } }),
    prisma.reviewSourceVersion.findMany({
      // Files only: the chat's suggestions and people's manual input are not documents to collect.
      where: { periodId: period, source: { kind: { notIn: [CHAT_KIND, "manual"] } } },
      orderBy: { version: "desc" },
      take: 200,
      select: { id: true, sourceId: true, values: true, markdownFrom: true, source: { select: { title: true } } },
    }),
  ]);
  const previous = previousRow?.id ?? null;
  const here = new Set(versions.map((v) => v.sourceId));
  const lastMonth = previous
    ? await prisma.reviewSubmittedSource.findMany({ where: { kind: { notIn: [CHAT_KIND, "manual"] }, versions: { some: { periodId: previous } } }, orderBy: { priority: "asc" }, take: 100, select: { id: true, title: true } })
    : [];
  // The newest version per resource decides whether its values are read.
  const newest = new Map<string, (typeof versions)[number]>();
  for (const v of versions) if (!newest.has(v.sourceId)) newest.set(v.sourceId, v);
  return buildMonthSteps({
    period,
    previous,
    state: review.state,
    rows: review.rows,
    inMonth: here.size,
    missing: lastMonth.filter((s) => !here.has(s.id)).map((s) => ({ sourceId: s.id, title: s.title })),
    unread: [...newest.values()].filter((v) => v.values === null && v.markdownFrom !== "none").map((v) => ({ versionId: v.id, title: v.source.title })),
  });
}

/** The checklist as text for the model. */
export function statusText(s: MonthStatus): string {
  return [
    `Month: ${periodLabel(s.period)} (${s.period})${s.published ? ", published (read-only: suggest nothing that writes)" : ""}.`,
    ...s.steps.map((step) => `- [${step.done ? "x" : " "}] ${step.label}: ${step.detail}`),
  ].join("\n");
}
