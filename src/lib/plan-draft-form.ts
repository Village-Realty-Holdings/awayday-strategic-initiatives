import { parseDependencyRows, parseMilestoneRows, parseRiskRows, splitByWhen, type DependencyRow, type MilestoneRow, type RiskRow } from "@/lib/charter-rows";
import { CHARTER_RULES } from "@/lib/charter-export";
import { TABLES, type CharterTables, type SnapshotSi, type Table } from "@/lib/charter-import-plan";
import { AREA_TARGETS } from "@/lib/plan-draft-access";
import { DRAFT_SI_FIELDS, sameValue, SI_FIELD_RULES } from "@/lib/plan-draft";
import type { NewChange } from "@/lib/plan-draft-db";

// ---------------------------------------------------------------------------
// What the charter and pillar forms change in the plan draft (design §11; PR
// P6). Pure. A form carries the values it showed; only what the person changed
// becomes a draft change, and each one's expected value is what they saw, so
// two people editing different fields never collide and the same field is
// refused under the draft's lock.
// ---------------------------------------------------------------------------

/** The charter form's fields. */
export const FORM_FIELDS = DRAFT_SI_FIELDS.filter((f) => f !== "strategicArea");
export type FormField = (typeof FORM_FIELDS)[number];
export type ShownCharter = { fields: Record<FormField, string | null>; tables: CharterTables };

/** The longest text the draft takes in each. */
export const FORM_MAX = Object.fromEntries(FORM_FIELDS.map((f) => [f, SI_FIELD_RULES[f].max])) as Record<FormField, number>;

