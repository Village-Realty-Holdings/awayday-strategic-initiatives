import { createHash } from "node:crypto";
import { isPlainText } from "./charter-export";
import { AREA_FIELDS, KPI_FIELDS, SI_FIELDS, TABLES, same, type CharterTables, type ImportSnapshot, type SiField, type SnapshotSi, type Table } from "./charter-import-plan";

// ---------------------------------------------------------------------------
// The plan draft's rules, worked out without a database (design approved by
// Angel, 2026-12-02: work/plans/2026-12-02-si-deck-review-draft-design.md).
//
// - One draft per plan holds an ordered list of changes. Each change targets
//   (entity, key, field): an SI by its code, an area by its code, a pillar KPI
//   definition by its metricKey. Codes never change, so a rename never breaks
//   a later change to the same SI.
// - The draft state is the base published version's snapshot with every
//   active, unpublished change replayed in order. Nothing here is live.
// - Undo leaves a change in the list, marked undone. A later active change to
//   the same field blocks it (the caller may undo both as one batch); undoing
//   an SI's creation takes every later change to that SI with it. Batches (an
//   accept-all, a step back, a restore) are undone as a unit.
// - Redo adds the change again at the end, and only while the field still
//   holds the value the change started from.
// - A restore is the list of changes that turns the draft into an earlier
//   published version. Nothing is ever deleted: an SI created since is retired.
//
// SI status is not in the draft (the monthly update owns it), and areas and
// KPI definitions are edited here but never created or deleted.
// ---------------------------------------------------------------------------

/** The SI fields the draft holds: the importer's, without status. */
export const DRAFT_SI_FIELDS = SI_FIELDS.filter((f): f is Exclude<SiField, "status"> => f !== "status");
export type DraftSiField = (typeof DRAFT_SI_FIELDS)[number];
/** The area fields the draft holds. An area's kind is set when it is created, outside the draft. */
export const DRAFT_AREA_FIELDS = AREA_FIELDS.filter((f) => f !== "kind");
export const DRAFT_KPI_FIELDS = KPI_FIELDS;
/** Whole-SI changes. Retire and unretire share one slot, "retirement". */
export const SI_ACTIONS = ["create", "retire", "unretire"] as const;

export type Entity = "INITIATIVE" | "AREA" | "KPI";
export type ChangeSource = "DECK" | "MANUAL" | "RESTORE";
export type Target = { entity: Entity; key: string; field: string };

/** What a create change holds: the new SI's managed values. */
export type NewSi = { sourceKey: string | null; fields: Partial<Record<DraftSiField, unknown>>; tables: CharterTables };
/** What a retire change sets (an unretire sets both to null). */
export type Retirement = { retiredAt: string | null; retiredReason: string | null };

/** A change as the draft stores it. */
export type DraftChange = Target & {
  id: string;
  seq: number;
  batchId: string | null;
  before: unknown;
  after: unknown;
  source: ChangeSource;
  undone: boolean;
  /** The published version that made it live; null while it is only in the draft. */
  releaseId: string | null;
};

/** A change to add: the caller gives it an id, a seq and its source. */
export type ChangeInput = Target & { before: unknown; after: unknown; note?: string | null };

export type Problem = { changeId: string; message: string };

const TEXT_MAX = 5000;
const NAME_MAX = 200;
const ROWS_MAX = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The charter export's identifier rules (charter-export.ts), so whatever the draft accepts can be published. */
const CODE = /^[A-Z0-9][A-Z0-9&-]{0,39}$/;
const KPI_KEY = /^[A-Z0-9-]{2,20}:[A-Z0-9][A-Z0-9&-]{0,39}$/;
const SOURCE_KEY = /^[a-z0-9&:-]{3,120}$/;
const KEY_RULE: Record<Entity, RegExp> = { INITIATIVE: CODE, AREA: CODE, KPI: KPI_KEY };

