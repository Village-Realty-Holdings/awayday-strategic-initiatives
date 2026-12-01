// The stored review for a month as one Markdown document (the "current review"
// view, its .md download and the diff against each source), and a bounded line
// diff. Pure. Values are plain text from the database; Markdown characters in
// them are escaped so the document reads as data.

export type ReviewDocInput = {
  period: string;
  details: { preparedBy: string | null; dataAsOf: string | null; meetingDate: string | null };
  sections: { scope: string; heading: string; status: string | null; items: { headline: string; body: string | null; tone: string | null }[]; citations: string[] }[];
  figures: { group: string; label: string; column: string; population: string; value: string; source: string | null }[];
};

const esc = (s: string) => s.replace(/([\\`*_[\]<>|])/g, "\\$1");

export function reviewMarkdown(doc: ReviewDocInput): string {
  const out: string[] = [`# Review ${doc.period} (current)`, ""];
  const d = doc.details;
  out.push(`Prepared by: ${esc(d.preparedBy ?? "—")} · Data as of: ${d.dataAsOf ?? "—"} · Meeting: ${d.meetingDate ?? "—"}`, "");
  for (const s of doc.sections) {
    out.push(`## ${esc(s.heading)}`);
    if (s.status) out.push(`Status: **${esc(s.status)}**`);
    if (s.citations.length) out.push(`Sources: ${s.citations.join(", ")}`);
    out.push("");
    for (const i of s.items) out.push(`- ${i.tone ? `[${esc(i.tone)}] ` : ""}**${esc(i.headline)}**${i.body ? ` ${esc(i.body)}` : ""}`);
    if (s.items.length) out.push("");
  }
  const groups = new Map<string, ReviewDocInput["figures"]>();
  for (const f of doc.figures) groups.set(f.group, [...(groups.get(f.group) ?? []), f]);
  if (groups.size) out.push("## Figures", "");
  for (const [group, figures] of groups) {
    out.push(`### ${esc(group)}`, "", "| Measure | Column | Population | Value | Loaded from |", "| --- | --- | --- | --- | --- |");
    for (const f of figures) out.push(`| ${esc(f.label)} | ${esc(f.column)} | ${esc(f.population)} | **${esc(f.value)}** | ${esc(f.source ?? "—")} |`);
    out.push("");
  }
  return out.join("\n").trim() + "\n";
}

export type DiffLine = { kind: "same" | "added" | "removed" | "changed"; a: string | null; b: string | null };

export const DIFF_MAX_LINES = 2500;

/** Line diff of a → b (LCS); a removed line followed by an added one is shown as changed. Longer inputs are cut at DIFF_MAX_LINES. */
export function lineDiff(aText: string, bText: string): { lines: DiffLine[]; truncated: boolean } {
  const a0 = aText.split("\n");
  const b0 = bText.split("\n");
  const truncated = a0.length > DIFF_MAX_LINES || b0.length > DIFF_MAX_LINES;
  const a = a0.slice(0, DIFF_MAX_LINES);
  const b = b0.slice(0, DIFF_MAX_LINES);
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const raw: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) raw.push({ kind: "same", a: a[i++], b: b[j++] });
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) raw.push({ kind: "removed", a: a[i++], b: null });
    else raw.push({ kind: "added", a: null, b: b[j++] });
  }
  while (i < n) raw.push({ kind: "removed", a: a[i++], b: null });
  while (j < m) raw.push({ kind: "added", a: null, b: b[j++] });
  const lines: DiffLine[] = [];
  for (let k = 0; k < raw.length; k++) {
    if (raw[k].kind === "removed" && raw[k + 1]?.kind === "added") {
      lines.push({ kind: "changed", a: raw[k].a, b: raw[k + 1].b });
      k++;
    } else lines.push(raw[k]);
  }
  return { lines, truncated };
}

/** The diff as Markdown (a unified-style code block), for the .md download. */
export function diffMarkdown(title: string, diff: { lines: DiffLine[]; truncated: boolean }): string {
  const body = diff.lines
    .flatMap((l) => (l.kind === "same" ? [`  ${l.a}`] : l.kind === "removed" ? [`- ${l.a}`] : l.kind === "added" ? [`+ ${l.b}`] : [`- ${l.a}`, `+ ${l.b}`]))
    .join("\n")
    .replace(/```/g, "'''");
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const l of diff.lines) if (l.kind !== "same") counts[l.kind] += 1;
  return `# ${title}\n\n${counts.added} added · ${counts.removed} removed · ${counts.changed} changed${diff.truncated ? ` · cut at ${DIFF_MAX_LINES} lines` : ""}\n\n\`\`\`diff\n${body}\n\`\`\`\n`;
}
