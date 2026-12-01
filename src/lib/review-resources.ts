import { prisma } from "@/lib/prisma";
import { loadFieldReview } from "@/lib/review-field-decisions";
import { CHAT_KIND, listSubmittedSources } from "@/lib/review-submitted-sources";
import { emptyFocus, focusByScope, priorityProposals, reopenedFields, singleSourceProposals, sourceFocus, SI_APP, SI_APP_TITLE, type FocusGroup, type FocusItem } from "@/lib/review-fields";
import { getSiAppPriority } from "@/lib/review-resource-priority";
import { submittedType } from "@/lib/source-markdown";

// Resources (admins): every document the review draws on, across months, in
// priority order with SI App (the automatic imports) among them. For the chosen
// month, each one's fields by whether the review uses it. Plain, serialisable
// data for client components.

/** What a card's file-type badge shows. */
export type SourceKind = "html" | "pdf" | "pptx" | "xlsx" | "docx" | "csv" | "md" | "text" | "app" | "manual";

export type ResourceCard = {
  sourceId: string;
  title: string;
  kind: SourceKind;
  /** Rank in the one priority list (1 = first). */
  priority: number;
  /** Months it has a version for, newest first. */
  months: string[];
  /** It has a version for the chosen month. */
  inMonth: boolean;
  /** The chosen month's newest version, else the newest overall (null for SI App). */
  latest: {
    id: string;
    version: number;
    periodId: string;
    fileName: string;
    originalFileId: string | null;
    submittedBy: string | null;
    createdAt: string;
    hasMarkdown: boolean;
    valuesFrom: string | null;
    valuesError: string | null;
  } | null;
  versionCount: number;
  /** The version the month's fields come from (null when none states values; SI App for the automatic imports). */
  fieldsVersion: { id: string; version: number } | null;
  /** SI App: the documents the automatic figures were loaded from, with how many figures each. */
  documents: { name: string; figures: number }[];
  focus: Record<FocusGroup, FocusItem[]>;
  byScope: Record<string, Record<FocusGroup, number>>;
};

/** What priority proposes for the month, and what needs an admin instead. */
export type PrioritySummary = { total: number; contested: number; empty: number; reopened: number; /** Fields only one source states, waiting for "Use this". */ single: number };

export type ResourcesData = { period: string; published: boolean; cards: ResourceCard[]; priority: PrioritySummary };

export function kindOf(fileName: string, stored: string): SourceKind {
  if (stored === "manual") return "manual";
  return (submittedType(fileName)?.kind ?? stored) as SourceKind;
}

/** Every Resource and SI App, by priority, with the chosen month's fields. */
export async function loadResources(period: string): Promise<ResourcesData> {
  const [sources, review, appPriority] = await Promise.all([listSubmittedSources(null), loadFieldReview(period), getSiAppPriority()]);
  const cards = sources
    .filter((s) => s.versions.length > 0)
    .map((s): ResourceCard => {
      const latest = s.versions.find((v) => v.periodId === period) ?? s.versions[0];
      const fields = review.versions.find((v) => v.sourceId === s.id) ?? null;
      const focus = fields ? sourceFocus(review.rows, fields.versionId) : emptyFocus();
      return {
        sourceId: s.id,
        title: s.title,
        kind: kindOf(latest.fileName, s.kind),
        priority: s.priority,
        months: [...new Set(s.versions.map((v) => v.periodId))].sort().reverse(),
        inMonth: s.versions.some((v) => v.periodId === period),
        latest: {
          id: latest.id,
          version: latest.version,
          periodId: latest.periodId,
          fileName: latest.fileName,
          originalFileId: latest.originalFileId,
          submittedBy: latest.submittedBy,
          createdAt: latest.createdAt.toISOString(),
          hasMarkdown: latest.markdownChars > 0,
          valuesFrom: latest.valuesFrom,
          valuesError: latest.valuesError,
        },
        versionCount: s.versions.length,
        fieldsVersion: fields ? { id: fields.versionId, version: fields.version } : null,
        documents: [],
        focus,
        byScope: focusByScope(focus),
      };
    });

  // SI App: the automatic imports, at its rank.
  const documents = new Map<string, number>();
  for (const a of review.app) documents.set(a.document ?? "Automatic import", (documents.get(a.document ?? "Automatic import") ?? 0) + 1);
  const appFocus = sourceFocus(review.rows, SI_APP);
  const app: ResourceCard = {
    sourceId: SI_APP,
    title: SI_APP_TITLE,
    kind: "app",
    priority: appPriority,
    months: [],
    inMonth: review.app.length > 0,
    latest: null,
    versionCount: 0,
    fieldsVersion: review.app.length ? { id: SI_APP, version: 0 } : null,
    documents: [...documents].map(([name, figures]) => ({ name, figures })).sort((a, b) => b.figures - a.figures),
    focus: appFocus,
    byScope: focusByScope(appFocus),
  };
  const at = cards.findIndex((c) => c.priority >= appPriority);
  cards.splice(at < 0 ? cards.length : at, 0, app);
  const proposals = priorityProposals(review.rows);
  const priority = { total: proposals.length, contested: proposals.filter((p) => p.contested).length, empty: proposals.filter((p) => p.empty).length, reopened: reopenedFields(review.rows).length, single: singleSourceProposals(review.rows).length };
  return { period, published: review.state?.published ?? false, cards, priority };
}

export type SourceDetail = {
  sourceId: string;
  title: string;
  versions: { id: string; version: number; periodId: string; fileName: string; createdAt: string; submittedBy: string | null; via: string; valuesFrom: string | null; valuesError: string | null; hasMarkdown: boolean; originalFileId: string | null }[];
  /** The newest version's Markdown (cut for display), plain text. */
  markdown: string | null;
  markdownCut: boolean;
};

const DETAIL_MARKDOWN_CHARS = 200_000;

/** One Resource for its dialog: versions (all months) and the newest Markdown. */
export async function loadSourceDetail(sourceId: string): Promise<SourceDetail | null> {
  const s = await prisma.reviewSubmittedSource.findUnique({
    where: { id: sourceId },
    select: {
      id: true,
      title: true,
      kind: true,
      versions: {
        orderBy: { version: "desc" },
        take: 50,
        // Not the Markdown itself (up to 2 MB each): only the newest one is read, below.
        select: { id: true, version: true, periodId: true, fileName: true, createdAt: true, submittedBy: true, via: true, valuesFrom: true, valuesError: true, markdownFrom: true, originalFileId: true },
      },
    },
  });
  if (!s || s.kind === CHAT_KIND) return null;
  const newest = s.versions[0] ? await prisma.reviewSourceVersion.findUnique({ where: { id: s.versions[0].id }, select: { markdown: true } }) : null;
  const md = newest?.markdown ?? null;
  return {
    sourceId: s.id,
    title: s.title,
    versions: s.versions.map(({ markdownFrom, createdAt, ...v }) => ({ ...v, createdAt: createdAt.toISOString(), hasMarkdown: markdownFrom !== "none" })),
    markdown: md ? md.slice(0, DETAIL_MARKDOWN_CHARS) : null,
    markdownCut: (md?.length ?? 0) > DETAIL_MARKDOWN_CHARS,
  };
}
