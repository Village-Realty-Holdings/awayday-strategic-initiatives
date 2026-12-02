import type { CharterExport, CharterExportArea, CharterExportInitiative } from "./charter-export";
import { readDue, splitByWhen } from "./charter-rows";

// ---------------------------------------------------------------------------
// What applying a charter export would change, worked out before anything is
// written (prisma/import-charters.ts loads the state, this decides, the script
// writes). Pure, so every rule is tested without a database.
//
// Rules (Q4–Q6, approved 2026-11-30):
// - The export is authoritative for the plan it names. Codes are kept, so an
//   SI's history follows its code; nothing is ever deleted.
// - An SI the export retires gets an effective date; one that is missing from
//   the export without a retirement stops the import.
// - A blank charter status leaves the stored status alone; so does a blank
//   objective.
// - Only what the deck changed since the prior import is written. A field the
//   deck did not change is left as stored, so an edit made in the app stands.
// - A deck change is flagged for an explicit decision (accept or keep) when it
//   changes a lead, when the stored value was also edited in the app since the
//   prior import, or when there is no record of what the prior import read.
//   Every flag needs a decision before --apply writes anything.
// ---------------------------------------------------------------------------

export const STATUS_VALUE = { "On track": "ON_TRACK", "At risk": "AT_RISK", "Off track": "OFF_TRACK", "Not started": null } as const;

export type RiskRow = { risk: string; mitigation: string | null; owner: string | null };
export type DependencyRow = { title: string; owner: string | null; dueAt: string | null; byWhen: string | null };
export type MilestoneRow = { title: string; owner: string | null; dueAt: string | null };
export type CharterTables = { risks: RiskRow[]; dependencies: DependencyRow[]; milestones: MilestoneRow[] };
export const TABLES = ["risks", "dependencies", "milestones"] as const;
export type Table = (typeof TABLES)[number];

/** Initiative columns the import manages. `strategicArea` is the area's code. */
export const SI_FIELDS = ["name", "strategicArea", "teamLead", "secondaryLead", "valueWhenComplete", "quantMetric", "quantTarget", "baseline", "ebitdaValue", "investmentCost", "status"] as const;
export type SiField = (typeof SI_FIELDS)[number];
const LEAD_FIELDS: readonly string[] = ["teamLead", "secondaryLead"];

export const AREA_FIELDS = ["kind", "name", "goal", "kpiName", "kpiTarget", "owner", "order"] as const;
export type AreaField = (typeof AREA_FIELDS)[number];
export const KPI_FIELDS = ["name", "target"] as const;
export type KpiField = (typeof KPI_FIELDS)[number];

type Values<F extends string> = Partial<Record<F, unknown>>;

// --- What the export says ---------------------------------------------------

const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v);

/** The SI columns an export item writes. `undefined` leaves the stored value alone. */
export function incomingSiFields(item: CharterExportInitiative): Values<SiField> {
  return {
    name: item.name,
    strategicArea: item.areaCode,
    teamLead: item.siLead,
    secondaryLead: item.eltSponsor,
    // A placeholder slide has no objective: keep what's stored.
    valueWhenComplete: item.objective ?? undefined,
    quantMetric: item.metric,
    quantTarget: item.target,
    baseline: item.baseline,
    ebitdaValue: item.ebitdaValue,
    investmentCost: item.investmentCost,
    // An unmarked status keeps the stored one; "Not started" clears it.
    status: item.status ? STATUS_VALUE[item.status] : undefined,
  };
}

/** The charter tables an export item writes, normalised the way they are stored. */
export function incomingTables(item: CharterExportInitiative): CharterTables {
  return {
    risks: item.risks.map((r) => ({ risk: r.risk, mitigation: blank(r.mitigation), owner: blank(r.owner) })),
    dependencies: item.dependencies.map((d) => {
      const { dueAt, byWhen } = splitByWhen(d.byWhen);
      return { title: d.need, owner: blank(d.fromWhom), dueAt: dueAt ? dueAt.toISOString().slice(0, 10) : null, byWhen };
    }),
    milestones: item.milestones.map((m) => {
      const due = readDue(m.due)?.date ?? null;
      return { title: m.title, owner: blank(m.owner), dueAt: due ? due.toISOString().slice(0, 10) : null };
    }),
  };
}

