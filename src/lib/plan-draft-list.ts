import type { Prisma } from "@/generated/prisma/client";
import { TABLES, type ImportSnapshot, type Table } from "@/lib/charter-import-plan";
import { FIELD_LABEL } from "@/lib/deck-charters";
import { mayChange, mayReadDocuments, mayUndo, type DraftAccess } from "@/lib/plan-draft-access";
import { editsSinceBase, isTable, planStepBack, planUndo, openChanges, retiredByUndo, retiredEdit, type ChangeSource, type DraftChange, type Entity } from "@/lib/plan-draft";
import { loadDraft, MAX_CHANGES_PER_CALL, type LoadedDraft, type Tx } from "@/lib/plan-draft-load";

// ---------------------------------------------------------------------------
// The plan draft's Changes list (design §11; PR P6): its filters, its rows and
// what the viewer may do with each, for the page and the MCP read. Reads only;
// every action is checked again under the draft's lock (plan-draft-db.ts).
// ---------------------------------------------------------------------------

export const GROUPS = { charter: "Charter", tables: "Tables", pillar: "Pillar", retirement: "Added or retired" } as const;
export type Group = keyof typeof GROUPS;
export const STATES = { open: "Not published", active: "Active", undone: "Undone", published: "Published", all: "All" } as const;
export type State = keyof typeof STATES;
export const SOURCE_LABEL: Record<ChangeSource, string> = { DECK: "Deck", MANUAL: "Manual", RESTORE: "Restore", ASSISTANT: "Assistant" };

export type Filters = { pillar?: string; si?: string; group?: Group; source?: ChangeSource; by?: string; state: State; q?: string; page: number };
export const PAGE_SIZE = 50;
/** A text search reads at most this many rows, newest first. */
export const SEARCH_ROWS = 2000;
const ACTIONS = ["create", "retire", "unretire"];

/** Filters from a URL; anything unknown is ignored. */
export function readFilters(params: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => {
    const v = params[k];
    const s = (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200);
    return s || undefined;
  };
  const among = <T extends string>(v: string | undefined, all: object) => (v !== undefined && Object.hasOwn(all, v) ? (v as T) : undefined);
  const page = Number(one("page") ?? 1);
  return { pillar: one("pillar"), si: one("si"), group: among<Group>(one("group"), GROUPS), source: among<ChangeSource>(one("source"), SOURCE_LABEL), by: one("by"), state: among<State>(one("state"), STATES) ?? "open", q: one("q"), page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1 };
}

/** Filters as a query string, for links and forms that come back to the same list. */
export function filterQuery(f: Partial<Filters>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && !(k === "state" && v === "open") && !(k === "page" && v === 1)) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Everything but the text search, as the database asks it. */
export function changeWhere(draftId: string, planCode: string, state: ImportSnapshot, f: Omit<Filters, "page" | "q">, closedSeq = 0): Prisma.PlanChangeWhereInput {
  const and: Prisma.PlanChangeWhereInput[] = [];
  // A change undone before the base version was published is history: under "All", not among the unpublished ones.
  if (f.state === "open") and.push({ releaseId: null, OR: [{ undoneAt: null }, { seq: { gt: closedSeq } }] });
  if (f.state === "active") and.push({ releaseId: null, undoneAt: null });
  if (f.state === "undone") and.push({ releaseId: null, undoneAt: { not: null }, seq: { gt: closedSeq } });
  if (f.state === "published") and.push({ releaseId: { not: null } });
  if (f.source) and.push({ source: f.source });
  if (f.by) and.push({ createdBy: f.by });
  if (f.si) and.push({ entity: "INITIATIVE", targetKey: f.si });
  if (f.pillar) {
    const codes = Object.keys(state.sis).filter((c) => state.sis[c].fields.strategicArea === f.pillar);
    and.push({ OR: [{ entity: "AREA", targetKey: f.pillar }, { entity: "KPI", targetKey: `${planCode}:${f.pillar}` }, { entity: "INITIATIVE", targetKey: { in: codes } }] });
  }
  if (f.group === "pillar") and.push({ entity: { in: ["AREA", "KPI"] } });
  if (f.group === "tables") and.push({ entity: "INITIATIVE", field: { in: [...TABLES] } });
  if (f.group === "retirement") and.push({ entity: "INITIATIVE", field: { in: ACTIONS } });
  if (f.group === "charter") and.push({ entity: "INITIATIVE", field: { notIn: [...TABLES, ...ACTIONS] } });
  return { draftId, AND: and };
}