function isDay(v: unknown): v is string {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
/** A record's own entry: never an inherited property such as `__proto__` or `constructor`. */
const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);
const isTable = (field: string): field is Table => (TABLES as readonly string[]).includes(field);
const clone = <T>(v: T): T => structuredClone(v);
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The field slot a change occupies: changes to the same slot depend on each other. */
export function slotOf(t: Target): string {
  const field = t.field === "retire" || t.field === "unretire" ? "retirement" : t.field;
  return `${t.entity}\u0000${t.key}\u0000${field}`;
}

// --- Validation ----------------------------------------------------------------

function text(value: unknown, label: string, opts: { required?: boolean; max?: number } = {}): string | null {
  if (value === null || value === undefined) return opts.required ? `${label} can't be empty.` : null;
  if (typeof value !== "string") return `${label} must be text.`;
  if (opts.required && value.trim() === "") return `${label} can't be empty.`;
  if (value.length > (opts.max ?? TEXT_MAX)) return `${label} is longer than ${opts.max ?? TEXT_MAX} characters.`;
  if (!isPlainText(value)) return `${label} must be plain text (no HTML, markup or script URLs).`;
  return null;
}

const ROW_SHAPE: Record<Table, Record<string, "text" | "required" | "day">> = {
  risks: { risk: "required", mitigation: "text", owner: "text" },
  dependencies: { title: "required", owner: "text", dueAt: "day", byWhen: "text" },
  milestones: { title: "required", owner: "text", dueAt: "day" },
};

function rows(table: Table, value: unknown): string | null {
  if (!Array.isArray(value)) return `${table} must be a list of rows.`;
  if (value.length > ROWS_MAX) return `${table} has more than ${ROWS_MAX} rows.`;
  const shape = ROW_SHAPE[table];
  for (const [i, row] of value.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return `${table} row ${i + 1} is not a row.`;
    const extra = Object.keys(row).find((k) => !(k in shape));
    if (extra) return `${table} row ${i + 1} has an unknown column "${extra}".`;
    for (const [col, kind] of Object.entries(shape)) {
      const v = (row as Record<string, unknown>)[col] ?? null;
      const problem = kind === "day" ? (v === null || isDay(v) ? null : `${table} row ${i + 1}: ${col} must be a day (YYYY-MM-DD).`) : text(v, `${table} row ${i + 1} ${col}`, { required: kind === "required" });
      if (problem) return problem;
    }
  }
  return null;
}

function siField(field: DraftSiField, value: unknown): string | null {
  if (field === "name") return text(value, "Name", { required: true, max: NAME_MAX });
  if (field === "strategicArea") return typeof value === "string" && CODE.test(value) ? null : "Choose a pillar or enabler.";
  return text(value, field);
}