export function incomingAreaFields(area: CharterExportArea): Values<AreaField> {
  return { kind: area.kind, name: area.name, goal: area.goal, kpiName: area.kpiName ?? null, kpiTarget: area.kpiTarget ?? null, owner: area.owner, order: area.order };
}

/** The plan's per-area KPI definition key, as the importer has always written it. */
export const areaKpiKey = (planCode: string, areaCode: string) => `${planCode}:${areaCode}`;

// --- What the prior import wrote --------------------------------------------

/**
 * One SI in a snapshot. Version 2 (a published version of a plan draft,
 * plan-draft.ts) adds the SI's source key and retirement; version 1 has none.
 */
export type SnapshotSi = {
  fields: Values<SiField>;
  tables: CharterTables;
  sourceKey?: string | null;
  /** Effective day of the retirement, YYYY-MM-DD, or null when active. */
  retiredAt?: string | null;
  retiredReason?: string | null;
};

/**
 * Version 1: the deck values an import read, kept on its ImportRun so the next
 * import can tell deck changes (export differs from this) from app edits
 * (stored value differs from this). Recorded whether each change was accepted
 * or kept.
 *
 * Version 2: the published state of a plan's managed fields, kept on each
 * published version of the plan draft. The importer reads it as `prior` the
 * same way: every v1 field is there, and it ignores the additions.
 */
export type ImportSnapshot = {
  version: 1 | 2;
  sis: Record<string, SnapshotSi>;
  areas: Record<string, Values<AreaField>>;
  kpis: Record<string, Values<KpiField>>;
};

/** The snapshot of an export: the baseline for a prior import that recorded none. */
export function snapshotFromExport(data: CharterExport): ImportSnapshot {
  const snapshot: ImportSnapshot = { version: 1, sis: {}, areas: {}, kpis: {} };
  for (const item of data.initiatives) snapshot.sis[item.code] = { fields: incomingSiFields(item), tables: incomingTables(item) };
  for (const area of data.areas) {
    snapshot.areas[area.code] = incomingAreaFields(area);
    if (area.kpiName?.trim()) snapshot.kpis[areaKpiKey(data.plan.code, area.code)] = { name: area.kpiName, target: area.kpiTarget ?? null };
  }
  return snapshot;
}

/** A stored snapshot (version 1 or 2) read back from ImportRun.summary or a published version, or null when it isn't one. */
export function readSnapshot(value: unknown): ImportSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Partial<ImportSnapshot>;
  return (s.version === 1 || s.version === 2) && s.sis && s.areas && s.kpis ? (s as ImportSnapshot) : null;
}

// --- The current state ------------------------------------------------------

export type CurrentSi = {
  code: string;
  name: string;
  planCode: string | null;
  sourceKey: string | null;
  sourceManaged: boolean;
  retiredAt: Date | null;
  fields: Record<SiField, unknown>;
  tables: CharterTables;
};
export type CurrentArea = { code: string; fields: Record<AreaField, unknown> };
export type CurrentKpi = { metricKey: string; fields: Record<KpiField, unknown> };

export type Decisions = { accept: readonly string[]; keep: readonly string[] };

