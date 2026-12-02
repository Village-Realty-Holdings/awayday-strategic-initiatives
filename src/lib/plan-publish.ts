import { createHash } from "node:crypto";
import { charterExportSchema, type CharterExport } from "./charter-export";
import { areaKpiKey, incomingTables, same, TABLES, type Flag, type ImportPlan, type ImportSnapshot } from "./charter-import-plan";
import { stableJson } from "./plan-draft";

// ---------------------------------------------------------------------------
// Publishing the plan draft through the charter importer (design §7 and §10;
// PR P4), the pure part: the draft state as a charter export, which of the
// importer's flags are drift (a live value changed outside the draft since the
// base version: the admin chooses keep live or take draft) and which are the
// draft's own permission-checked changes (accepted automatically), and the
// preview lines. The importer's rules are reused unchanged; the only addition
// is its per-area measure override, so a measure's own name and target win.
// ---------------------------------------------------------------------------

/** The source name a publish records on its ImportRun and audit rows. */
export const PUBLISH_SOURCE = "Plan draft";

type KpiValues = { name: unknown; target: unknown };
export type DraftExport = { ok: true; data: CharterExport; kpiOverride: Record<string, KpiValues | null> } | { ok: false; errors: string[] };

const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

/**
 * The draft state as the charter export the importer reads. Every value must
 * pass the export's own rules (the draft checked each change against them);
 * a table that wouldn't read back exactly as the draft holds it is refused
 * rather than published differently.
 */
export function draftToExport(state: ImportSnapshot, plan: { code: string; title: string }, number: number, opts: { omit?: readonly string[]; kpiNone?: readonly string[] } = {}): DraftExport {
  const errors: string[] = [];
  const omit = new Set(opts.omit ?? []);
  const areas = Object.entries(state.areas).map(([code, f]) => ({
    code,
    kind: f.kind as "VALUE_DRIVER" | "ENABLER",
    name: str(f.name) as string,
    goal: str(f.goal) as string,
    kpiName: str(f.kpiName),
    kpiTarget: str(f.kpiTarget),
    owner: str(f.owner) as string,
    order: Number(f.order ?? 0),
  }));
  const initiatives: CharterExport["initiatives"] = [];
  const retired: CharterExport["retired"] = [];
  for (const [code, si] of Object.entries(state.sis)) {
    if (omit.has(code)) continue;
    if (si.retiredAt) {
      retired.push({ code, effectiveDate: si.retiredAt, reason: str(si.retiredReason) as string });
      continue;
    }
    if (!si.sourceKey) {
      errors.push(`${code} has no source key, so the importer can't publish it.`);
      continue;
    }
    const f = si.fields;
    const item: CharterExport["initiatives"][number] = {
      code,
      sourceKey: si.sourceKey,
      areaCode: str(f.strategicArea) as string,
      page: null,
      name: str(f.name) as string,
      aopObjective: null,
      eltSponsor: str(f.secondaryLead) as string,
      siLead: str(f.teamLead) as string,
      // SI status isn't in the draft: an unmarked status keeps the live one.
      status: null,
      objective: str(f.valueWhenComplete),
      metric: str(f.quantMetric),
      baseline: str(f.baseline),
      target: str(f.quantTarget),
      ebitdaValue: str(f.ebitdaValue),
      investmentCost: str(f.investmentCost),
      risks: si.tables.risks.map((r) => ({ risk: r.risk, mitigation: r.mitigation, owner: r.owner })),
      // A day the app parsed from a note keeps the note; a bare day is written as the day.
      dependencies: si.tables.dependencies.map((d) => ({ need: d.title, fromWhom: d.owner, byWhen: d.byWhen ?? d.dueAt })),
      milestones: si.tables.milestones.map((m) => ({ title: m.title, owner: m.owner, due: m.dueAt })),
      notes: null,
    };
    const back = incomingTables(item);
    for (const table of ["risks", "dependencies", "milestones"] as const) {
      if (!same(back[table], si.tables[table])) errors.push(`${code} ${table}: a row's date and its note disagree, so it can't be published exactly; edit the row in the draft.`);
    }
    initiatives.push(item);
  }
  const kpiOverride: Record<string, KpiValues | null> = {};
  for (const code of Object.keys(state.areas)) {
    const key = areaKpiKey(plan.code, code);
    const kpi = state.kpis[key];
    kpiOverride[key] = kpi && !opts.kpiNone?.includes(key) ? { name: kpi.name ?? null, target: kpi.target ?? null } : null;
  }
  const raw = { format: "awayday.si-charter-export", formatVersion: 1, source: { name: PUBLISH_SOURCE, revision: `v${number}` }, plan: { code: plan.code, title: plan.title }, areas, initiatives, retired };
  const parsed = charterExportSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [list, index, ...rest] = issue.path;
      const subject = (list === "initiatives" || list === "retired") && typeof index === "number" ? (raw[list][index]?.code ?? `${list} ${index}`) : list === "areas" && typeof index === "number" ? `Pillar ${areas[index]?.code}` : String(list ?? "export");
      errors.push(`${subject}${rest.length ? ` ${rest.join(".")}` : ""}: ${issue.message}`);
    }
  }
  if (errors.length || !parsed.success) return { ok: false, errors };
  return { ok: true, data: parsed.data, kpiOverride };
}