export type Row = {
  id: string;
  seq: number;
  batchId: string | null;
  entity: string;
  targetKey: string;
  field: string;
  before: unknown;
  after: unknown;
  source: string;
  deckSlide: number | null;
  aiInferred: boolean;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
  undoneAt: Date | null;
  undoneBy: string | null;
  releaseId: string | null;
  release: { number: number } | null;
  restoredFrom: { number: number } | null;
};
export const ROW_SELECT = {
  id: true, seq: true, batchId: true, entity: true, targetKey: true, field: true, before: true, after: true, source: true, deckSlide: true, aiInferred: true, note: true,
  createdBy: true, createdAt: true, undoneAt: true, undoneBy: true, releaseId: true, release: { select: { number: true } }, restoredFrom: { select: { number: true } },
} as const;

const LABEL: Record<string, string> = { create: "New SI", retire: "Retire", unretire: "Bring back" };
export const fieldLabel = (entity: string, field: string) => (entity === "INITIATIVE" ? (LABEL[field] ?? FIELD_LABEL[field] ?? field) : (FIELD_LABEL[field] ?? field));
export const stateOf = (r: { releaseId: string | null; undoneAt: Date | null }): "active" | "undone" | "published" => (r.releaseId ? "published" : r.undoneAt ? "undone" : "active");

/** Each table's columns, in the order and by the names a row is shown with, whatever order its keys are stored in. */
export const COLUMNS: Record<Table, Record<string, string>> = {
  risks: { risk: "Risk", mitigation: "Mitigation", owner: "Owner" },
  dependencies: { title: "Need", owner: "From whom", dueAt: "Due", byWhen: "By when" },
  milestones: { title: "Milestone", owner: "Owner", dueAt: "Due" },
};

// Text in a cell that could pass for a blank one, a line break, the gap between columns (a slash or its look-alike) or a
// column's own name; and the braille blank, which shows as nothing.
const COLUMN_NAME = Object.values(COLUMNS).flatMap((c) => Object.values(c)).join("|");
const AMBIGUOUS = new RegExp(`^["—]|[⏎\\u2800\\u2044\\u2215\\u2571\\u27CB\\u29F8\\uFF0F]|(^|\\s)/(\\s|$)|(?:${COLUMN_NAME})\\s*[:\\u02D0\\u02F8\\u05C3\\u2236\\uA789\\uFE13\\uFE55\\uFF1A]`, "i");

/** A cell, or the part of it that is shown: blank as "—", a line break as "⏎". One that could pass for either, or for the next column, is quoted, and so is every part of it. */
export function cellText(part: string, whole: string = part): string {
  if (whole === "") return "—";
  return part.trim() === "" || AMBIGUOUS.test(whole) || AMBIGUOUS.test(part) ? JSON.stringify(part) : part.replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, "⏎");
}

/** A cell's own text ("" when it is blank), and as it is shown. */
type Cell = { label: string; raw: string; text: string };
function cell(label: string, v: unknown): Cell {
  const s = v === null || v === undefined ? "" : String(v);
  const raw = s.trim() === "" ? "" : s;
  return { label, raw, text: cellText(raw) };
}

/** A table's rows, each with every column named: one line each when joined with " / ", and two read the same only when they are the same. */
export function rowCells(table: Table, value: unknown): Cell[][] {
  if (!Array.isArray(value)) return [];
  return value.map((row: Record<string, unknown> | null) => Object.entries(COLUMNS[table]).map(([c, label]) => cell(label, row?.[c])));
}

export const rowLine = (cells: readonly { label: string; text: string }[]): string => cells.map((c) => `${c.label}: ${c.text}`).join(" / ");
export const rowLines = (table: Table, value: unknown): string[] => rowCells(table, value).map(rowLine);