export type PlanInput = {
  data: CharterExport;
  /** Every SI whose code the export names, and every source-managed SI of the export's plan. */
  sis: CurrentSi[];
  /** The export plan's stored areas and per-area KPI definitions. */
  areas: CurrentArea[];
  kpis: CurrentKpi[];
  /** What the prior import wrote, from its snapshot or a baseline export; null when unknown. */
  prior: { source: "snapshot" | "baseline"; snapshot: ImportSnapshot } | null;
  decisions: Decisions;
  /**
   * Codes the reviewer chose to keep exactly as stored although the export
   * neither lists nor retires them (a deck review's "keep"). They are left
   * untouched instead of stopping the import.
   */
  keepUnlisted?: readonly string[];
  /**
   * Per-area measure values from a plan-draft publish (design §10, decided
   * 2026-12-02): keyed by the measure key, they win over the area's
   * kpiName/kpiTarget for the measure; null means the area has no measure, so
   * none is created or changed. An area without a key keeps today's
   * derivation (the CLI and deck imports pass none).
   */
  kpiOverride?: Readonly<Record<string, Values<KpiField> | null>>;
};

// --- The plan ---------------------------------------------------------------

export type FlagReason = "lead-conflict" | "edited-since-import" | "no-baseline" | "restores-retired" | "retirement-changed";
export type Flag = {
  key: string;
  subject: string;
  field: string;
  reason: FlagReason;
  current: unknown;
  incoming: unknown;
  prior?: unknown;
  decision: "accept" | "keep" | null;
};
export type FieldChange = { field: string; from: unknown; to: unknown };
export type TableChange = { table: Table; from: number; to: number; write: boolean; held: boolean };

export type SiPlan = {
  code: string;
  name: string;
  kind: "create" | "update" | "unchanged";
  /** Changes that will be written (plain ones and accepted flags). */
  changes: FieldChange[];
  /** Flagged changes kept as stored, or still waiting for a decision. */
  held: FieldChange[];
  tables: TableChange[];
  write: { fields: Values<SiField>; tables: Table[]; restore: boolean };
};
export type AreaPlan = { code: string; kind: "create" | "update" | "unchanged"; changes: FieldChange[]; held: FieldChange[]; write: Values<AreaField> };
export type KpiPlan = { metricKey: string; areaCode: string; kind: "create" | "update" | "unchanged"; changes: FieldChange[]; held: FieldChange[]; write: Values<KpiField> };
export type RetirementPlan = { code: string; name: string; kind: "retire" | "unchanged" | "change"; from: Date | null; to: Date; reason: string; write: boolean };

export type ImportPlan = {
  planCode: string;
  areas: AreaPlan[];
  kpis: KpiPlan[];
  initiatives: SiPlan[];
  retirements: RetirementPlan[];
  flags: Flag[];
  undecided: Flag[];
  errors: string[];
  warnings: string[];
  snapshot: ImportSnapshot;
};