/** Why a change's new value can't go into the draft, or null when it can. Says nothing about whether it applies to the current state. */
export function validateChange(change: Pick<ChangeInput, "entity" | "key" | "field" | "after">): string | null {
  const { entity, field, after } = change;
  if (!KEY_RULE[entity]) return "Unknown target.";
  if (typeof change.key !== "string" || !KEY_RULE[entity].test(change.key)) return entity === "KPI" ? "A measure key must read PLAN:AREA, e.g. FY27:M&A." : "A code must be upper-case letters, digits, '&' or '-' (max 40).";
  if (entity === "INITIATIVE") {
    if ((DRAFT_SI_FIELDS as readonly string[]).includes(field)) return siField(field as DraftSiField, after);
    if (isTable(field)) return rows(field, after);
    if (field === "create") {
      const si = after as Partial<NewSi> | null;
      if (!si || typeof si !== "object" || !si.fields || !si.tables) return "A new SI needs its fields and tables.";
      if (si.sourceKey != null && (typeof si.sourceKey !== "string" || !SOURCE_KEY.test(si.sourceKey))) return "A source key must be 3–120 lower-case letters, digits, '&', ':' or '-'.";
      for (const f of Object.keys(si.fields)) if (!(DRAFT_SI_FIELDS as readonly string[]).includes(f)) return `A new SI can't set ${f}.`;
      for (const f of ["name", "strategicArea"] as const) {
        const problem = siField(f, si.fields[f]);
        if (problem) return problem;
      }
      for (const [f, v] of Object.entries(si.fields)) {
        const problem = siField(f as DraftSiField, v);
        if (problem) return problem;
      }
      for (const t of TABLES) {
        const problem = rows(t, si.tables[t]);
        if (problem) return problem;
      }
      return null;
    }
    if (field === "retire") {
      const r = after as Partial<Retirement> | null;
      if (!r || !isDay(r.retiredAt)) return "Give the retirement day as YYYY-MM-DD.";
      return text(r.retiredReason, "The retirement reason", { required: true, max: 2000 });
    }
    if (field === "unretire") return null;
    if (field === "status") return "SI status is set by the monthly update, not in the draft.";
    return `The draft can't change an SI's ${field}.`;
  }
  if (entity === "AREA") {
    if (!(DRAFT_AREA_FIELDS as readonly string[]).includes(field)) return `The draft can't change an area's ${field}.`;
    if (field === "order") return Number.isInteger(after) && (after as number) >= 0 && (after as number) <= 99 ? null : "Order must be a whole number from 0 to 99.";
    return text(after, field, { required: field === "name", max: field === "name" ? NAME_MAX : TEXT_MAX });
  }
  if (entity === "KPI") {
    if (!(DRAFT_KPI_FIELDS as readonly string[]).includes(field)) return `The draft can't change a measure's ${field}.`;
    return text(after, field, { required: field === "name", max: field === "name" ? NAME_MAX : TEXT_MAX });
  }
  return "Unknown target.";
}

// --- The draft state -------------------------------------------------------------

/** The value a target's slot holds in a state (a snapshot). Undefined when the target doesn't exist. */
export function valueAt(state: ImportSnapshot, t: Target): unknown {
  if (t.entity === "INITIATIVE") {
    const si = own(state.sis, t.key);
    if (t.field === "create") return si ? true : null;
    if (!si) return undefined;
    if (t.field === "retire" || t.field === "unretire") return { retiredAt: si.retiredAt ?? null, retiredReason: si.retiredReason ?? null };
    if (isTable(t.field)) return si.tables[t.field];
    return si.fields[t.field as SiField] ?? null;
  }
  if (t.entity === "AREA") {
    const area = own(state.areas, t.key);
    return area ? ((area as Record<string, unknown>)[t.field] ?? null) : undefined;
  }
  const kpi = own(state.kpis, t.key);
  return kpi ? ((kpi as Record<string, unknown>)[t.field] ?? null) : undefined;
}

/** Applies one change to a state in place. Returns why it can't apply, or null. */
export function applyChange(state: ImportSnapshot, c: ChangeInput): string | null {
  const invalid = validateChange(c);
  if (invalid) return invalid;
  if (c.entity === "INITIATIVE") {
    const si = own(state.sis, c.key);
    if (c.field === "create") {
      if (si) return `${c.key} already exists.`;
      const add = c.after as NewSi;
      const area = String(add.fields.strategicArea);
      if (!own(state.areas, area)) return `There is no pillar or enabler ${area}.`;
      const fields: SnapshotSi["fields"] = { status: null };
      for (const f of DRAFT_SI_FIELDS) fields[f] = add.fields[f] ?? null;
      state.sis[c.key] = { fields, tables: clone(add.tables), sourceKey: add.sourceKey ?? null, retiredAt: null, retiredReason: null };
      return null;
    }
    if (!si) return `There is no SI ${c.key}.`;
    if (c.field === "retire") {
      const r = c.after as Retirement;
      si.retiredAt = r.retiredAt;
      si.retiredReason = r.retiredReason;
      return null;
    }
    if (c.field === "unretire") {
      if (!si.retiredAt) return `${c.key} is not retired.`;
      si.retiredAt = null;
      si.retiredReason = null;
      return null;
    }
    if (isTable(c.field)) {
      si.tables[c.field] = clone(c.after) as never;
      return null;
    }
    if (c.field === "strategicArea" && !own(state.areas, String(c.after))) return `There is no pillar or enabler ${String(c.after)}.`;
    si.fields[c.field as SiField] = c.after ?? null;
    return null;
  }
  const rows = c.entity === "AREA" ? state.areas : state.kpis;
  const row = own(rows as Record<string, Record<string, unknown>>, c.key);
  if (!row) return c.entity === "AREA" ? `There is no pillar or enabler ${c.key}.` : `There is no measure ${c.key}.`;
  row[c.field] = c.after ?? null;
  return null;
}