/** Text that reads "(blank)" itself, quoted, so it isn't taken for a cleared field. */
export const literalBlank = (s: string): string => (s.replace(/["\\]/g, "").trim().toLowerCase() === "(blank)" ? JSON.stringify(s) : s);

/** A value in full, as plain text (rows one per line), cut at `max`. Given a table's field, each row names its columns. */
export function fullValue(value: unknown, max = 8000, field?: string): string {
  if (field !== undefined && isTable(field) && Array.isArray(value) && value.length > 0) return fullValue(rowLines(field, value).join("\n"), max);
  const line = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : v === Object(v) && !Array.isArray(v) ? Object.values(v as object).filter((x) => x !== null && x !== "").map(line).join(" · ") : String(v));
  const text = Array.isArray(value) ? (value.length ? value.map(line).join("\n") : "(no rows)") : value && typeof value === "object" ? Object.entries(value).map(([k, v]) => `${k}: ${v && typeof v === "object" ? JSON.stringify(v) : line(v)}`).join("\n") : value === null || value === undefined || value === "" ? "(blank)" : literalBlank(String(value));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Each SI's name when an unpublished change was made; published ones show the name of the version the draft builds on. */
export function namesAt(loaded: Pick<LoadedDraft, "base" | "changes">): { at: (id: string, code: string) => string | null } {
  const names = new Map(Object.entries(loaded.base.sis).map(([c, si]) => [c, si.fields.name === null ? null : String(si.fields.name)] as const));
  const at = new Map<string, string | null>();
  for (const c of [...loaded.changes].sort((a, b) => a.seq - b.seq)) {
    if (c.entity !== "INITIATIVE") continue;
    const created = c.field === "create" ? ((c.after as { fields?: { name?: unknown } } | null)?.fields?.name ?? null) : null;
    if (created !== null && !c.undone) names.set(c.key, String(created));
    at.set(c.id, created !== null ? String(created) : (names.get(c.key) ?? null));
    if (c.field === "name" && !c.undone) names.set(c.key, c.after === null ? null : String(c.after));
  }
  return { at: (id, code) => at.get(id) ?? names.get(code) ?? null };
}

/** "Alpha › SI-001, Name", as the list names a change's target. */
export function targetLabel(r: { id: string; entity: string; targetKey: string; field: string }, loaded: Pick<LoadedDraft, "state">, names: { at: (id: string, code: string) => string | null }): { pillar: string | null; subject: string; field: string } {
  const areaName = (code: string | null) => (code ? String(loaded.state.areas[code]?.name ?? code) : null);
  const field = fieldLabel(r.entity, r.field);
  if (r.entity === "INITIATIVE") {
    const si = Object.hasOwn(loaded.state.sis, r.targetKey) ? loaded.state.sis[r.targetKey] : undefined;
    const name = names.at(r.id, r.targetKey);
    return { pillar: areaName(si?.fields.strategicArea ? String(si.fields.strategicArea) : null), subject: name ? `${r.targetKey}, ${name}` : r.targetKey, field };
  }
  const code = r.entity === "KPI" ? r.targetKey.slice(r.targetKey.indexOf(":") + 1) : r.targetKey;
  return { pillar: areaName(code), subject: r.entity === "KPI" ? `Measure ${r.targetKey}` : "Pillar", field };
}

const text = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : JSON.stringify(v));
export function matchesText(r: Row, label: { pillar: string | null; subject: string; field: string }, q: string, basis: string | null = null): boolean {
  const hay = [basis, label.pillar, label.subject, label.field, r.targetKey, r.createdBy, r.note, text(r.before), text(r.after)].join("\n").toLowerCase();
  return hay.includes(q.toLowerCase());
}

/** The one basis of an assistant's change that isn't a Resource. */
export const USER_ASKED = "user asked";
/** A Resource basis as people read it: without the id that ends it. */
export const basisWithoutId = (basis: string): string => basis.replace(/^(Resource: ".*" v\d+) \[[^\]]*\]$/, "$1");

/** The Resource each of these changes relies on, from the row the assistant staged; only for someone who may read Resources (a note never says which). */
async function resourceBases(db: Tx, access: DraftAccess, rows: readonly Row[]): Promise<ReadonlyMap<string, string>> {
  const ids = rows.filter((r) => r.source === "ASSISTANT").map((r) => r.id);
  if (!mayReadDocuments(access) || ids.length === 0) return new Map();
  const staged = await db.reviewChatStagedChange.findMany({ where: { changeId: { in: ids }, status: "added", basis: { not: USER_ASKED } }, take: ids.length, select: { changeId: true, basis: true } });
  return new Map(staged.flatMap((s) => (s.changeId && s.basis ? [[s.changeId, basisWithoutId(s.basis)] as const] : [])));
}

/** `undo` "too-many": it takes more later changes with it than one undo may. */
export type RowActions = { undo: "free" | "cascade" | "too-many" | null; undoCount: number; redo: boolean; redoCount: number; stepBack: number };
const NO_ACTIONS: RowActions = { undo: null, undoCount: 0, redo: false, redoCount: 0, stepBack: 0 };

/** What the viewer may do with each change; what it needs of the whole draft is worked out once. `by` gives who made each unpublished change. */
export function rowActions(a: DraftAccess, { state, base, changes }: Pick<LoadedDraft, "state" | "base" | "changes">, by: ReadonlyMap<string, string | null>, opts: { /** AI features are on (a redo of an AI-inferred change is refused while they are off). */ aiOn?: boolean } = {}): (c: DraftChange) => RowActions {
  const aiOn = opts.aiOn ?? true;
  // As the server refuses them (redoChangeIn): an AI-inferred value while AI is off, and a retirement of an SI the draft has edited.
  const refusedRedo = (group: readonly DraftChange[]) => (!aiOn && group.some((x) => x.aiInferred)) || group.some((x) => x.entity === "INITIATIVE" && x.field === "retire" && editsSinceBase(state, base, x.key).length > 0);
  const undoable = new Set(changes.filter((x) => mayUndo(a, { ...x, createdById: by.get(x.id) ?? null })).map((x) => x.id));
  const mine = (ids: readonly string[]) => ids.length > 0 && ids.every((id) => undoable.has(id));
  const undoneBatch = new Map<string, DraftChange[]>();
  for (const x of changes) if (x.batchId && x.undone && x.releaseId === null) undoneBatch.set(x.batchId, [...(undoneBatch.get(x.batchId) ?? []), x]);
  const adminsOnly = (x: DraftChange) => x.source === "RESTORE" || x.source === "DECK";
  return (c) => {
    if (c.releaseId !== null) return NO_ACTIONS;
    if (c.undone) {
      const group = (c.batchId && undoneBatch.get(c.batchId)) || [c];
      const ok = group.every((x) => mayChange(a, x)) && (a.admin || !group.some(adminsOnly)) && retiredEdit(state, group, base) === null && !refusedRedo(group);
      return { ...NO_ACTIONS, redo: ok, redoCount: group.length };
    }
    const plan = planUndo(changes, [c.id]);
    const ids = plan.ok ? plan.ids : plan.reason === "blocked" ? plan.cascade : [];
    const back = planStepBack(changes, c.seq).ids;
    const undo = plan.ok ? "free" : ids.length > MAX_CHANGES_PER_CALL ? "too-many" : "cascade";
    return { ...NO_ACTIONS, undo: mine(ids) && retiredByUndo({ base, state, changes }, ids) === null ? undo : null, undoCount: ids.length, stepBack: mine(back) ? back.length : 0 };
  };
}

export type ChangeList = {
  loaded: LoadedDraft;
  rows: { row: Row; label: ReturnType<typeof targetLabel>; actions: RowActions; /** The Resource it relies on, for who may read it. */ basis: string | null }[];
  total: number;
  pages: number;
  /** A text search stopped at SEARCH_ROWS. */
  cut: boolean;
  people: string[];
  /** The next seq to be given out, for the freshness banner. */
  nextSeq: number;
};

/** One page of the Changes list, newest first. Null when there is no such draft. */
export async function loadChangeList(db: Tx, draftId: string, planCode: string, access: DraftAccess, f: Filters, opts: { aiOn?: boolean } = {}): Promise<ChangeList | null> {
  const loaded = await loadDraft(db, draftId);
  if (!loaded) return null;
  const names = namesAt(loaded);
  const where = changeWhere(draftId, planCode, loaded.state, f, loaded.draft.closedSeq);
  const find = (skip: number, take: number) => db.planChange.findMany({ where, orderBy: { seq: "desc" }, skip, take, select: ROW_SELECT }) as Promise<Row[]>;
  let page: Row[];
  let total: number;
  let cut = false;
  if (f.q) {
    const all = await find(0, SEARCH_ROWS + 1);
    cut = all.length > SEARCH_ROWS;
    // A title matches only for those it is shown to.
    const bases = await resourceBases(db, access, all);
    const hits = all.slice(0, SEARCH_ROWS).filter((r) => matchesText(r, targetLabel(r, loaded, names), f.q!, bases.get(r.id)));
    total = hits.length;
    page = hits.slice((f.page - 1) * PAGE_SIZE, f.page * PAGE_SIZE);
  } else {
    total = await db.planChange.count({ where });
    page = await find((f.page - 1) * PAGE_SIZE, PAGE_SIZE);
  }
  const people = await makersNamed(db, { draftId }, 200);
  const actions = rowActions(access, loaded, await makers(db, loaded), opts);
  const bases = await resourceBases(db, access, page);
  const byId = new Map(loaded.changes.map((c) => [c.id, c]));
  const rows = page.map((row) => {
    const c = byId.get(row.id);
    return { row, label: targetLabel(row, loaded, names), actions: c ? actions(c) : NO_ACTIONS, basis: bases.get(row.id) ?? null };
  });
  return { loaded, rows, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), cut, people, nextSeq: loaded.draft.nextSeq };
}