const norm = (v: unknown): unknown => (typeof v === "string" ? (v.trim() === "" ? null : v) : v instanceof Date ? v.toISOString() : v ?? null);
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(normDeep(a)) === JSON.stringify(normDeep(b));
}
// Keys are compared in sorted order: a row read back from stored JSON (a
// snapshot) has its keys in another order than one built in code.
function normDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normDeep);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, normDeep((v as Record<string, unknown>)[k])]));
  return norm(v);
}
const isBlank = (v: unknown) => norm(v) === null;
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Decide each field: leave it, write it, or flag it. A flag is decided by
 * --accept (write the export's value) or --keep (leave the stored one).
 * `seen` is what the next import compares against: the deck's value.
 */
function decideFields<F extends string>(opts: {
  subject: string;
  keyPrefix: string;
  fields: readonly F[];
  current: Record<F, unknown>;
  incoming: Values<F>;
  prior: Values<F> | null;
  leadFields: readonly string[];
  decisions: Decisions;
  flags: Flag[];
}) {
  const changes: FieldChange[] = [];
  const held: FieldChange[] = [];
  const write: Values<F> = {};
  const seen: Values<F> = {};
  for (const field of opts.fields) {
    const to = opts.incoming[field];
    const from = opts.current[field];
    const priorValue = opts.prior && opts.prior[field] !== undefined ? opts.prior[field] : undefined;
    // A blank the import leaves alone carries the last deck value forward.
    seen[field] = to !== undefined ? to : priorValue;
    if (to === undefined || same(from, to)) continue;
    // The deck says what it said last time: whatever is stored now was set in the app, and stands.
    if (priorValue !== undefined && same(priorValue, to)) continue;

    let reason: FlagReason | null = null;
    if (opts.leadFields.includes(field) && !isBlank(from)) reason = "lead-conflict";
    else if (priorValue === undefined) reason = "no-baseline";
    else if (!same(priorValue, from)) reason = "edited-since-import";

    const change = { field, from: from ?? null, to };
    if (!reason) {
      changes.push(change);
      write[field] = to;
      continue;
    }
    const key = `${opts.keyPrefix}:${field}`;
    const decision = opts.decisions.accept.includes(key) ? "accept" : opts.decisions.keep.includes(key) ? "keep" : null;
    opts.flags.push({ key, subject: opts.subject, field, reason, current: from ?? null, incoming: to, ...(priorValue !== undefined ? { prior: priorValue } : {}), decision });
    if (decision === "accept") {
      changes.push(change);
      write[field] = to;
    } else {
      held.push(change);
    }
  }
  return { changes, held, write, seen };
}

export function planCharterImport(input: PlanInput): ImportPlan {
  const { data, decisions } = input;
  const planCode = data.plan.code;
  const flags: Flag[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const prior = input.prior?.snapshot ?? null;
  const snapshot: ImportSnapshot = { version: 1, sis: {}, areas: {}, kpis: {} };

  // Decisions must name real flags, once.
  for (const key of decisions.accept) if (decisions.keep.includes(key)) errors.push(`${key} is both accepted and kept; choose one.`);

  // --- Areas and their KPI definitions
  const storedAreas = new Map(input.areas.map((a) => [a.code, a]));
  const areas: AreaPlan[] = data.areas.map((area) => {
    const incoming = incomingAreaFields(area);
    const current = storedAreas.get(area.code);
    if (!current) {
      snapshot.areas[area.code] = incoming;
      return { code: area.code, kind: "create", changes: [], held: [], write: incoming };
    }
    const r = decideFields({
      subject: `Area ${area.code}`,
      keyPrefix: `area:${area.code}`,
      fields: AREA_FIELDS,
      current: current.fields,
      incoming,
      prior: prior?.areas[area.code] ?? null,
      leadFields: ["owner"],
      decisions,
      flags,
    });
    snapshot.areas[area.code] = r.seen;
    return { code: area.code, kind: r.changes.length ? "update" : "unchanged", changes: r.changes, held: r.held, write: r.write };
  });
  for (const stored of input.areas) {
    if (!data.areas.some((a) => a.code === stored.code)) warnings.push(`Area ${stored.code} is stored but not in the export; it is left as it is.`);
  }

  const storedKpis = new Map(input.kpis.map((k) => [k.metricKey, k]));
  const overrideOf = (metricKey: string) => (input.kpiOverride && Object.hasOwn(input.kpiOverride, metricKey) ? input.kpiOverride[metricKey] : undefined);
  const kpis: KpiPlan[] = data.areas
    .filter((area) => {
      const override = overrideOf(areaKpiKey(planCode, area.code));
      return override === undefined ? !!area.kpiName?.trim() : override !== null;
    })
    .map((area) => {
      const metricKey = areaKpiKey(planCode, area.code);
      const incoming: Values<KpiField> = overrideOf(metricKey) ?? { name: area.kpiName, target: area.kpiTarget ?? null };
      const current = storedKpis.get(metricKey);
      if (!current) {
        snapshot.kpis[metricKey] = incoming;
        return { metricKey, areaCode: area.code, kind: "create" as const, changes: [], held: [], write: incoming };
      }
      // A reviewed goal line written after the prior import is an app edit like any other.
      const r = decideFields({
        subject: `KPI ${metricKey}`,
        keyPrefix: `kpi:${metricKey}`,
        fields: KPI_FIELDS,
        current: current.fields,
        incoming,
        prior: prior?.kpis[metricKey] ?? null,
        leadFields: [],
        decisions,
        flags,
      });
      snapshot.kpis[metricKey] = r.seen;
      return { metricKey, areaCode: area.code, kind: r.changes.length ? ("update" as const) : ("unchanged" as const), changes: r.changes, held: r.held, write: r.write };
    });

  // --- Initiatives
  const byCode = new Map(input.sis.map((si) => [si.code, si]));
  const initiatives: SiPlan[] = data.initiatives.map((item) => {
    const incoming = incomingSiFields(item);
    const tables = incomingTables(item);
    const current = byCode.get(item.code);
    if (!current) {
      const owner = input.sis.find((si) => si.planCode === planCode && si.sourceKey === item.sourceKey);
      if (owner) errors.push(`${item.code}: source key ${item.sourceKey} already belongs to ${owner.code}. Keep the stored code, or retire ${owner.code}.`);
      const fields = Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== undefined)) as Values<SiField>;
      snapshot.sis[item.code] = { fields: { ...fields, status: incoming.status ?? null }, tables };
      return {
        code: item.code,
        name: item.name,
        kind: "create",
        changes: [],
        held: [],
        tables: TABLES.map((table) => ({ table, from: 0, to: tables[table].length, write: tables[table].length > 0, held: false })),
        write: { fields, tables: [...TABLES], restore: false },
      };
    }
    if (current.planCode !== planCode) errors.push(`${item.code} belongs to plan ${current.planCode ?? "(none)"}, not ${planCode}; codes are not moved between plans.`);
    if (current.sourceKey && current.sourceKey !== item.sourceKey) {
      warnings.push(`${item.code}: source key changes from ${current.sourceKey} to ${item.sourceKey}; the code, and so its history, stays.`);
    }

    const priorSi = prior?.sis[item.code] ?? null;
    const r = decideFields({
      subject: item.code,
      keyPrefix: item.code,
      fields: SI_FIELDS,
      current: current.fields,
      incoming,
      prior: priorSi?.fields ?? null,
      leadFields: LEAD_FIELDS,
      decisions,
      flags,
    });

    const tableChanges: TableChange[] = [];
    const writeTables: Table[] = [];
    for (const table of TABLES) {
      const from = current.tables[table];
      const to = tables[table];
      const priorRows = priorSi?.tables[table];
      // Unchanged, or the deck's rows are what they were last time: leave the stored rows.
      if (same(from, to) || (priorRows !== undefined && same(priorRows, to))) {
        tableChanges.push({ table, from: from.length, to: to.length, write: false, held: false });
        continue;
      }
      const reason: FlagReason | null = priorRows === undefined ? "no-baseline" : same(priorRows, from) ? null : "edited-since-import";
      let write = !reason;
      if (reason) {
        const key = `${item.code}:${table}`;
        const decision = decisions.accept.includes(key) ? "accept" : decisions.keep.includes(key) ? "keep" : null;
        flags.push({ key, subject: item.code, field: table, reason, current: from, incoming: to, ...(priorRows ? { prior: priorRows } : {}), decision });
        write = decision === "accept";
      }
      if (write) writeTables.push(table);
      tableChanges.push({ table, from: from.length, to: to.length, write, held: !write });
    }

    // An SI the export lists again after it was retired comes back only on an explicit decision.
    let restore = false;
    if (current.retiredAt) {
      const key = `${item.code}:retiredAt`;
      const decision = decisions.accept.includes(key) ? "accept" : decisions.keep.includes(key) ? "keep" : null;
      flags.push({ key, subject: item.code, field: "retiredAt", reason: "restores-retired", current: current.retiredAt.toISOString().slice(0, 10), incoming: null, decision });
      restore = decision === "accept";
    }

    snapshot.sis[item.code] = { fields: r.seen, tables };
    const moved = r.changes.length > 0 || writeTables.length > 0 || restore;
    const housekeeping = current.sourceKey !== item.sourceKey || !current.sourceManaged;
    return {
      code: item.code,
      name: item.name,
      kind: moved || housekeeping ? "update" : "unchanged",
      changes: r.changes,
      held: r.held,
      tables: tableChanges,
      write: { fields: r.write, tables: writeTables, restore },
    };
  });

  // --- Retirements
  const retirements: RetirementPlan[] = [];
  for (const r of data.retired) {
    const current = byCode.get(r.code);
    const to = day(r.effectiveDate);
    if (!current) {
      errors.push(`Retired ${r.code} is not a stored initiative.`);
      continue;
    }
    if (current.planCode !== planCode) errors.push(`Retired ${r.code} belongs to plan ${current.planCode ?? "(none)"}, not ${planCode}.`);
    if (!current.retiredAt) {
      retirements.push({ code: r.code, name: current.name, kind: "retire", from: null, to, reason: r.reason, write: true });
    } else if (current.retiredAt.getTime() === to.getTime()) {
      retirements.push({ code: r.code, name: current.name, kind: "unchanged", from: current.retiredAt, to, reason: r.reason, write: false });
    } else {
      const key = `${r.code}:retiredAt`;
      const decision = decisions.accept.includes(key) ? "accept" : decisions.keep.includes(key) ? "keep" : null;
      flags.push({ key, subject: r.code, field: "retiredAt", reason: "retirement-changed", current: current.retiredAt.toISOString().slice(0, 10), incoming: r.effectiveDate, decision });
      retirements.push({ code: r.code, name: current.name, kind: "change", from: current.retiredAt, to, reason: r.reason, write: decision === "accept" });
    }
  }

  // --- Source-managed SIs the export neither lists nor retires
  const named = new Set([...data.initiatives.map((i) => i.code), ...data.retired.map((r) => r.code)]);
  for (const si of input.sis) {
    if (si.planCode === planCode && si.sourceManaged && !si.retiredAt && !named.has(si.code)) {
      if (input.keepUnlisted?.includes(si.code)) {
        warnings.push(`${si.code} ${si.name} is not in the export; kept as stored, as the reviewer chose.`);
        continue;
      }
      errors.push(`${si.code} ${si.name} is in plan ${planCode} but not in the export. List it, or retire it with an effective date; SIs are never deleted.`);
    }
  }

  // Decisions that match no flag are mistakes worth stopping for.
  const flagKeys = new Set(flags.map((f) => f.key));
  for (const key of [...decisions.accept, ...decisions.keep]) if (!flagKeys.has(key)) errors.push(`--accept/--keep ${key} matches no flagged change.`);

  if (!input.prior) warnings.push("No record of what the prior import wrote (no snapshot, no baseline): every change to an existing row is flagged.");
  for (const item of data.initiatives) {
    const label = `${item.code} ${item.name}${item.page != null ? ` (p${item.page})` : ""}`;
    if (item.notes) warnings.push(`${label}: ${item.notes}`);
    if (item.aopObjective) warnings.push(`${label}: sits under AOP objective "${item.aopObjective}" (not stored).`);
    if (!item.status) warnings.push(`${label}: status not marked on the charter; the stored status is kept.`);
  }

  return {
    planCode,
    areas,
    kpis,
    initiatives,
    retirements,
    flags,
    undecided: flags.filter((f) => f.decision === null),
    errors,
    warnings,
    snapshot,
  };
}

