import { prisma } from "@/lib/prisma";
import { periodLabel } from "@/lib/review-model";
import { getPublishedReview, reviewTextForAsk } from "@/lib/review-snapshots";
import { helpFor, type AskRole } from "@/lib/ask-help";

// What Ask may see, by role. The server decides from the session's role; the
// question never widens it. Everyone: help for their role, published reviews
// (the newest, and a month the question names) and the live portfolio snapshot
// the pages already show. Editors and admins also get draft months. Nothing
// here writes.

export const ASK_LIMITS = { reviewChars: 40_000, months: 2, question: 2000 } as const;

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** Months a question names ("2026-10", "October 2026", "Oct", "last month"), among the known periods, newest first. */
export function monthsInQuestion(question: string, periods: readonly string[]): string[] {
  const q = question.toLowerCase();
  const found = new Set<string>();
  for (const m of q.matchAll(/\b(20\d{2})-(0[1-9]|1[0-2])\b/g)) found.add(`${m[1]}-${m[2]}`);
  MONTHS.forEach((name, i) => {
    const re = new RegExp(`\\b(${name}|${name.slice(0, 3)})\\b(?:\\s+(20\\d{2}))?`, "g");
    for (const m of q.matchAll(re)) {
      // "may" is also a verb: only with a year.
      if (name === "may" && !m[2]) continue;
      const mm = String(i + 1).padStart(2, "0");
      // A month with no year: the newest known period in that month.
      const id = m[2] ? `${m[2]}-${mm}` : periods.find((p) => p.endsWith(`-${mm}`));
      if (id) found.add(id);
    }
  });
  return [...found].filter((p) => periods.includes(p)).sort().reverse();
}

export type AskSection = { label: string; text: string };
export type AskContext = { role: AskRole; sections: AskSection[]; used: string[] };

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[cut at ${n} characters]` : s);

/** The review text the role may read for the question: published months for everyone, drafts for editors and admins. */
export async function reviewSections(role: AskRole, question: string): Promise<{ sections: AskSection[]; used: string[] }> {
  const periods = await prisma.reviewPeriod.findMany({ orderBy: { id: "desc" }, take: 60, select: { id: true, status: true } });
  const published = periods.filter((p) => p.status === "PUBLISHED").map((p) => p.id);
  const drafts = periods.filter((p) => p.status !== "PUBLISHED").map((p) => p.id);
  const visible = role === "user" ? published : periods.map((p) => p.id);
  const named = monthsInQuestion(question, visible);
  // The named months, else the newest published month (and, for editors and admins, a newer draft).
  const wanted = named.length ? named.slice(0, ASK_LIMITS.months) : [published[0], role !== "user" && drafts[0] && (!published[0] || drafts[0] > published[0]) ? drafts[0] : null].filter((p): p is string => !!p);
  const sections: AskSection[] = [];
  const used: string[] = [];
  for (const period of wanted) {
    if (published.includes(period)) {
      const r = await getPublishedReview(period);
      if (!r) continue;
      sections.push({ label: `review ${period} published`, text: cut(r.markdown, ASK_LIMITS.reviewChars) });
      used.push(`${periodLabel(period)} review (published)`);
    } else if (role !== "user") {
      sections.push({ label: `review ${period} DRAFT (not published; may change)`, text: cut(await reviewTextForAsk(period), ASK_LIMITS.reviewChars) });
      used.push(`${periodLabel(period)} review (draft)`);
    }
  }
  if (role === "user" && named.length === 0 && monthsInQuestion(question, periods.map((p) => p.id)).length) {
    sections.push({ label: "note", text: "The month the question names has no published review yet; only published reviews are available to this user." });
  }
  return { sections, used };
}

/** Ask's context for a role and a question. `portfolio` is the live snapshot text everyone may read. */
export async function buildAskContext(role: AskRole, question: string, portfolio: string): Promise<AskContext> {
  const help = helpFor(role);
  const review = await reviewSections(role, question);
  const sections: AskSection[] = [
    { label: "help", text: help.map((t) => `## ${t.title}\n${t.text}`).join("\n\n") },
    ...review.sections,
    ...(portfolio ? [{ label: "portfolio (live)", text: portfolio }] : []),
  ];
  return { role, sections, used: ["Help", ...review.used, ...(portfolio ? ["Live portfolio"] : [])] };
}

const ROLE_LINE: Record<AskRole, string> = {
  user: "The person asking is a user: they read the review and pages and post updates for the SIs they lead. They can't edit the review, publish, or open Admin or Resources; don't tell them how to.",
  editor: "The person asking is an editor: they can also edit the review in Edit Mode, but can't publish or open Admin or Resources; don't tell them how to.",
  admin: "The person asking is an admin: they can do everything in the app.",
};

/** The system prompt for Ask (its rules; the context goes in the user turn). */
export function askSystem(role: AskRole, houseStyle: string): string {
  return [
    houseStyle,
    "You are Ask in the Awayday Strategic Initiatives (SI) app. You answer two kinds of questions: how to use SI, from <help>, and questions about the board and the monthly Strategy Review, from the <review> and <portfolio> text.",
    ROLE_LINE[role],
    "Use only the text provided. Say which month and section (or help topic) an answer comes from. If the text doesn't contain the answer, say so plainly; never guess numbers. If you use a draft review, say it is a draft and may change.",
    "Keep it short and plain: sentences and '- ' bullets, no headings or tables.",
  ].join("\n");
}

/** The user turn: the context in tagged sections, then the question. */
export function askUserTurn(ctx: AskContext, question: string): string {
  return [...ctx.sections.map((s) => `<context source="${s.label}">\n${s.text}\n</context>`), `Question: ${question}`].join("\n\n");
}
