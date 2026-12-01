import { z } from "zod";

// ---------------------------------------------------------------------------
// The structured charter export the plan importer reads (prisma/import-charters.ts).
//
// The export is produced from the approved charter source (the board deck) and
// handed to the importer at import time; the application never reads it, so it
// is not a second live copy of the plan. This module is its contract: the
// shape, the plain-text rule and the cross-checks, all in version control.
//
// Nothing here decides business content. Codes, names, leads, statuses, merges
// and retirements are what the export says; the importer only checks the export
// is well formed and shows what applying it would change.
// ---------------------------------------------------------------------------

export const CHARTER_EXPORT_FORMAT = "awayday.si-charter-export";
export const CHARTER_EXPORT_VERSION = 1;

/** The charter's status choice. Null means the slide left it unmarked. */
export const CHARTER_STATUSES = ["On track", "At risk", "Off track", "Not started"] as const;

// Values are stored as plain text. Markup, script URLs and control characters
// are refused rather than cleaned, so nothing executable reaches the database.
const MARKUP = /<\s*\/?\s*[a-z!?][^>]*>|javascript\s*:|data\s*:\s*text\/html/i;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** True when a value would pass the export's plain-text rule (no markup, script URLs or control characters). */
export function isPlainText(s: string): boolean {
  return !MARKUP.test(s) && !CONTROL.test(s);
}

const plain = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !MARKUP.test(s), "must be plain text (no HTML, markup or script URLs)")
    .refine((s) => !CONTROL.test(s), "must not contain control characters");
const required = (max: number) => plain(max).refine((s) => s.trim().length > 0, "must not be blank");
const optional = (max: number) => plain(max).nullable();

/** A text value's rule in the export: its length limit, and whether it may be blank or null. */
export type TextRule = { readonly max: number; readonly required: boolean };
const req = (max: number) => ({ max, required: true }) as const;
const opt = (max: number) => ({ max, required: false }) as const;

/**
 * The export's rules for the plan's own values. The schema below is built from
 * them, and the plan draft (plan-draft.ts) checks its changes against them, so
 * whatever the draft accepts can be published through the importer.
 */
export const CHARTER_RULES = {
  code: /^[A-Z0-9][A-Z0-9&-]{0,39}$/,
  planCode: /^[A-Z0-9-]{2,20}$/,
  sourceKey: /^[a-z0-9&:-]{3,120}$/,
  rowsMax: 50,
  orderMax: 99,
  area: { name: req(200), goal: req(2000), kpiName: opt(300), kpiTarget: opt(500), owner: req(300) },
  initiative: {
    name: req(200),
    aopObjective: opt(500),
    eltSponsor: req(200),
    siLead: req(200),
    objective: opt(5000),
    metric: opt(500),
    baseline: opt(500),
    target: opt(500),
    ebitdaValue: opt(5000),
    investmentCost: opt(5000),
    notes: opt(2000),
  },
  risks: { risk: req(2000), mitigation: opt(2000), owner: opt(200) },
  dependencies: { need: req(2000), fromWhom: opt(200), byWhen: opt(100) },
  milestones: { title: req(500), owner: opt(200), due: opt(100) },
  retirement: { reason: req(2000) },
} as const;

function text(rule: { max: number; required: true }): ReturnType<typeof required>;
function text(rule: { max: number; required: false }): ReturnType<typeof optional>;
function text(rule: TextRule) {
  return rule.required ? required(rule.max) : optional(rule.max);
}
const R = CHARTER_RULES;

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a day written YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "must be a real day");

const code = z.string().regex(R.code, "must be upper-case letters, digits, '&' or '-' (max 40)");

const area = z
  .object({
    code,
    kind: z.enum(["VALUE_DRIVER", "ENABLER"]),
    name: text(R.area.name),
    goal: text(R.area.goal),
    kpiName: text(R.area.kpiName).optional(),
    kpiTarget: text(R.area.kpiTarget).optional(),
    owner: text(R.area.owner),
    order: z.number().int().min(0).max(R.orderMax),
  })
  .strict();

