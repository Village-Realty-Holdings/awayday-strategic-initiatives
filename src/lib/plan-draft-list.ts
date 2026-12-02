import type { Prisma } from "@/generated/prisma/client";
import { TABLES, type ImportSnapshot } from "@/lib/charter-import-plan";
import { FIELD_LABEL } from "@/lib/deck-charters";
import { mayChange, mayUndo, type DraftAccess } from "@/lib/plan-draft-access";
import { planStepBack, planUndo, openChanges, type ChangeSource, type DraftChange, type Entity } from "@/lib/plan-draft";
import { loadDraft, type LoadedDraft, type Tx } from "@/lib/plan-draft-load";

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
export function changeWhere(draftId: string, planCode: string, state: ImportSnapshot, f: Omit<Filters, "page" | "q">): Prisma.PlanChangeWhereInput {
  const and: Prisma.PlanChangeWhereInput[] = [];
  if (f.state === "open") and.push({ releaseId: null });
  if (f.state === "active") and.push({ releaseId: null, undoneAt: null });
  if (f.state === "undone") and.push({ releaseId: null, undoneAt: { not: null } });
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

/** A value in full, as plain text (rows one per line), cut at `max`. */
export function fullValue(value: unknown, max = 8000): string {
  const line = (v: unknown): string => (v === null || v === undefined || v === "" ? "—" : v === Object(v) && !Array.isArray(v) ? Object.values(v as object).filter((x) => x !== null && x !== "").map(line).join(" · ") : String(v));
  const text = Array.isArray(value) ? (value.length ? value.map(line).join("\n") : "(no rows)") : value && typeof value === "object" ? Object.entries(value).map(([k, v]) => `${k}: ${v && typeof v === "object" ? JSON.stringify(v) : line(v)}`).join("\n") : value === null || value === undefined || value === "" ? "(blank)" : String(value);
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
export function matchesText(r: Row, label: { pillar: string | null; subject: string; field: string }, q: string): boolean {
  const hay = [label.pillar, label.subject, label.field, r.targetKey, r.createdBy, r.note, text(r.before), text(r.after)].join("\n").toLowerCase();
  return hay.includes(q.toLowerCase());
}

export type RowActions = { undo: "free" | "cascade" | null; undoCount: number; redo: boolean; redoCount: number; stepBack: number };

/** What the viewer may do with a change. `by` gives who made each unpublished change. */
export function rowActions(a: DraftAccess, changes: readonly DraftChange[], by: ReadonlyMap<string, string | null>, c: DraftChange): RowActions {
  const none: RowActions = { undo: null, undoCount: 0, redo: false, redoCount: 0, stepBack: 0 };
  if (c.releaseId !== null) return none;
  const mine = (ids: readonly string[]) => ids.length > 0 && changes.filter((x) => ids.includes(x.id)).every((x) => mayUndo(a, { ...x, createdById: by.get(x.id) ?? null }));
  if (c.undone) {
    const group = c.batchId ? changes.filter((x) => x.batchId === c.batchId && x.undone && x.releaseId === null) : [c];
    const ok = group.every((x) => mayChange(a, x)) && (a.admin || group.every((x) => x.source !== "RESTORE"));
    return { ...none, redo: ok, redoCount: group.length };
  }
  const plan = planUndo(changes, [c.id]);
  const ids = plan.ok ? plan.ids : plan.reason === "blocked" ? plan.cascade : [];
  const back = planStepBack(changes, c.seq).ids;
  return { ...none, undo: mine(ids) ? (plan.ok ? "free" : "cascade") : null, undoCount: ids.length, stepBack: mine(back) ? back.length : 0 };
}

export type ChangeList = {
  loaded: LoadedDraft;
  rows: { row: Row; label: ReturnType<typeof targetLabel>; actions: RowActions }[];
  total: number;
  pages: number;
  /** A text search stopped at SEARCH_ROWS. */
  cut: boolean;
  people: string[];
  /** The highest seq given out, for the freshness banner. */
  lastSeq: number;
};

/** One page of the Changes list, newest first. Null when there is no such draft. */
export async function loadChangeList(db: Tx, draftId: string, planCode: string, access: DraftAccess, f: Filters): Promise<ChangeList | null> {
  const loaded = await loadDraft(db, draftId);
  if (!loaded) return null;
  const names = namesAt(loaded);
  const where = changeWhere(draftId, planCode, loaded.state, f);
  const find = (skip: number, take: number) => db.planChange.findMany({ where, orderBy: { seq: "desc" }, skip, take, select: ROW_SELECT }) as Promise<Row[]>;
  let page: Row[];
  let total: number;
  let cut = false;
  if (f.q) {
    const all = await find(0, SEARCH_ROWS + 1);
    cut = all.length > SEARCH_ROWS;
    const hits = all.slice(0, SEARCH_ROWS).filter((r) => matchesText(r, targetLabel(r, loaded, names), f.q!));
    total = hits.length;
    page = hits.slice((f.page - 1) * PAGE_SIZE, f.page * PAGE_SIZE);
  } else {
    total = await db.planChange.count({ where });
    page = await find((f.page - 1) * PAGE_SIZE, PAGE_SIZE);
  }
  const people = (await db.planChange.findMany({ where: { draftId }, distinct: ["createdBy"], orderBy: { createdBy: "asc" }, take: 200, select: { createdBy: true } })).map((p) => p.createdBy).filter((p): p is string => p !== null);
  const by = await makers(db, draftId);
  const byId = new Map(loaded.changes.map((c) => [c.id, c]));
  const rows = page.map((row) => {
    const c = byId.get(row.id);
    return { row, label: targetLabel(row, loaded, names), actions: c ? rowActions(access, loaded.changes, by, c) : { undo: null, undoCount: 0, redo: false, redoCount: 0, stepBack: 0 } };
  });
  return { loaded, rows, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), cut, people, lastSeq: loaded.draft.nextSeq - 1 };
}

const makers = async (db: Tx, draftId: string) => new Map((await db.planChange.findMany({ where: { draftId, releaseId: null }, select: { id: true, createdById: true } })).map((r) => [r.id, r.createdById] as const));

export type Confirm = { kind: "undo" | "back"; ids: string[]; seq: number; lines: { id: string; seq: number; label: string; by: string | null }[]; allowed: boolean };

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
  return { kind: ask.undo !== undefined ? "undo" : "back", ids, seq: ask.back ?? 0, lines, allowed };
}

export type Freshness = { revision: number; added: number; by: string[] };

/** What changed since a page read the draft at `seq`: how many changes were added, and by whom. Cheap: no replay. */
export async function draftFreshness(db: Tx, planId: string, seq: number): Promise<Freshness | null> {
  const draft = await db.planDraft.findUnique({ where: { planVersionId: planId }, select: { id: true, revision: true, nextSeq: true } });
  if (!draft) return null;
  const added = Math.max(0, draft.nextSeq - 1 - seq);
  const by = added > 0 ? await db.planChange.findMany({ where: { draftId: draft.id, seq: { gt: seq } }, distinct: ["createdBy"], take: 5, select: { createdBy: true } }) : [];
  return { revision: draft.revision, added, by: by.map((r) => r.createdBy).filter((n): n is string => n !== null) };
}

/** How many unpublished changes are active. */
export const countOpen = (loaded: LoadedDraft) => openChanges(loaded.changes).length;
