import { literalBlank } from "@/lib/plan-draft-list";

/** A value in a preview, on one short line: blank as "(blank)", rows as a count, long text cut. */
export function showValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "(blank)";
  if (Array.isArray(value)) return `${value.length} row${value.length === 1 ? "" : "s"}`;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const flat = literalBlank(text.replace(/\s+/g, " ").trim());
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}