/** Active changes that are not yet published, in list order. */
export const openChanges = (changes: readonly DraftChange[]) => changes.filter((c) => !c.undone && c.releaseId === null).sort((a, b) => a.seq - b.seq);

/**
 * The draft state: the base published version with every active, unpublished
 * change replayed in order. A change that no longer applies is skipped and
 * reported; the rules below keep that from happening, so a problem means the
 * list was changed outside them.
 */
export function replay(base: ImportSnapshot, changes: readonly DraftChange[]): { state: ImportSnapshot; problems: Problem[] } {
  const state: ImportSnapshot = { ...clone(base), version: 2 };
  const problems: Problem[] = [];
  for (const c of openChanges(changes)) {
    const problem = applyChange(state, c);
    if (problem) problems.push({ changeId: c.id, message: problem });
  }
  return { state, problems };
}

/**
 * Refuses an edit made from a stale screen: the value the person saw
 * (`expectedBefore`) must still be the draft's value. Two people changing
 * different fields never collide.
 */
export function checkStale(state: ImportSnapshot, t: Target, expectedBefore: unknown): { ok: true } | { ok: false; current: unknown } {
  const current = valueAt(state, t);
  return same(current ?? null, expectedBefore ?? null) ? { ok: true } : { ok: false, current: current ?? null };
}

// --- Undo, step back, redo ----------------------------------------------------------

export type UndoResult =
  | { ok: true; ids: string[] }
  | { ok: false; reason: "not-found" | "published" | "undone"; id: string }
  | { ok: false; reason: "blocked"; blockers: string[]; cascade: string[] };

const newestFirst = (list: DraftChange[]) => list.sort((a, b) => b.seq - a.seq).map((c) => c.id);

/** Does `later` depend on `earlier`? Same slot, or a change to an SI whose creation is `earlier`. */
const dependsOn = (later: DraftChange, earlier: DraftChange) =>
  later.seq > earlier.seq && (slotOf(later) === slotOf(earlier) || (earlier.field === "create" && later.entity === "INITIATIVE" && later.key === earlier.key));

/**
 * What undoing `ids` takes. Each change's whole batch goes with it. When later
 * active changes depend on the selection, the undo is blocked and `cascade`
 * lists everything that would have to go (newest first); undoing `cascade`
 * then succeeds. Published changes can't be undone here: restore a version.
 */
export function planUndo(changes: readonly DraftChange[], ids: readonly string[]): UndoResult {
  const byId = new Map(changes.map((c) => [c.id, c]));
  for (const id of ids) {
    const c = byId.get(id);
    if (!c) return { ok: false, reason: "not-found", id };
    if (c.releaseId !== null) return { ok: false, reason: "published", id };
    if (c.undone) return { ok: false, reason: "undone", id };
  }
  const open = openChanges(changes);
  const withBatches = (set: Set<string>) => {
    const batches = new Set(open.filter((c) => set.has(c.id) && c.batchId).map((c) => c.batchId));
    for (const c of open) if (c.batchId && batches.has(c.batchId)) set.add(c.id);
    return set;
  };
  const selected = withBatches(new Set(ids));
  const cascade = new Set(selected);
  for (let grew = true; grew; ) {
    grew = false;
    const inCascade = open.filter((c) => cascade.has(c.id));
    for (const later of open) {
      if (cascade.has(later.id) || !inCascade.some((earlier) => dependsOn(later, earlier))) continue;
      cascade.add(later.id);
      grew = true;
    }
    if (grew) withBatches(cascade);
  }
  if (cascade.size === selected.size) return { ok: true, ids: newestFirst(open.filter((c) => selected.has(c.id))) };
  return {
    ok: false,
    reason: "blocked",
    blockers: newestFirst(open.filter((c) => cascade.has(c.id) && !selected.has(c.id))),
    cascade: newestFirst(open.filter((c) => cascade.has(c.id))),
  };
}

