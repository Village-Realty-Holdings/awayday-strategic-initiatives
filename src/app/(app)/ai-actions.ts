"use server";

import { prisma } from "@/lib/prisma";
import { requireAppEditor } from "@/lib/app-guards";
import { requireAdmin, requireApp } from "@/lib/session";
import { activePlanInitiativeWhere } from "@/lib/active-plan";
import { complete, HOUSE_STYLE } from "@/lib/ai";
import { getAiFeatures } from "@/lib/ai-features";
import { STATUS_META } from "@/lib/initiatives";
import { getEbitdaBuild } from "@/lib/strategy-reference-data";
import type { EbitdaBuild } from "@/lib/strategy-reference";
import { rateLimit } from "@/lib/rate-limit";
import { AI_CALLS_PER_HOUR } from "@/lib/ai-rate-limit";
import { askRole } from "@/lib/ask-help";
import { ASK_LIMITS, askSystem, askUserTurn, buildAskContext } from "@/lib/ask";

const usd = (n: number | null) => (n === null ? "n/a" : `$${n}M`);

// One-line EBITDA summary for the Ask panel; empty until an admin enters the build.
function ebitdaSummary(e: EbitdaBuild | null): string {
  if (!e) return "";
  const growth = e.ytdGrowth === null ? "" : `; +$${e.ytdGrowth}M YTD`;
  return `EBITDA: lender-defined ${usd(e.lender)}, valuation-basis ${usd(e.valuation)}; 2026 target ${usd(e.target2026)}, 2027 exit target ${usd(e.target2027)}${growth}.`;
}

/** `used`: what an Ask answer drew on (help, which reviews, the live portfolio). */
export type AiResult = { ok: true; text: string; used?: string[] } | { ok: false; error: string };

function fail(e: unknown): AiResult {
  // Log the real error server-side; never return internals to the client.
  console.error("[ai-actions]", e);
  return { ok: false, error: "Something went wrong calling the model. Please try again." };
}

// Every action below checks getAiFeatures() first: the buttons are hidden when
// AI is off or has no key, and the server refuses as well.

// Per-user cap so a logged-in user can't run up Anthropic cost (the shared limit in ai-rate-limit.ts).
async function aiThrottle(userId: string): Promise<AiResult | null> {
  const rl = await rateLimit(`ai:${userId}`, AI_CALLS_PER_HOUR, 60 * 60 * 1000);
  if (rl.allowed) return null;
  return { ok: false, error: `AI usage limit reached. Try again in about ${Math.ceil(rl.retryAfterSec / 60)} minutes.` };
}

const CHARTER_TASKS: Record<string, string> = {
  objective:
    "Sharpen the OBJECTIVE into one measurable sentence that is clearly done or not done at closeout. Return only the sentence.",
  deliverables:
    "Propose 3-5 concrete DELIVERABLES (the tangible outputs this initiative ships). Return a short bulleted list.",
  scope:
    "List the top SCOPE-CREEP RISKS for this initiative: adjacent work that should be explicitly kept out of scope. Return a short bulleted list.",
  plan:
    "Draft a HIGH-LEVEL PLAN of 3-5 milestones with the partners or functions each needs. Return a short numbered list.",
};

export async function assistCharter(initiativeId: string, kind: string): Promise<AiResult> {
  try {
    // As its buttons: the charter assists are offered to editors and admins.
    const session = await requireAppEditor();
    const ai = await getAiFeatures();
    if (!ai.available) return { ok: false, error: ai.reason ?? "AI features are unavailable." };
    const throttled = await aiThrottle(session.user.id);
    if (throttled) return throttled;
    const task = CHARTER_TASKS[kind];
    if (!task) return { ok: false, error: "Unknown assist." };
    const i = await prisma.initiative.findUnique({ where: { id: initiativeId } });
    if (!i) return { ok: false, error: "Initiative not found." };

    const context = [
      `Initiative: ${i.code} - ${i.name}`,
      i.cimDriver && `CIM driver: ${i.cimDriver}`,
      i.teamLead && `Lead: ${i.teamLead}`,
      i.secondaryLead && `Secondary lead: ${i.secondaryLead}`,
      `Value ${i.value}/5, Lift ${i.lift}/5`,
      i.progressTarget && `Targeted value: $${i.progressTarget}`,
      i.problem && `Current problem statement: ${i.problem}`,
      i.valueWhenComplete && `Current objective: ${i.valueWhenComplete}`,
      i.workRequired && `Current deliverables: ${i.workRequired}`,
      (i.quantMetric || i.quantTarget) && `KPI: ${i.quantMetric ?? ""} ${i.quantTarget ? `-> ${i.quantTarget}` : ""}`,
    ]
      .filter(Boolean)
      .join("\n");

    const text = await complete({
      system: HOUSE_STYLE,
      user: `${task}\n\nContext for this initiative:\n${context}`,
      maxTokens: 450,
      context: { module: "INITIATIVES", feature: "charter-assist", userId: session.user.id },
    });
    return { ok: true, text };
  } catch (e) {
    return fail(e);
  }
}