export type LiveDriftReason = "restored-live" | "deleted-live" | "reason-changed-live";
export type LiveDrift = { key: string; subject: string; field: string; reason: LiveDriftReason; live: unknown; draft: unknown; base: unknown };
export type Reconciled = {
  /** Decisions the importer can't see: the admin chooses keep live or take draft. */
  drift: LiveDrift[];
  /** SIs left out of the export (the importer has nothing to do for them, or live is kept). */
  omit: string[];
  /** Active live SIs the export leaves alone. */
  keepUnlisted: string[];
  /** Measures the export must not recreate. */
  kpiNone: string[];
  /** Retirement reasons to write (the importer doesn't compare them). */
  reasons: { code: string; from: string | null; to: string | null }[];
  errors: string[];
  warnings: string[];
};

const RETIRED_EDITABLE = (si: ImportSnapshot["sis"][string]) => [
  ...Object.keys(si.fields).filter((f) => f !== "status"),
  ...TABLES,
];
const valueOf = (si: ImportSnapshot["sis"][string] | undefined, field: string): unknown =>
  si ? ((TABLES as readonly string[]).includes(field) ? si.tables[field as (typeof TABLES)[number]] : si.fields[field as keyof typeof si.fields]) ?? null : undefined;

/**
 * What the charter importer can't decide for a publish, worked out from the
 * base version, the draft and live (design §7). An undecided choice is read as
 * keep live, which is never a write; the publish refuses until every one is made.
 * - An SI retired in the base and the draft but brought back live: keep it
 *   active (left alone) or retire it again.
 * - An SI or measure in the base but deleted live: keep it deleted or recreate
 *   it. A retired one, or one the draft created and then retired before it was
 *   ever published, is left out.
 * - A retirement live and in the draft on the same day: nothing for the
 *   importer; a reason the draft changed is written, one changed live is a choice.
 * - Edits the draft made to an SI it holds retired can't go live (the importer
 *   writes a retired SI's retirement only): refused, naming the SI.
 */
export function reconcileLive(draft: ImportSnapshot, base: ImportSnapshot, live: ImportSnapshot, choices: Readonly<Record<string, "keep" | "take">>): Reconciled {
  const out: Reconciled = { drift: [], omit: [], keepUnlisted: [], kpiNone: [], reasons: [], errors: [], warnings: [] };
  const take = (key: string) => choices[key] === "take";
  for (const [code, d] of Object.entries(draft.sis)) {
    const b = base.sis[code];
    const l = live.sis[code];
    const name = String(d.fields.name ?? code);
    if (!l) {
      if (d.retiredAt) {
        out.omit.push(code);
        out.warnings.push(b ? `${code} was deleted live; it stays deleted.` : `${code} was added in the draft and retired before it was published; it is left out.`);
      } else if (b) {
        const key = `${code}:deleted`;
        out.drift.push({ key, subject: `${code} ${name}`, field: "deleted", reason: "deleted-live", live: "(deleted)", draft: "active", base: "active" });
        if (!take(key)) out.omit.push(code);
      }
      continue;
    }
    if (!d.retiredAt) continue;
    const edited = RETIRED_EDITABLE(d).filter((f) => !same(valueOf(d, f), valueOf(b, f) ?? null) && !same(valueOf(d, f), valueOf(l, f)));
    if (edited.length) out.errors.push(`${code} is retired in the draft, so its ${edited.join(", ")} change${edited.length === 1 ? "" : "s"} can't go live; undo ${edited.length === 1 ? "it" : "them"}, or bring ${code} back first.`);
    if (!l.retiredAt) {
      if (b?.retiredAt && b.retiredAt === d.retiredAt) {
        const key = `${code}:restored-live`;
        out.drift.push({ key, subject: `${code} ${name}`, field: "retiredAt", reason: "restored-live", live: "active", draft: `retired ${d.retiredAt}`, base: `retired ${b.retiredAt}` });
        if (!take(key)) {
          out.omit.push(code);
          out.keepUnlisted.push(code);
        }
      }
      continue;
    }
    if (l.retiredAt !== d.retiredAt) continue; // a changed date: the importer flags and writes it, with its reason
    out.omit.push(code);
    if (same(d.retiredReason ?? null, l.retiredReason ?? null)) continue;
    const reason = { code, from: l.retiredReason ?? null, to: d.retiredReason ?? null };
    if (b?.retiredAt === d.retiredAt && same(d.retiredReason ?? null, b.retiredReason ?? null)) {
      const key = `${code}:retiredReason`;
      out.drift.push({ key, subject: `${code} ${name}`, field: "retiredReason", reason: "reason-changed-live", live: reason.from, draft: reason.to, base: b.retiredReason ?? null });
      if (take(key)) out.reasons.push(reason);
    } else out.reasons.push(reason);
  }
  for (const key of Object.keys(draft.kpis)) {
    if (!base.kpis[key] || live.kpis[key]) continue;
    const k = `${key}:deleted`;
    out.drift.push({ key: k, subject: `Measure ${key}`, field: "deleted", reason: "deleted-live", live: "(deleted)", draft: draft.kpis[key].name ?? key, base: base.kpis[key].name ?? key });
    if (!take(k)) out.kpiNone.push(key);
  }
  return out;
}