/**
 * Step back to just after change `seq`: undo every active, unpublished change
 * after it, as one batch. A batch that starts at or before `seq` and runs past
 * it is undone whole, so the draft steps back to just before that batch.
 */
export function planStepBack(changes: readonly DraftChange[], seq: number): { ids: string[]; to: number } {
  const open = openChanges(changes);
  let to = seq;
  for (let moved = true; moved; ) {
    moved = false;
    const after = new Set(open.filter((c) => c.seq > to && c.batchId).map((c) => c.batchId));
    const first = Math.min(...open.filter((c) => c.batchId && after.has(c.batchId)).map((c) => c.seq));
    if (first <= to) {
      to = first - 1;
      moved = true;
    }
  }
  return { ids: newestFirst(open.filter((c) => c.seq > to)), to };
}

export type RedoResult = { ok: true; change: ChangeInput } | { ok: false; reason: "not-found" | "published" | "not-undone" | "changed-since" | "no-longer-applies"; current?: unknown; message?: string };

/**
 * Redo adds an undone change again, at the end of the list, so it can't be
 * overtaken by a change made after it. Only while the field still holds the
 * value the change started from; otherwise make a new edit.
 */
export function planRedo(state: ImportSnapshot, changes: readonly DraftChange[], id: string): RedoResult {
  const c = changes.find((x) => x.id === id);
  if (!c) return { ok: false, reason: "not-found" };
  if (c.releaseId !== null) return { ok: false, reason: "published" };
  if (!c.undone) return { ok: false, reason: "not-undone" };
  const stale = checkStale(state, c, c.before);
  if (!stale.ok) return { ok: false, reason: "changed-since", current: stale.current };
  const change: ChangeInput = { entity: c.entity, key: c.key, field: c.field, before: clone(c.before), after: clone(c.after) };
  const problem = applyChange(clone(state), change);
  if (problem) return { ok: false, reason: "no-longer-applies", message: problem };
  return { ok: true, change };
}

// --- Comparing and restoring versions ---------------------------------------------------

/**
 * The changes that turn `from` into `to`, on the draft's fields only:
 * - a field or table that differs is set to `to`'s value;
 * - an SI retired in one and not the other is retired or brought back;
 * - an SI in `from` that `to` doesn't have (created since) is retired with
 *   `retire`'s day and reason, never deleted.
 * An SI, area or measure that `from` doesn't have can't be made by a restore
 * and is reported instead.
 */
