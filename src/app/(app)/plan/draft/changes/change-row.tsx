import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import { MAX_CHANGES_PER_CALL } from "@/lib/plan-draft-load";
import { filterQuery, fullValue, SOURCE_LABEL, stateOf, type ChangeList, type Filters, type Row } from "@/lib/plan-draft-list";
import { redoAction, undoAction } from "../actions";
import { showValue } from "../show-value";

// One change of the plan draft, as the Changes tab and Edit Mode's History and changes list it.

const TZ = "UTC";
export const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
const when = (d: Date) => `${day(d)}, ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ })} UTC`;
export const some = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

function sourceText(r: Row): string {
  if (r.source === "DECK") return r.deckSlide ? `Deck · slide ${r.deckSlide}` : "Deck";
  if (r.source === "RESTORE") return r.restoredFrom ? `Restore v${r.restoredFrom.number}` : "Restore";
  return SOURCE_LABEL[r.source as keyof typeof SOURCE_LABEL] ?? r.source;
}

export const Hidden = ({ values }: { values: Record<string, string> }) => Object.entries(values).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);

export function ChangeRow({ row, label, actions, basis, hidden, f }: ChangeList["rows"][number] & { hidden: Record<string, string>; f: Filters }) {
  const state = stateOf(row);
  const short = [showValue(row.before), showValue(row.after)];
  const full = [fullValue(row.before, 8000, row.field), fullValue(row.after, 8000, row.field)];
  const ask = (extra: string) => `/plan/draft/changes${filterQuery(f) ? `${filterQuery(f)}&` : "?"}${extra}`;
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-4" data-change={row.seq} data-state={state}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="tabular text-xs text-ink-faint">{row.seq}</span>
        <span className="text-sm font-medium text-ink">{[label.pillar, label.subject, label.field].filter(Boolean).join(" › ")}</span>
        <Badge variant="secondary" className="rounded px-1.5 text-micro font-semibold">{sourceText(row)}</Badge>
        {row.aiInferred && <Badge variant="outline" className="rounded px-1.5 text-micro font-semibold">AI-inferred</Badge>}
        {state === "undone" && <Badge variant="outline" className="rounded px-1.5 text-micro font-semibold">Undone{row.undoneBy ? ` by ${row.undoneBy}` : ""}</Badge>}
        {state === "published" && <Badge variant="ok" className="rounded px-1.5 text-micro font-semibold">Published in version {row.release?.number ?? "—"}</Badge>}
      </div>
      <p className={`text-xs [overflow-wrap:anywhere] ${state === "undone" ? "text-ink-faint line-through" : "text-ink-muted"}`}>
        {short[0]} → <span className="text-ink">{short[1]}</span>
      </p>
      {(full[0] !== short[0] || full[1] !== short[1]) && (
        <details className="text-xs text-ink-muted">
          <summary className="cursor-pointer font-medium text-navy">Show in full</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {full.map((v, i) => (
              <div key={i} className="min-w-0">
                <p className="font-medium text-ink">{i === 0 ? "Before" : "After"}</p>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{v}</p>
              </div>
            ))}
          </div>
        </details>
      )}
      {row.note && <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{row.note}</p>}
      {basis && <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">Basis: {basis}</p>}
      <div className="flex flex-wrap items-center gap-3 text-note text-ink-faint">
        <span>{when(row.createdAt)}{row.createdBy ? ` · ${row.createdBy}` : ""}</span>
        {actions.undo === "free" && (
          <form action={undoAction}>
            <Hidden values={{ ...hidden, change: row.id }} />
            <SubmitButton size="xs" variant="outline">Undo{actions.undoCount > 1 ? ` (${some(actions.undoCount)})` : ""}</SubmitButton>
          </form>
        )}
        {actions.undo === "cascade" && (
          <Button asChild size="xs" variant="outline">
            <Link href={ask(`undo=${encodeURIComponent(row.id)}`)}>Undo with later changes ({actions.undoCount})</Link>
          </Button>
        )}
        {actions.undo === "too-many" && <span>Undoing this takes {some(actions.undoCount)} with it, more than {MAX_CHANGES_PER_CALL} at once: step back instead.</span>}
        {actions.stepBack > 0 && (
          <Button asChild size="xs" variant="outline">
            <Link href={ask(`back=${row.seq}`)}>Step back to here ({actions.stepBack})</Link>
          </Button>
        )}
        {actions.redo && (
          <form action={redoAction}>
            <Hidden values={{ ...hidden, change: row.id }} />
            <SubmitButton size="xs" variant="outline">Redo{actions.redoCount > 1 ? ` (${some(actions.redoCount)})` : ""}</SubmitButton>
          </form>
        )}
      </div>
    </li>
  );
}
