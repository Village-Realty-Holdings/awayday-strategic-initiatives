import { ProgressBar } from "@/components/badges";
import type { ReviewSiMetric } from "@/lib/review-model";
import { ValueRagBadge } from "./status";

/** How many metrics a review card lists before pointing to the charter for the rest. */
export const CARD_METRICS = 3;

const pctText = (progress: number | null) => (progress == null ? "—" : `${Math.round(progress * 100)}%`);

/** The review card's metric lines: the first three, each with its bar, now and target. */
export function SiMetricLines({ metrics }: { metrics: ReviewSiMetric[] }) {
  const shown = metrics.slice(0, CARD_METRICS);
  const more = metrics.length - shown.length;
  return (
    <ul className="grid gap-2 rounded-md border border-border/70 bg-surface px-2.5 py-2 text-note" data-metric-lines>
      {shown.map((m) => (
        <li key={m.id} className="grid gap-0.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 font-medium text-ink">{m.name}</span>
            <ValueRagBadge rag={m.rag} />
            <span className="w-14 shrink-0">{m.progress != null && <ProgressBar value={m.progress} hideLabel />}</span>
          </div>
          <p className="tabular text-ink-muted">
            {m.own ? pctText(m.progress) : <>{pctText(m.progress)} · {m.latest ?? "no update"}</>}
            {m.target && <> · target {m.target}</>}
          </p>
        </li>
      ))}
      {more > 0 && <li className="text-ink-faint">+{more} more in the charter</li>}
    </ul>
  );
}

/** The summary's read-only Progress, Value, & KPIs table: the charter's rows without the controls. */
export function SiMetricTable({ metrics }: { metrics: ReviewSiMetric[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[34rem] text-xs">
        <thead>
          <tr className="border-b border-border text-left text-note text-ink-faint">
            <th scope="col" className="py-1.5 pr-3 font-medium">Metric</th>
            <th scope="col" className="w-28 py-1.5 pr-3 font-medium">Progress</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">Baseline</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">Now</th>
            <th scope="col" className="py-1.5 pr-3 text-right font-medium">Target</th>
            <th scope="col" className="py-1.5 text-right font-medium">Stretch</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {metrics.map((m) => (
            <tr key={m.id}>
              <td className="py-2 pr-3 text-ink">
                {m.name}
                {m.setsPct && <span className="block text-note text-ink-faint">Sets % complete</span>}
              </td>
              <td className="py-2 pr-3">{m.progress != null ? <ProgressBar value={m.progress} /> : <span className="text-ink-faint">—</span>}</td>
              <td className="tabular py-2 pr-3 text-right text-ink-muted">{m.baseline ?? "—"}</td>
              <td className="tabular py-2 pr-3 text-right font-semibold text-ink">{m.latest ?? "—"}</td>
              <td className="tabular py-2 pr-3 text-right text-ink-muted">{m.target ?? "—"}</td>
              <td className="tabular py-2 text-right text-ink-muted">{m.stretch ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
