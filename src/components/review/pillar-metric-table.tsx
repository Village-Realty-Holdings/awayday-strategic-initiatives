import type { ComparisonCell, PillarScorecard, ScorecardColumns, ScorecardRow } from "@/lib/review-report";
import { scorecardStatusReasonLabel } from "@/lib/review-report";
import type { KpiStatus } from "@/lib/kpi-status";
import { KpiStatusBadge } from "./kpi-status-badge";

const STATUS: Record<Exclude<ScorecardRow["status"], "no_data">, KpiStatus> = {
  ahead: "ahead",
  on_track: "on_track",
  behind: "behind",
};

type Column = {
  key: keyof ScorecardColumns;
  header: (monthName: string) => string;
  align: "right" | "left";
};

// The reviewed report's column order. A column shows only when at least one row
// in the pillar has a value in it, so a pillar with no budgets loaded does not
// carry an empty budget column.
const VALUE_KEYS = ["month", "ytd", "ltm"] as const;

const COLUMNS: Column[] = [
  { key: "month", header: (month) => month, align: "right" },
  { key: "monthBudget", header: (month) => `${month} budget`, align: "right" },
  { key: "monthPriorYear", header: (month) => `${month} PY`, align: "right" },
  { key: "ytd", header: () => "YTD", align: "right" },
  { key: "ytdBudget", header: () => "YTD budget", align: "right" },
  { key: "ytdPriorYear", header: () => "YTD PY", align: "right" },
  { key: "ltm", header: () => "TTM", align: "right" },
  { key: "goal2026", header: () => "2026 goal", align: "left" },
  { key: "fy27", header: () => "FY27", align: "left" },
  { key: "otherTarget", header: () => "Target", align: "left" },
];

function cellText(value: ComparisonCell | string | null): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value : value.display;
}

function Status({ row }: { row: ScorecardRow }) {
  if (row.status !== "no_data") return <KpiStatusBadge status={STATUS[row.status]} label={row.approvedLabel ?? undefined} />;
  return (
    <span className="text-note text-ink-faint" data-status-reason={row.statusReason}>
      {scorecardStatusReasonLabel(row.statusReason)}
    </span>
  );
}

/**
 * A pillar's figures as the reviewed report lays them out: one always-open
 * table, a row per metric, columns by period. Every value comes from the same
 * scorecard the default layout uses; expected lines with no definition are
 * named under the table rather than shown as rows of dashes.
 */
export function PillarMetricTable({ scorecard, monthName }: { scorecard: PillarScorecard | undefined; monthName: string }) {
  if (!scorecard || scorecard.rows.length === 0) return null;
  const rows = scorecard.rows.filter((row) => !row.expectedOnly && row.columns);
  const missing = scorecard.rows.filter((row) => row.expectedOnly).map((row) => row.label);
  const columns = COLUMNS.filter((column) => rows.some((row) => cellText(row.columns?.[column.key] ?? null)));
  const multipleScopes = scorecard.scopeLabels.length > 1;

  return (
    <div className="mt-4" data-pillar-metric-table>
      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-xs">
            <caption className="sr-only">Pillar metrics, {monthName} review</caption>
            <thead>
              <tr className="border-b border-border text-ink-faint">
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  Metric
                </th>
                {columns.map((column) => (
                  <th key={column.key} scope="col" className={`px-2 py-1.5 font-medium ${column.align === "right" ? "text-right" : "text-left"}`}>
                    {column.header(monthName)}
                  </th>
                ))}
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-empty-kpi={VALUE_KEYS.some((key) => cellText(row.columns?.[key] ?? null)) ? undefined : ""} className="border-t border-border/60 text-ink-muted">
                  <th scope="row" className="whitespace-normal px-2 py-1.5 text-left font-medium text-ink">
                    {row.label}
                    {multipleScopes && row.scopeLabel && <span className="block text-note font-normal text-ink-faint">{row.scopeLabel}</span>}
                  </th>
                  {columns.map((column) => {
                    const text = cellText(row.columns?.[column.key] ?? null);
                    return (
                      <td
                        key={column.key}
                        data-column={column.key}
                        className={`px-2 py-1.5 ${column.align === "right" ? "tabular text-right" : "text-left"}`}
                      >
                        {text ?? <span className="text-ink-faint">—</span>}
                      </td>
                    );
                  })}
                  <td className="px-2 py-1.5 text-left">
                    <Status row={row} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-ink-faint">No measures are linked to this area yet.</p>
      )}
      {(missing.length > 0 || rows.length > 0) && (
        <p className="mt-2 text-note text-ink-faint">
          {multipleScopes ? `Populations: ${scorecard.scopeLabels.join(", ")}. ` : ""}
          Each row&apos;s figures come from one population. Goal columns repeat what the measure&apos;s target text states.
          {missing.length > 0 && <span data-empty-kpi="">{` Expected but not set up yet: ${missing.join(", ")}.`}</span>}
        </p>
      )}
    </div>
  );
}