export function diffSnapshots(from: ImportSnapshot, to: ImportSnapshot, retire: { retiredAt: string; retiredReason: string }): { changes: ChangeInput[]; problems: string[] } {
  const changes: ChangeInput[] = [];
  const problems: string[] = [];
  const retirementOf = (si: SnapshotSi): Retirement => ({ retiredAt: si.retiredAt ?? null, retiredReason: si.retiredReason ?? null });

  for (const code of [...new Set([...Object.keys(from.sis), ...Object.keys(to.sis)])].sort(byCode)) {
    const a = own(from.sis, code);
    const b = own(to.sis, code);
    if (!a) {
      problems.push(`${code} is in the version but not in the draft; a restore can't create it.`);
      continue;
    }
    const before = retirementOf(a);
    if (!b) {
      if (!a.retiredAt) changes.push({ entity: "INITIATIVE", key: code, field: "retire", before, after: { ...retire } });
      continue;
    }
    const after = retirementOf(b);
    if (!same(before, after)) changes.push({ entity: "INITIATIVE", key: code, field: after.retiredAt ? "retire" : "unretire", before, after });
    for (const field of DRAFT_SI_FIELDS) {
      const x = a.fields[field] ?? null;
      const y = b.fields[field] ?? null;
      if (!same(x, y)) changes.push({ entity: "INITIATIVE", key: code, field, before: x, after: y });
    }
    for (const table of TABLES) {
      if (!same(a.tables[table], b.tables[table])) changes.push({ entity: "INITIATIVE", key: code, field: table, before: clone(a.tables[table]), after: clone(b.tables[table]) });
    }
  }

  const rowsDiff = (entity: "AREA" | "KPI", fields: readonly string[], x: Record<string, Record<string, unknown>>, y: Record<string, Record<string, unknown>>) => {
    for (const key of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort(byCode)) {
      const label = entity === "AREA" ? "Area" : "Measure";
      const xr = own(x, key);
      const yr = own(y, key);
      if (!xr || !yr) {
        problems.push(`${label} ${key} is ${xr ? "not in the version" : "not in the draft"}; the draft doesn't create or delete it.`);
        continue;
      }
      for (const field of fields) {
        const a = xr[field] ?? null;
        const b = yr[field] ?? null;
        if (!same(a, b)) changes.push({ entity, key, field, before: a, after: b });
      }
    }
  };
  rowsDiff("AREA", DRAFT_AREA_FIELDS, from.areas as Record<string, Record<string, unknown>>, to.areas as Record<string, Record<string, unknown>>);
  rowsDiff("KPI", DRAFT_KPI_FIELDS, from.kpis as Record<string, Record<string, unknown>>, to.kpis as Record<string, Record<string, unknown>>);
  return { changes, problems };
}

/** The changes that restore published version `number` into the draft. */
export function restoreChanges(draft: ImportSnapshot, version: ImportSnapshot, opts: { number: number; effectiveDate: string }) {
  return diffSnapshots(draft, version, { retiredAt: opts.effectiveDate, retiredReason: `Restored to version ${opts.number}.` });
}

// --- Snapshots ----------------------------------------------------------------------

export type SnapshotRows = {
  sis: { code: string; sourceKey: string | null; retiredAt: Date | string | null; retiredReason?: string | null; fields: Record<SiField, unknown>; tables: CharterTables }[];
  areas: { code: string; fields: Record<string, unknown> }[];
  kpis: { metricKey: string; fields: Record<string, unknown> }[];
};

/** A version 2 snapshot of a plan's managed fields, from its stored rows (as loadCharterState reads them). */
export function snapshotFromRows(rows: SnapshotRows): ImportSnapshot {
  const day = (d: Date | string | null) => (d === null ? null : typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));
  const snapshot: ImportSnapshot = { version: 2, sis: {}, areas: {}, kpis: {} };
  for (const si of [...rows.sis].sort((a, b) => byCode(a.code, b.code))) {
    snapshot.sis[si.code] = { fields: { ...si.fields }, tables: clone(si.tables), sourceKey: si.sourceKey, retiredAt: day(si.retiredAt), retiredReason: si.retiredReason ?? null };
  }
  for (const a of [...rows.areas].sort((x, y) => byCode(x.code, y.code))) snapshot.areas[a.code] = { ...a.fields };
  for (const k of [...rows.kpis].sort((x, y) => byCode(x.metricKey, y.metricKey))) snapshot.kpis[k.metricKey] = { ...k.fields };
  return snapshot;
}

/** JSON with object keys sorted, so equal snapshots always hash the same. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v instanceof Date) return v.toISOString();
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]));
    return v === undefined ? null : v;
  };
  return JSON.stringify(sort(value));
}

/** The hash a published version and the publish preview's drift check use. */
export const snapshotHash = (snapshot: ImportSnapshot) => createHash("sha256").update(stableJson(snapshot)).digest("hex");