const initiative = z
  .object({
    code,
    sourceKey: z.string().regex(R.sourceKey, "must be lower-case letters, digits, '&', ':' or '-'"),
    areaCode: code,
    page: z.number().int().min(0).max(999).nullable(),
    name: text(R.initiative.name),
    aopObjective: text(R.initiative.aopObjective),
    eltSponsor: text(R.initiative.eltSponsor),
    siLead: text(R.initiative.siLead),
    status: z.enum(CHARTER_STATUSES).nullable(),
    objective: text(R.initiative.objective),
    metric: text(R.initiative.metric),
    baseline: text(R.initiative.baseline),
    target: text(R.initiative.target),
    ebitdaValue: text(R.initiative.ebitdaValue),
    investmentCost: text(R.initiative.investmentCost),
    risks: z.array(z.object({ risk: text(R.risks.risk), mitigation: text(R.risks.mitigation), owner: text(R.risks.owner) }).strict()).max(R.rowsMax),
    dependencies: z.array(z.object({ need: text(R.dependencies.need), fromWhom: text(R.dependencies.fromWhom), byWhen: text(R.dependencies.byWhen) }).strict()).max(R.rowsMax),
    milestones: z.array(z.object({ title: text(R.milestones.title), owner: text(R.milestones.owner), due: text(R.milestones.due) }).strict()).max(R.rowsMax),
    notes: text(R.initiative.notes),
  })
  .strict();

const retirement = z
  .object({
    code,
    effectiveDate: isoDay,
    reason: text(R.retirement.reason),
  })
  .strict();

export const charterExportSchema = z
  .object({
    format: z.literal(CHARTER_EXPORT_FORMAT),
    formatVersion: z.literal(CHARTER_EXPORT_VERSION),
    source: z
      .object({
        /** The approved source document, e.g. the deck's file name. */
        name: required(300),
        /** The source's revision label, e.g. "v3". Recorded on the plan and the import run. */
        revision: required(80),
        exportedAt: isoDay.optional(),
        exportedBy: optional(200).optional(),
        /** An earlier importer's hash of this content, so the export can stand in for that run's input. */
        legacyHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        notes: optional(2000).optional(),
      })
      .strict(),
    plan: z
      .object({
        code: z.string().regex(R.planCode, "must be upper-case letters, digits or '-'"),
        title: required(200),
        /** The strategy-house roof, written only when the plan is first created. */
        house: z.object({ mission: optional(500), goal: optional(500), values: z.array(required(100)).max(12) }).strict().optional(),
      })
      .strict(),
    areas: z.array(area).min(1).max(30),
    initiatives: z.array(initiative).max(200),
    retired: z.array(retirement).max(200).default([]),
  })
  .strict()
  .superRefine((data, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const dupes = (values: string[]) => values.filter((v, i) => values.indexOf(v) !== i);

    const areaCodes = data.areas.map((a) => a.code);
    for (const d of new Set(dupes(areaCodes))) issue(["areas"], `area code ${d} appears more than once`);
    const codes = data.initiatives.map((i) => i.code);
    for (const d of new Set(dupes(codes))) issue(["initiatives"], `initiative code ${d} appears more than once`);
    const keys = data.initiatives.map((i) => i.sourceKey);
    for (const d of new Set(dupes(keys))) issue(["initiatives"], `source key ${d} appears more than once`);
    data.initiatives.forEach((i, n) => {
      if (!areaCodes.includes(i.areaCode)) issue(["initiatives", n, "areaCode"], `${i.code} sits under area ${i.areaCode}, which the export does not define`);
    });
    const retired = data.retired.map((r) => r.code);
    for (const d of new Set(dupes(retired))) issue(["retired"], `retired code ${d} appears more than once`);
    data.retired.forEach((r, n) => {
      if (codes.includes(r.code)) issue(["retired", n, "code"], `${r.code} is both an initiative and retired`);
    });
  });

export type CharterExport = z.infer<typeof charterExportSchema>;
export type CharterExportArea = CharterExport["areas"][number];
export type CharterExportInitiative = CharterExport["initiatives"][number];
export type CharterExportRetirement = CharterExport["retired"][number];

export type ParsedCharterExport = { ok: true; data: CharterExport } | { ok: false; errors: string[] };

/** Validate an export's text. Every problem is reported, each with its path. */
export function parseCharterExport(text: string): ParsedCharterExport {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const result = charterExportSchema.safeParse(raw);
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => `${issue.path.length ? issue.path.join(".") : "(export)"}: ${issue.message}`),
  };
}
