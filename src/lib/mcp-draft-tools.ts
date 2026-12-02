import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { FORM_FIELDS } from "@/lib/plan-draft-form";
import { activeDraft, DraftRefused, loadDraft, planDraftEnabled, type Tx } from "@/lib/plan-draft-db";
import { changeWhere, countOpen, fieldLabel, namesAt, ROW_SELECT, stateOf, targetLabel, type Row } from "@/lib/plan-draft-list";
import { defineTool, norm, type Tool, type ToolOutput } from "@/lib/mcp-tool";

// The plan draft over MCP, read-only (design §12, PR P6): what would go live if
// an admin published now. Read access, like the plan itself; hidden while the
// `plan.draft` setting is off. Always one bounded page.

export const DRAFT_PAGE_MAX = 50;
const VALUE_MAX = 600;
const OFF: ToolOutput = { text: "The plan draft is switched off.", isError: true };

/** What a cut value ends with, so a reader never takes it for the whole value (and sends it back as `expected`). */
export const CUT_MARK = "… [cut: not the whole value]";

/** A value cut to a bounded length and marked as cut: text as it is, rows and objects as JSON. */
function bounded(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  const text = typeof v === "string" ? v : JSON.stringify(v);
  return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - CUT_MARK.length)}${CUT_MARK}` : typeof v === "string" ? v : typeof v === "number" ? v : text;
}

export const DRAFT_TOOLS: Tool[] = [
  defineTool({
    name: "get_plan_draft",
    title: "Get the plan draft",
    description:
      "The plan's unpublished draft: how many changes it holds since the last published version, and its changes, newest first, one page at a time (what, who, when, before and after, source, state; a long before or after is cut and says so). Name an initiative to see only its changes and its charter as the draft holds it. Nothing in the draft is live until an admin publishes it; get_initiative shows live values.",
    access: "read",
    available: () => planDraftEnabled(prisma),
    input: z.object({
      initiative: z.string().min(1).max(60).optional().describe("An initiative's code, to see only its changes and its draft charter."),
      pillar: z.string().min(1).max(60).optional().describe("A pillar's code, to see only its changes."),
      state: z.enum(["active", "undone", "published", "all"]).optional().describe("Defaults to active: what a publish would include."),
      limit: z.number().int().min(1).max(DRAFT_PAGE_MAX).optional().describe(`Changes per page, at most ${DRAFT_PAGE_MAX} (default 20).`),
      before: z.number().int().min(1).optional().describe("Only changes before this number: nextBefore from the last page."),
    }),
    run: async (_actor, { initiative, pillar, state = "active", limit = 20, before }) => {
      const db = prisma as unknown as Tx;
      const draft = await activeDraft(db);
      if (!draft) return (await planDraftEnabled(prisma)) ? { text: "The active plan has no draft yet.", isError: true } : OFF;
      let loaded;
      try {
        loaded = await loadDraft(db, draft.draftId);
      } catch (e) {
        if (e instanceof DraftRefused) return { text: e.message, isError: true };
        throw e;
      }
      if (!loaded) return { text: "The active plan has no draft yet.", isError: true };
      const { state: plan } = loaded;
      const code = initiative && Object.keys(plan.sis).find((c) => norm(c) === norm(initiative));
      if (initiative && !code) return { text: `The draft has no initiative "${initiative}". Use its code.`, isError: true };
      const area = pillar && Object.keys(plan.areas).find((c) => norm(c) === norm(pillar));
      if (pillar && !area) return { text: `The draft has no pillar "${pillar}". Use its code.`, isError: true };
      const base = await db.planRelease.findUnique({ where: { id: loaded.draft.baseReleaseId }, select: { number: true, publishedAt: true, publishedBy: true } });
      const where = changeWhere(draft.draftId, draft.plan.code, plan, { state, ...(code ? { si: code } : {}), ...(area ? { pillar: area } : {}) }, loaded.draft.closedSeq);
      const rows = (await db.planChange.findMany({ where: before ? { AND: [where, { seq: { lt: before } }] } : where, orderBy: { seq: "desc" }, take: limit + 1, select: ROW_SELECT })) as Row[];
      const page = rows.slice(0, limit);
      const names = namesAt(loaded);
      const si = code ? plan.sis[code] : null;
      const data = {
        plan: draft.plan.code,
        basedOn: base && { version: base.number, publishedAt: base.publishedAt.toISOString(), publishedBy: base.publishedBy },
        unpublishedChanges: countOpen(loaded),
        ...(si && code
          ? {
              initiative: {
                code,
                pillar: si.fields.strategicArea,
                retiredAt: si.retiredAt ?? null,
                charter: Object.fromEntries(FORM_FIELDS.map((f) => [f, si.fields[f] ?? null])),
                rows: { risks: si.tables.risks.length, dependencies: si.tables.dependencies.length, milestones: si.tables.milestones.length },
              },
            }
          : {}),
        changes: page.map((r) => {
          const label = targetLabel(r, loaded, names);
          return {
            number: r.seq,
            at: r.createdAt.toISOString(),
            by: r.createdBy,
            entity: r.entity,
            key: r.targetKey,
            subject: label.subject,
            pillar: label.pillar,
            field: r.field,
            fieldLabel: fieldLabel(r.entity, r.field),
            before: bounded(r.before),
            after: bounded(r.after),
            source: r.source,
            deckSlide: r.deckSlide,
            aiInferred: r.aiInferred,
            note: bounded(r.note),
            state: stateOf(r),
            publishedIn: r.release?.number ?? null,
          };
        }),
        nextBefore: rows.length > limit ? page.at(-1)!.seq : null,
      };
      return { text: `${draft.plan.code} draft: ${data.unpublishedChanges} unpublished change${data.unpublishedChanges === 1 ? "" : "s"}${base ? ` since version ${base.number}` : ""}. Not live until an admin publishes.`, data };
    },
  }),
];