/** A dependency's stored date, back in the charter's "30 Oct 2026" style. */
export const formatByWhen = (d: Date | null) => (d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");

const textOf = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
/** A value as a text box gives it back: one kind of line break, no outer spaces. */
const asTyped = (v: string | null | undefined) => (v ?? "").replace(/\r\n?/g, "\n").trim();

export function shownCharter(si: SnapshotSi): ShownCharter {
  return { fields: Object.fromEntries(FORM_FIELDS.map((f) => [f, textOf(si.fields[f])])) as ShownCharter["fields"], tables: si.tables };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const textOrNull = (v: unknown) => v === null || typeof v === "string";

function parsed(json: unknown): unknown {
  if (typeof json !== "string" || json === "") return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** The values a charter form showed, from its hidden field; null when they can't be read. The draft still compares each one under its lock. */
export function readShownCharter(json: unknown): ShownCharter | null {
  const v = parsed(json);
  if (!isRecord(v) || !isRecord(v.fields) || !isRecord(v.tables)) return null;
  const { fields, tables } = v;
  if (!FORM_FIELDS.every((f) => textOrNull(fields[f]))) return null;
  if (!TABLES.every((t) => Array.isArray(tables[t]) && (tables[t] as unknown[]).every((r) => isRecord(r) && Object.values(r).every(textOrNull)))) return null;
  return { fields: Object.fromEntries(FORM_FIELDS.map((f) => [f, fields[f] as string | null])) as ShownCharter["fields"], tables: Object.fromEntries(TABLES.map((t) => [t, tables[t]])) as CharterTables };
}

export function readShownArea(json: unknown): Record<string, string | null> | null {
  const v = parsed(json);
  if (!isRecord(v) || !AREA_TARGETS.every((f) => textOrNull(v[f]))) return null;
  return Object.fromEntries(AREA_TARGETS.map((f) => [f, v[f] as string | null]));
}

/** The draft's tables as the charter form's rows. */
export function formTables(t: CharterTables): { risks: RiskRow[]; dependencies: DependencyRow[]; milestones: MilestoneRow[] } {
  return {
    risks: t.risks.map((r) => ({ risk: r.risk, mitigation: r.mitigation ?? "", owner: r.owner ?? "" })),
    dependencies: t.dependencies.map((d) => ({ need: d.title, fromWhom: d.owner ?? "", byWhen: d.byWhen ?? formatByWhen(d.dueAt ? new Date(`${d.dueAt}T00:00:00.000Z`) : null) })),
    milestones: t.milestones.map((m) => ({ title: m.title, owner: m.owner ?? "", dueAt: m.dueAt ?? "" })),
  };
}

const blank = (v: string) => v || null;
/** Each table's form rows: read from JSON, and as the draft stores them. */
const FORM: { [T in Table]: { read: (json: string) => Record<string, string | undefined>[]; store: (row: never) => CharterTables[T][number] } } = {
  risks: { read: parseRiskRows, store: (r: RiskRow) => ({ risk: r.risk, mitigation: blank(r.mitigation), owner: blank(r.owner) }) },
  dependencies: {
    read: parseDependencyRows,
    store: (r: DependencyRow) => {
      const { dueAt, byWhen } = splitByWhen(r.byWhen);
      return { title: r.need, owner: blank(r.fromWhom), dueAt: dueAt ? dueAt.toISOString().slice(0, 10) : null, byWhen };
    },
  },
  milestones: { read: parseMilestoneRows, store: (r: MilestoneRow) => ({ title: r.title, owner: blank(r.owner), dueAt: blank(r.dueAt) }) },
};

/**
 * A posted table against the rows the form showed. A row the person left alone
 * keeps its stored values exactly (a date written "Q1 2027", say); null when
 * nothing changed, and a message when the post can't be read (never an emptied table).
 */
export function tableChange<T extends Table>(table: T, shown: CharterTables[T], json: string): { rows: CharterTables[T] } | { error: string } | null {
  const raw = parsed(json);
  if (!Array.isArray(raw)) return { error: `The ${table} couldn't be read; nothing was saved.` };
  if (raw.length > CHARTER_RULES.rowsMax) return { error: `At most ${CHARTER_RULES.rowsMax} rows in ${table}.` };
  const key = (row: Record<string, string | undefined>) => JSON.stringify({ ...row, id: undefined });
  const { read, store } = FORM[table];
  // What the form shows of a stored row, read back the way the post is.
  const left = formTables({ risks: [], dependencies: [], milestones: [], [table]: shown })[table].map((row, i) => ({ stored: shown[i], key: key(read(JSON.stringify([row]))[0] ?? {}) }));
  const rows = read(json).map((row) => {
    const at = left.findIndex((l) => l.key === key(row));
    return at >= 0 ? left.splice(at, 1)[0].stored : store(row as never);
  }) as CharterTables[T];
  return sameValue(rows, shown) ? null : { rows };
}

/** The draft changes a saved charter form makes: the fields and tables the person changed. A table not posted is left alone. */
export function charterChanges(code: string, shown: ShownCharter, posted: { fields: Record<FormField, string | null>; tables: Partial<Record<Table, string>> }): { changes: NewChange[] } | { error: string } {
  const changes: NewChange[] = [];
  for (const field of FORM_FIELDS) {
    const before = shown.fields[field];
    const after = asTyped(posted.fields[field]);
    if (asTyped(before) !== after) changes.push({ entity: "INITIATIVE", key: code, field, before, after: after || null, expectedBefore: before });
  }
  for (const table of TABLES) {
    const json = posted.tables[table];
    if (json === undefined) continue;
    const t = tableChange(table, shown.tables[table] as never, json);
    if (t && "error" in t) return t;
    if (t) changes.push({ entity: "INITIATIVE", key: code, field: table, before: shown.tables[table], after: t.rows, expectedBefore: shown.tables[table] });
  }
  return { changes };
}

/** The draft changes a saved pillar form makes. */
export function areaChanges(code: string, shown: Record<string, string | null>, posted: Record<string, string | null>): NewChange[] {
  return AREA_TARGETS.filter((f) => asTyped(shown[f]) !== asTyped(posted[f])).map((field) => ({ entity: "AREA", key: code, field, before: shown[field], after: asTyped(posted[field]) || null, expectedBefore: shown[field] }));
}