export async function draftFromName(name: string, cim: string): Promise<AiResult> {
  try {
    // As its button: on the new-initiative page, which is the admins'.
    const session = await requireAdmin();
    const ai = await getAiFeatures();
    if (!ai.available) return { ok: false, error: ai.reason ?? "AI features are unavailable." };
    const throttled = await aiThrottle(session.user.id);
    if (throttled) return throttled;
    if (typeof name !== "string" || !name.trim()) return { ok: false, error: "Enter an initiative name first." };
    // A name and a driver, not a document: an action takes megabytes, and every character here is billed.
    if (name.length > 200 || String(cim ?? "").length > 200) return { ok: false, error: "The name and the CIM driver take up to 200 characters each." };

    const text = await complete({
      system: HOUSE_STYLE,
      user:
        `Draft a starter charter for a new strategic initiative named "${name}"` +
        (cim ? ` under the CIM driver "${cim}".` : ".") +
        ` Respond with STRICT JSON only, no prose, in this exact shape:\n` +
        `{"objective":"...","deliverables":"...","kpi":"..."}\n` +
        `objective = one measurable sentence. ` +
        `deliverables = a short comma or newline separated list. kpi = "Metric -> target".`,
      maxTokens: 600,
      context: { module: "INITIATIVES", feature: "draft-from-name", userId: session.user.id },
    });
    return { ok: true, text };
  } catch (e) {
    return fail(e);
  }
}

export async function askBoard(question: string): Promise<AiResult> {
  try {
    const session = await requireApp("initiatives");
    const ai = await getAiFeatures();
    if (!ai.available) return { ok: false, error: ai.reason ?? "AI features are unavailable." };
    const throttled = await aiThrottle(session.user.id);
    if (throttled) return throttled;
    if (typeof question !== "string" || !question.trim()) return { ok: false, error: "Ask a question first." };
    if (question.length > ASK_LIMITS.question) return { ok: false, error: `Keep the question under ${ASK_LIMITS.question} characters.` };

    const where = await activePlanInitiativeWhere();
    const [initiatives, risks, ebitda] = await Promise.all([
      prisma.initiative.findMany({ where }),
      prisma.cimRisk.findMany({ include: { initiatives: true } }),
      getEbitdaBuild(),
    ]);
    const counts = { total: initiatives.length, done: 0, atRisk: 0, offTrack: 0 };
    const behindList: string[] = [];
    for (const i of initiatives) {
      if (i.status === "COMPLETE" || i.pctComplete >= 0.999) counts.done++;
      else if (i.status === "AT_RISK") counts.atRisk++;
      else if (i.status === "OFF_TRACK") counts.offTrack++;
      if (i.status === "AT_RISK" || i.status === "OFF_TRACK") behindList.push(`${i.code} ${i.name} (${STATUS_META[i.status].label}, ${Math.round(i.pctComplete * 100)}%)`);
    }
    const criticalRisks = risks.filter((r) => r.critical).map((r) => `${r.code} ${r.risk}`);

    const portfolio = [
      ebitdaSummary(ebitda),
      `Initiatives: ${counts.total} total, ${counts.done} complete, ${counts.atRisk} at-risk, ${counts.offTrack} off-track.`,
      behindList.length ? `At-risk and off-track initiatives: ${behindList.slice(0, 12).join("; ")}.` : "",
      criticalRisks.length ? `Critical CIM risks: ${criticalRisks.join("; ")}.` : "",
    ]
      .filter(Boolean)
      .join("\n");

    // What the asker may see is decided here from the session's role, never from the question.
    const role = askRole(session.user.role);
    const ctx = await buildAskContext(role, question, portfolio);
    const text = await complete({
      system: askSystem(role, HOUSE_STYLE),
      user: askUserTurn(ctx, question),
      maxTokens: 900,
      context: { module: "INITIATIVES", feature: "ask-board", userId: session.user.id },
    });
    return { ok: true, text, used: ctx.used };
  } catch (e) {
    return fail(e);
  }
}