/** The export's hash, as the importer records a source's. */
export const exportHash = (data: CharterExport) => createHash("sha256").update(stableJson(data)).digest("hex");

export type FlagClass = { auto: string[]; drift: Flag[] };

/**
 * Splits the importer's flags. A flag is drift when the live value is not the
 * base version's (it changed outside the draft), or when there's no record of
 * the base value; the admin decides those. Every other flag is a change the
 * draft made on purpose (a lead change, a retirement, bringing an SI back),
 * already permission-checked when it was made, so it is accepted.
 */
export function classifyFlags(plan: ImportPlan, base: ImportSnapshot): FlagClass {
  const auto: string[] = [];
  const drift: Flag[] = [];
  for (const f of plan.flags) {
    let isDrift: boolean;
    if (f.field === "retiredAt") isDrift = (base.sis[f.subject]?.retiredAt ?? null) !== (f.current ?? null);
    else if ("prior" in f) isDrift = !same(f.prior, f.current);
    else isDrift = true;
    if (isDrift) drift.push(f);
    else auto.push(f.key);
  }
  return { auto, drift };
}

export type PreviewLine = { subject: string; field: string; from: unknown; to: unknown };

/** What a publish writes, one line per field, table or retirement. */
export function previewLines(plan: ImportPlan): PreviewLine[] {
  const lines: PreviewLine[] = [];
  for (const a of plan.areas) {
    if (a.kind === "create") lines.push({ subject: `Pillar ${a.code}`, field: "create", from: null, to: a.write.name });
    for (const c of a.changes) lines.push({ subject: `Pillar ${a.code}`, field: c.field, from: c.from, to: c.to });
  }
  for (const k of plan.kpis) {
    if (k.kind === "create") lines.push({ subject: `Measure ${k.metricKey}`, field: "create", from: null, to: k.write.name });
    for (const c of k.changes) lines.push({ subject: `Measure ${k.metricKey}`, field: c.field, from: c.from, to: c.to });
  }
  for (const si of plan.initiatives) {
    const subject = `${si.code} ${si.name}`;
    if (si.kind === "create") {
      lines.push({ subject, field: "create", from: null, to: si.name });
      continue;
    }
    for (const c of si.changes) lines.push({ subject, field: c.field, from: c.from, to: c.to });
    for (const t of si.tables) if (t.write) lines.push({ subject, field: t.table, from: `${t.from} rows`, to: `${t.to} rows` });
    if (si.write.restore) lines.push({ subject, field: "retiredAt", from: "retired", to: "active" });
  }
  for (const r of plan.retirements) if (r.write) lines.push({ subject: `${r.code} ${r.name}`, field: "retiredAt", from: r.from ? r.from.toISOString().slice(0, 10) : null, to: `${r.to.toISOString().slice(0, 10)} · ${r.reason}` });
  return lines;
}

/** The importer's warnings a publish shows: not the expected "status not marked" one per SI (the draft never holds status). */
export const publishWarnings = (plan: ImportPlan) => plan.warnings.filter((w) => !w.endsWith("status not marked on the charter; the stored status is kept."));

/** Live's managed values without SI status (the monthly update owns it), so a status update doesn't invalidate a publish preview. */
export function draftFieldsOf(snapshot: ImportSnapshot): ImportSnapshot {
  const sis: ImportSnapshot["sis"] = {};
  for (const [code, si] of Object.entries(snapshot.sis)) {
    const fields = { ...si.fields };
    delete fields.status;
    sis[code] = { ...si, fields };
  }
  return { ...snapshot, sis };
}

/** What a preview was computed from: the base version, the open changes and live's draft fields. Confirm refuses if any moved. */
export function previewHash(input: { baseReleaseId: string; open: readonly { id: string; seq: number }[]; live: ImportSnapshot }): string {
  return createHash("sha256").update(stableJson({ base: input.baseReleaseId, open: input.open.map((c) => [c.id, c.seq]), live: draftFieldsOf(input.live) })).digest("hex");
}
