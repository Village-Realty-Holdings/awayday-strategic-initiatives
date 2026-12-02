import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { ComparisonCell, ExecCard, ReportTableRow } from "@/lib/review-report";
import type { ReportSection } from "@/lib/review-report-data";
import { deltaTone, resolveDirection, type StatusTone } from "@/lib/kpi-status";

// Presentation only: every number shown here was shaped from KpiObservation by
// review-report.ts. Missing values render "—" rather than a guess.

/**
 * The stored tone of a reviewed comparison line as text colour. Green and red
 * mean better and worse as the reviewer judged them, never "the number is
 * positive": a positive EBITDA can still be under budget.
 */
const REVIEWED_TONE_CLASS: Record<"POSITIVE" | "WARNING" | "NEGATIVE" | "NEUTRAL", string> = {
  POSITIVE: "text-ok",
  WARNING: "text-warn",
  NEGATIVE: "text-risk",
  NEUTRAL: "text-ink-muted",
};

const TONE_CLASS: Record<StatusTone, string> = {
  good: "text-ok",
  warn: "text-warn",
  crit: "text-risk",
  neutral: "text-ink-muted",
};

function Cell({
  value,
  against,
  delta,
  directionSource,
  higherIsBetter,
  typed,
}: {
  value: string | null;
  against?: number | null;
  delta?: number | null;
  /** The metric name a delta's direction is read from; omit for plain actuals. */
  directionSource?: string;
  /** Direction declared by an approved mapping; preferred over the name. */
  higherIsBetter?: boolean | null;
  /** Typed in on the review: shown as written, in the colour the person gave it. */
  typed?: ComparisonCell["typed"];
}) {
  if (typed && value !== null) {
    // Shown as the reviewed report prints it, with no mark; who typed it is in
    // the hover text and in Edit mode.
    return (
      <span className={`tabular ${typed.tone ? REVIEWED_TONE_CLASS[typed.tone] : ""}`} title={`Entered by ${typed.by}${typed.loaded ? `; loaded ${typed.loaded}` : ""}`} data-tone={typed.tone?.toLowerCase()} data-typed>
        {value}
      </span>
    );
  }
  if (value === null) return <span className="text-ink-faint">—</span>;
  // A delta is only coloured once its direction is known; a plain actual never
  // is. Nothing is inferred from the sign of a number alone.
  const tone =
    delta == null || (!directionSource && higherIsBetter == null)
      ? null
      : deltaTone(delta, resolveDirection(higherIsBetter, directionSource), against);
  return (
    <span
      className={`tabular ${tone ? TONE_CLASS[tone] : ""}`}
      title={against != null ? `compared with ${against.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : undefined}
      data-tone={tone ?? undefined}
    >
      {value}
    </span>
  );
}

type Entry = { kind: "group"; id: string; label: string } | { kind: "row"; row: ReportTableRow };

/** The month as the reviewed report heads its columns: "Oct". */
export function monthAbbrev(monthName: string): string {
  return monthName.slice(0, 3);
}

/**
 * The footnote under the P&L, as the reviewed report words it. The second
 * sentence is said only when the month's Adj. EBITDA variance really is in
 * dollars, so it can never describe a table that shows percentages.
 */
export function pnlFootnote(rows: readonly ReportTableRow[], monthName: string): string {
  const ebitda = rows.find((row) => row.label === "Adj. EBITDA");
  const inDollars = [ebitda?.monthVsBudget.display, ebitda?.monthVsPriorYear.display].some((text) => text?.includes("$"));
  return [
    "Variances are signed so that a minus is worse for profit.",
    inDollars ? `${monthName} Adj. EBITDA variances are shown in dollars because the base is close to zero.` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The reviewed report's two financial tables. The P&L ("pnl") shows each
 * line's actual and its variances against budget and prior year; the KPI table
 * ("kpi") shows the actual beside the budget and PY values themselves. Both
 * show the month, then year to date.
 *
 * The first column is sticky (see `.report-table`), so a wide table scrolls
 * without losing the line being read, and every variance is coloured only when
 * the metric's direction is known.
 */
export function ComparisonTable({
  rows,
  monthName,
  groups,
  caption,
  variant = "pnl",
}: {
  rows?: ReportTableRow[];
  monthName: string;
  groups?: { id: string; label: string; rows: ReportTableRow[] }[];
  /** Screen-reader description of the table. */
  caption?: string;
  variant?: "pnl" | "kpi";
}) {
  const entries: Entry[] = groups
    ? groups.flatMap((group) => [
        { kind: "group" as const, id: group.id, label: group.label },
        ...group.rows.map((row) => ({ kind: "row" as const, row })),
      ])
    : (rows ?? []).map((row) => ({ kind: "row" as const, row }));

  const month = monthAbbrev(monthName);
  const heads =
    variant === "kpi"
      ? ["KPI", month, "Budget", "PY", "YTD", "Budget", "PY"]
      : ["Line", month, "vs bud", "vs PY", "YTD", "vs bud", "vs PY"];
  const shownRows = entries.flatMap((entry) => (entry.kind === "row" ? [entry.row] : []));
  const borrowed = shownRows.some((row) => row.borrowedFrom);

  return (
    <div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="report-table w-full min-w-[44rem] border-collapse text-xs">
          {caption && <caption className="sr-only">{caption}</caption>}
          <thead>
            <tr className="border-b border-border text-ink-faint">
              {heads.map((label, index) => (
                <th
                  key={`${index}-${label}`}
                  scope="col"
                  className={`px-3 py-1.5 font-semibold uppercase tracking-eyebrow text-micro ${index === 0 ? "text-left" : "text-right"} ${index === 1 || index === 4 ? "border-l border-border" : ""}`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) =>
              entry.kind === "group" ? (
                <tr key={`group-${entry.id}`} className="bg-surface-2">
                  <th scope="rowgroup" colSpan={7} className="px-3 py-1.5 text-left text-micro font-semibold uppercase tracking-eyebrow text-ink-faint">
                    {entry.label}
                  </th>
                </tr>
              ) : (
                <tr key={entry.row.id} className={`border-t border-border/70 ${entry.row.emphasis ? "font-semibold text-ink" : "text-ink-muted"}`}>
                  <th scope="row" className="whitespace-normal px-3 py-1.5 text-left font-medium text-ink">
                    {entry.row.label}
                  </th>
                  {variant === "kpi" ? (
                    <>
                      {(["monthActual", "monthBudget", "monthPriorYear", "ytdActual", "ytdBudget", "ytdPriorYear"] as const).map((key, index) => (
                        <td key={key} className={`px-3 py-1.5 text-right ${index % 3 === 0 ? "border-l border-border" : ""}`}>
                          <Cell value={entry.row[key].display} typed={entry.row[key].typed} />
                        </td>
                      ))}
                    </>
                  ) : (
                    <>
                  <td className="border-l border-border px-3 py-1.5 text-right">
                    <Cell value={entry.row.monthActual.display} typed={entry.row.monthActual.typed} />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Cell
                      value={entry.row.monthVsBudget.display}
                      typed={entry.row.monthVsBudget.typed}
                      against={entry.row.monthVsBudget.against}
                      delta={entry.row.monthVsBudget.value}
                      directionSource={entry.row.directionKey}
                      higherIsBetter={entry.row.higherIsBetter}
                    />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Cell
                      value={entry.row.monthVsPriorYear.display}
                      typed={entry.row.monthVsPriorYear.typed}
                      against={entry.row.monthVsPriorYear.against}
                      delta={entry.row.monthVsPriorYear.value}
                      directionSource={entry.row.directionKey}
                      higherIsBetter={entry.row.higherIsBetter}
                    />
                  </td>
                  <td className="border-l border-border px-3 py-1.5 text-right">
                    <Cell value={entry.row.ytdActual.display} typed={entry.row.ytdActual.typed} />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Cell
                      value={entry.row.ytdVsBudget.display}
                      typed={entry.row.ytdVsBudget.typed}
                      against={entry.row.ytdVsBudget.against}
                      delta={entry.row.ytdVsBudget.value}
                      directionSource={entry.row.directionKey}
                      higherIsBetter={entry.row.higherIsBetter}
                    />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <Cell
                      value={entry.row.ytdVsPriorYear.display}
                      typed={entry.row.ytdVsPriorYear.typed}
                      against={entry.row.ytdVsPriorYear.against}
                      delta={entry.row.ytdVsPriorYear.value}
                      directionSource={entry.row.directionKey}
                      higherIsBetter={entry.row.higherIsBetter}
                    />
                  </td>
                    </>
                  )}
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-note text-ink-faint">
        {variant === "pnl"
          ? `${pnlFootnote(shownRows, monthName)}${borrowed ? " The margin and support lines are the reviewed report's reported figures." : ""} “—” means the value is not loaded.`
          : "Budget and PY are the reported comparison values, not differences. “—” means the value is not loaded."}
      </p>
    </div>
  );
}

/** The four headline cards the reviewed report opens with. */
export function ExecSummary({ cards, monthName }: { cards: ExecCard[]; monthName: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        // An approved mapping's declared direction wins over the card's name.
        const reading = resolveDirection(card.higherIsBetter, card.metricName ?? card.title);
        const tone = card.value ? deltaTone(card.delta.value, reading, card.delta.against) : null;
        return (
          <Card key={card.id} className="gap-1.5 p-4" data-exec-card={card.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <p className="text-note font-semibold uppercase tracking-eyebrow text-ink-faint">{card.title}</p>
              <Badge variant={card.metricName ? "secondary" : "outline"}>{card.scopeLabel}</Badge>
            </div>
            {card.value ? (
              <>
                <p className="tabular text-3xl font-semibold leading-none tracking-tight text-ink">{card.value}</p>
                {/* The reviewed report's own comparison, line by line, with the
                    colour the reviewer gave each line. It is presentation data, so
                    it can quote a budget this application does not hold without
                    inventing one. */}
                {card.reviewed && card.reviewed.lines.length > 0 ? (
                  <p
                    className="text-xs leading-5 text-ink-muted"
                    data-exec-comparison={card.id}
                    title={card.reviewed.sourceDocumentName ? `Reviewed comparison from ${card.reviewed.sourceDocumentName}` : undefined}
                  >
                    {card.reviewed.lines.map((line, index) => (
                      <span key={`${line.text}-${index}`}>
                        {index > 0 && <span aria-hidden> · </span>}
                        <span className={`font-medium ${REVIEWED_TONE_CLASS[line.tone ?? "NEUTRAL"]}`} data-tone={(line.tone ?? "NEUTRAL").toLowerCase()}>
                          {line.text}
                        </span>
                      </span>
                    ))}
                  </p>
                ) : (
                  <>
                    {/* No reviewed statement for this month: show the comparison the
                        application can calculate, and say plainly when it has none.
                        The exact missing identities live in Admin > Review data
                        quality, not on the executive page. */}
                    {card.delta.display && (
                      <p className="text-xs leading-5 text-ink-muted">
                        <span className={`tabular font-medium ${tone ? TONE_CLASS[tone] : ""}`} data-tone={tone ?? undefined}>
                          {card.delta.display}
                        </span>{" "}
                        {card.deltaLabel}
                      </p>
                    )}
                    {!card.delta.display && (
                      <p className="text-xs leading-5 text-ink-muted" data-exec-comparison-missing={card.id}>
                        No comparison recorded for this month.
                      </p>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <p className="tabular text-3xl font-semibold leading-none tracking-tight text-ink-faint">—</p>
                <p className="text-xs leading-5 text-ink-muted">No observation for this identity. Expected: {card.expected}.</p>
              </>
            )}
            <p className="text-note leading-4 text-ink-faint">
              {/* The basis and the review month, each stated once: an LTM card is
                  read "as at October", a monthly card is already the month. */}
              {card.basisLabel}
              {card.metricName ? ` · ${card.metricName}` : ""}
              {card.basisLabel === "Month" ? "" : card.basisLabel === "LTM" ? `, as at ${monthName}` : ` · ${monthName}`}
            </p>
          </Card>
        );
      })}
    </div>
  );
}

/** One population's table: Base Business as a P&L, other populations as metric families. */
export function ReportSectionTable({ section, monthName }: { section: ReportSection; monthName: string }) {
  if (section.kind === "base-business") {
    return <ComparisonTable rows={section.rows} monthName={monthName} caption={`${section.scopeLabel} profit and loss`} />;
  }
  return <ComparisonTable groups={section.groups} monthName={monthName} caption={`${section.scopeLabel} operating metrics`} variant="kpi" />;
}

/** A labelled frame for each population, so scope is never implied. */
export function PopulationCard({
  title,
  scopeLabel,
  description,
  children,
}: {
  title: string;
  scopeLabel: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card className="mt-4 gap-0 p-5">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-ink">{title}</h3>
        <Badge variant="secondary">{scopeLabel}</Badge>
      </div>
      <p className="mb-3 text-note text-ink-faint">{description}</p>
      {children}
    </Card>
  );
}
