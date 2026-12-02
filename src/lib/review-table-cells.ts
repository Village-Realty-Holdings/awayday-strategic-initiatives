import type { ReportTableRow } from "@/lib/review-report";

// Cells of the Financials tables typed in on the review (Edit Mode). Like the
// chart points, they are presentation data: the text the reviewed report
// prints ("+5.7%", "−$1.8M") for a comparison this application holds no budget
// for, shown as written and never turned into a KpiObservation. Stored per
// review month under one Setting key; they apply to that month only.

export const tableCellsKey = (period: string) => `review.tableCells.${period}`;

export const TABLE_CELLS = ["monthActual", "monthVsBudget", "monthVsPriorYear", "ytdActual", "ytdVsBudget", "ytdVsPriorYear"] as const;
export type TableCell = (typeof TABLE_CELLS)[number];
export const isTableCell = (v: unknown): v is TableCell => TABLE_CELLS.includes(v as TableCell);
export const isActualCell = (cell: TableCell) => cell === "monthActual" || cell === "ytdActual";

/** A comparison's colour as the person judged it; null shows none. */
export const CELL_TONES = ["POSITIVE", "WARNING", "NEGATIVE"] as const;
export type CellTone = (typeof CELL_TONES)[number];
export const isCellTone = (v: unknown): v is CellTone => CELL_TONES.includes(v as CellTone);

export type StoredCell = { text: string; tone: CellTone | null; by: string; at: string };
/** section id → metric key → cell. */
export type TableCells = Record<string, Record<string, Partial<Record<TableCell, StoredCell>>>>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The stored cells; anything that doesn't read as one is left out. */
export function parseTableCells(text: string | null | undefined): TableCells {
  let raw: unknown = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    return {};
  }
  const out: TableCells = {};
  if (!isObject(raw)) return out;
  for (const [section, rows] of Object.entries(raw)) {
    if (!isObject(rows)) continue;
    for (const [metric, cells] of Object.entries(rows)) {
      if (!isObject(cells)) continue;
      for (const [cell, c] of Object.entries(cells)) {
        if (!isTableCell(cell) || !isObject(c) || typeof c.text !== "string" || !c.text) continue;
        ((out[section] ??= {})[metric] ??= {})[cell] = { text: c.text, tone: isCellTone(c.tone) ? c.tone : null, by: String(c.by ?? ""), at: String(c.at ?? "") };
      }
    }
  }
  return out;
}

/**
 * A row with its typed cells in place of the loaded ones. A typed actual takes
 * the comparisons calculated from the loaded actual off, unless they are typed
 * too: they would no longer be the difference the table shows.
 */
export function applyTypedCells(row: ReportTableRow, typed: Partial<Record<TableCell, StoredCell>> | undefined): ReportTableRow {
  if (!typed) return row;
  const out = { ...row };
  for (const cell of TABLE_CELLS) {
    const t = typed[cell];
    const actual: TableCell = cell.startsWith("month") ? "monthActual" : "ytdActual";
    if (t) out[cell] = { display: t.text, value: null, typed: { by: t.by, tone: t.tone, loaded: row[cell].display } };
    else if (!isActualCell(cell) && typed[actual]) out[cell] = { display: null, value: null };
  }
  return out;
}