/** True when --apply may write: no errors and a decision for every flag. */
export function readyToApply(plan: ImportPlan): boolean {
  return plan.errors.length === 0 && plan.undecided.length === 0;
}

// --- The printed preview ----------------------------------------------------

function show(value: unknown): string {
  if (value === null || value === undefined || value === "") return "(blank)";
  if (Array.isArray(value)) return `${value.length} row${value.length === 1 ? "" : "s"}`;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 90 ? `${flat.slice(0, 87)}…` : flat;
}

/** A long text change prints where the two texts start to differ. */
function showChange(from: unknown, to: unknown): string {
  if (typeof from === "string" && typeof to === "string" && from.replace(/\s+/g, " ").trim() === to.replace(/\s+/g, " ").trim()) {
    return "whitespace only (line breaks or spacing)";
  }
  if (typeof from === "string" && typeof to === "string" && Math.max(from.length, to.length) > 90) {
    let at = 0;
    while (at < from.length && at < to.length && from[at] === to[at]) at++;
    const start = Math.max(0, at - 20);
    const piece = (text: string) => `${start > 0 ? "…" : ""}${text.slice(start, at + 50).replace(/\s+/g, " ")}${text.length > at + 50 ? "…" : ""}`;
    return `text differs from character ${at + 1}: "${piece(from)}" → "${piece(to)}"`;
  }
  return `${show(from)} → ${show(to)}`;
}