/** Who made each change the draft loaded (ids in chunks: one query's parameter list has a limit). */
const makers = async (db: Tx, loaded: LoadedDraft) => {
  const by = new Map<string, string | null>();
  const ids = loaded.changes.map((c) => c.id);
  for (let i = 0; i < ids.length; i += 1000) for (const r of await db.planChange.findMany({ where: { id: { in: ids.slice(i, i + 1000) } }, select: { id: true, createdById: true } })) by.set(r.id, r.createdById);
  return by;
};

/** Who made these changes, by name: at most `take` names, grouped by the database (Prisma's `distinct` reads every row first). */
const makersNamed = async (db: Tx, where: Prisma.PlanChangeWhereInput, take: number) =>
  (await db.planChange.groupBy({ by: ["createdBy"], where: { AND: [where, { createdBy: { not: null } }] }, orderBy: { createdBy: "asc" }, take })).map((r) => r.createdBy as string);

export type Confirm = { kind: "undo" | "back"; ids: string[]; seq: number; lines: { id: string; seq: number; label: string; by: string | null }[]; allowed: boolean; /** An undo of more changes than one call takes (a step back has no such limit). */ tooMany: boolean };

/** What an undo that takes later changes with it, or a step back, would undo; null when there is nothing to confirm. */
export async function loadConfirm(db: Tx, loaded: LoadedDraft, access: DraftAccess, ask: { undo?: string; back?: number }): Promise<Confirm | null> {
  let ids: string[] = [];
  if (ask.undo !== undefined) {
    const plan = planUndo(loaded.changes, [ask.undo]);
    ids = plan.ok ? plan.ids : plan.reason === "blocked" ? plan.cascade : [];
  } else if (ask.back !== undefined) ids = planStepBack(loaded.changes, ask.back).ids;
  if (ids.length === 0) return null;
  const rows = await db.planChange.findMany({ where: { id: { in: ids } }, orderBy: { seq: "desc" }, select: { id: true, seq: true, entity: true, targetKey: true, field: true, createdBy: true, createdById: true } });
  const names = namesAt(loaded);
  const lines = rows.map((r) => {
    const l = targetLabel(r, loaded, names);
    return { id: r.id, seq: r.seq, by: r.createdBy, label: [l.pillar, l.subject, l.field].filter(Boolean).join(" › ") };
  });
  const allowed = rows.every((r) => mayUndo(access, { entity: r.entity as Entity, key: r.targetKey, field: r.field, createdById: r.createdById }));
  return { kind: ask.undo !== undefined ? "undo" : "back", ids, seq: ask.back ?? 0, lines, allowed, tooMany: ask.undo !== undefined && ids.length > MAX_CHANGES_PER_CALL };
}

export type Freshness = { revision: number; added: number; by: string[] };

/** What changed since a page read the draft, whose next change was then `seq`: how many changes were added, and by whom. Cheap: no replay. */
export async function draftFreshness(db: Tx, planId: string, seq: number): Promise<Freshness | null> {
  const draft = await db.planDraft.findUnique({ where: { planVersionId: planId }, select: { id: true, revision: true, nextSeq: true } });
  if (!draft) return null;
  const added = Math.max(0, draft.nextSeq - seq);
  return { revision: draft.revision, added, by: added > 0 ? await makersNamed(db, { draftId: draft.id, seq: { gte: seq } }, 5) : [] };
}

/** How many unpublished changes are active. */
export const countOpen = (loaded: LoadedDraft) => openChanges(loaded.changes).length;