const REASON: Record<FlagReason, string> = {
  "lead-conflict": "lead changes",
  "edited-since-import": "edited in the app since the prior import",
  "no-baseline": "no record of the prior import's value",
  "restores-retired": "export lists a retired SI again",
  "retirement-changed": "retirement date changes",
};

const fmtDay = (d: Date) => d.toISOString().slice(0, 10);

export type ReportSource = { name: string; revision: string; hash: string; baseline: string | null };

/** The plain-text preview the importer prints, dry run or not. */
export function formatImportPlan(plan: ImportPlan, opts: { apply: boolean; source: ReportSource }): string {
  const lines: string[] = [];
  const count = (kind: SiPlan["kind"]) => plan.initiatives.filter((i) => i.kind === kind).length;
  lines.push(`${opts.apply ? "APPLY" : "DRY RUN"} · plan ${plan.planCode} · ${opts.source.name} (revision ${opts.source.revision}, sha256 ${opts.source.hash.slice(0, 12)})`);
  lines.push(`Prior import baseline: ${opts.source.baseline ?? "none"}`);
  lines.push(
    `${count("create")} to create · ${count("update")} to change · ${count("unchanged")} unchanged · ${plan.retirements.filter((r) => r.kind !== "unchanged").length} to retire · ${plan.flags.length} flagged (${plan.undecided.length} undecided) · nothing deleted`,
  );

  if (plan.errors.length) {
    lines.push("\nERRORS (nothing can be applied until these are fixed):");
    for (const e of plan.errors) lines.push(`  ✗ ${e}`);
  }

  for (const area of plan.areas.filter((a) => a.kind !== "unchanged" || a.held.length)) {
    lines.push(`\n${area.kind === "create" ? "+" : "~"} Area ${area.code}${area.kind === "create" ? " (new)" : ""}`);
    for (const c of area.changes) lines.push(`    ${c.field}: ${showChange(c.from, c.to)}`);
    for (const c of area.held) lines.push(`    ${c.field}: HELD ${showChange(c.from, c.to)}`);
  }
  for (const kpi of plan.kpis.filter((k) => k.kind !== "unchanged" || k.held.length)) {
    lines.push(`\n${kpi.kind === "create" ? "+" : "~"} KPI ${kpi.metricKey}${kpi.kind === "create" ? " (new)" : ""}`);
    for (const c of kpi.changes) lines.push(`    ${c.field}: ${showChange(c.from, c.to)}`);
    for (const c of kpi.held) lines.push(`    ${c.field}: HELD ${showChange(c.from, c.to)}`);
  }

  for (const si of plan.initiatives.filter((i) => i.kind !== "unchanged" || i.held.length || i.tables.some((t) => t.held))) {
    lines.push(`\n${si.kind === "create" ? "+" : "~"} ${si.code} ${si.name}${si.kind === "create" ? " (new)" : ""}`);
    for (const c of si.changes) lines.push(`    ${c.field}: ${showChange(c.from, c.to)}`);
    for (const c of si.held) lines.push(`    ${c.field}: HELD ${showChange(c.from, c.to)}`);
    const moved = si.tables.filter((t) => t.write || t.held);
    if (moved.length) lines.push(`    charter rows: ${moved.map((t) => `${t.table} ${t.from} → ${t.to}${t.held ? " (HELD)" : ""}`).join(", ")}`);
    if (si.write.restore) lines.push("    retirement cleared: back in the active plan");
  }

  for (const r of plan.retirements.filter((x) => x.kind !== "unchanged")) {
    lines.push(`\n- ${r.code} ${r.name}: retired from ${fmtDay(r.to)}${r.from ? ` (was ${fmtDay(r.from)})` : ""}${r.write ? "" : " (HELD)"} · ${r.reason}`);
    lines.push("    code, charter and history are kept; reviews of earlier months still show it");
  }

  if (plan.flags.length) {
    lines.push("\nFLAGGED FOR REVIEW (each needs --accept KEY to take the export's value, or --keep KEY to keep the stored one):");
    for (const f of plan.flags) {
      const state = f.decision ? f.decision.toUpperCase() : "UNDECIDED";
      lines.push(`  [${state}] ${f.key} · ${REASON[f.reason]}`);
      lines.push(`      stored: ${show(f.current)}${f.prior !== undefined ? ` · prior import: ${show(f.prior)}` : ""}`);
      lines.push(`      export: ${show(f.incoming)}`);
    }
  }

  if (plan.warnings.length) {
    lines.push("\nNotes:");
    for (const w of plan.warnings) lines.push(`  · ${w}`);
  }

  if (opts.apply) lines.push("\nWritten.");
  else if (!readyToApply(plan)) lines.push(`\nNothing was written. --apply needs ${plan.errors.length ? "the errors fixed and " : ""}a decision for each of the ${plan.undecided.length} undecided flags.`);
  else lines.push("\nNothing was written. Re-run with --apply to write these changes.");
  return lines.join("\n");
}

// --- Arguments --------------------------------------------------------------

export type ImportArgs = { source: string; baseline: string | null; apply: boolean; accept: string[]; keep: string[]; decisions: string | null; by: string | null };

export function parseImportArgs(argv: readonly string[]): ImportArgs {
  const out: ImportArgs = { source: "", baseline: null, apply: false, accept: [], keep: [], decisions: null, by: null };
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (!v || v.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--apply":
        out.apply = true;
        break;
      case "--source":
        out.source = value(i++, arg);
        break;
      case "--baseline":
        out.baseline = value(i++, arg);
        break;
      case "--accept":
        out.accept.push(value(i++, arg));
        break;
      case "--keep":
        out.keep.push(value(i++, arg));
        break;
      case "--decisions":
        out.decisions = value(i++, arg);
        break;
      case "--by":
        out.by = value(i++, arg);
        break;
      default:
        throw new Error(`Unknown option ${arg}. Use --source FILE [--baseline FILE] [--accept KEY]… [--keep KEY]… [--decisions FILE] [--by NAME] [--apply].`);
    }
  }
  if (!out.source) throw new Error("--source FILE is required: the validated charter export to import.");
  return out;
}

/** A decisions file: { "accept": [keys], "keep": [keys] }. */
export function parseDecisionsFile(text: string): Decisions {
  const raw = JSON.parse(text) as unknown;
  const list = (v: unknown, name: string) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Error(`decisions.${name} must be a list of keys.`);
    return v as string[];
  };
  if (!raw || typeof raw !== "object") throw new Error("A decisions file is an object with accept and keep lists.");
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => k !== "accept" && k !== "keep");
  if (extra.length) throw new Error(`Unknown decisions field ${extra.join(", ")}.`);
  return { accept: list(r.accept, "accept"), keep: list(r.keep, "keep") };
}
