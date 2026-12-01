"use client";

import { useState, useTransition } from "react";
import { Check } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { acceptPriorityAction, acceptSingleSourceAction } from "@/app/(app)/resources/actions";
import type { PrioritySummary } from "@/lib/review-resources";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Bulk = "priority" | "single";

/**
 * What priority proposes for the month, with "Accept all from priority", and the
 * fields only one source states, which wait for "Use this" unless an admin takes
 * them all with "Accept all single-source values". Both confirm inline.
 */
export function PriorityBanner({ period, summary, published, onDone }: { period: string; summary: PrioritySummary; published: boolean; onDone: (message: string) => Promise<void> | void }) {
  const [confirm, setConfirm] = useState<Bulk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (summary.total === 0 && summary.reopened === 0 && summary.single === 0)
    return <p className="rounded-md border border-border bg-surface px-3 py-2 text-xs text-ink-muted">Priority has nothing to propose: the review already shows what the top source states for every field.</p>;

  const run = (bulk: Bulk) =>
    start(async () => {
      setConfirm(null);
      setError(null);
      const r = bulk === "priority" ? await acceptPriorityAction(period) : await acceptSingleSourceAction(period);
      if (!r.ok) setError(r.error);
      else await onDone(bulk === "priority" ? `Accepted ${plural(r.decided, "value")} from priority.` : `Accepted ${plural(r.decided, "single-source value")}.`);
    });
  const count = (bulk: Bulk) => (bulk === "priority" ? summary.total : summary.single);

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-gold/50 bg-gold/5 px-3 py-2.5">
      <p className="text-xs text-ink">
        Priority proposes <strong>{plural(summary.total, "value")}</strong>
        {summary.empty ? ` (${summary.empty} where the review has none)` : ""}.
        {summary.contested ? ` Sources disagree on ${summary.contested}; the top-ranked one wins.` : ""}
        {summary.single ? ` ${plural(summary.single, "field")} only one source states wait for "Use this".` : ""}
        {summary.reopened ? ` ${plural(summary.reopened, "decided field")} disagree with a newer source and need you.` : ""}
      </p>
      {published ? (
        <p className="text-micro text-ink-muted">The month is published. Unpublish it to accept values.</p>
      ) : summary.total > 0 || summary.single > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {confirm ? (
            <>
              <span className="text-xs text-ink">
                Accept {plural(count(confirm), confirm === "priority" ? "value" : "single-source value")}? Old values stay in the history.
              </span>
              <Button type="button" size="sm" disabled={pending} onClick={() => run(confirm)}>
                <Check size={12} aria-hidden /> Accept
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              {summary.total > 0 && (
                <Button type="button" size="sm" disabled={pending} onClick={() => setConfirm("priority")}>
                  Accept all from priority
                </Button>
              )}
              {summary.single > 0 && (
                <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setConfirm("single")}>
                  Accept all single-source values ({summary.single})
                </Button>
              )}
            </>
          )}
        </div>
      ) : null}
      {error && (
        <p role="alert" className="text-xs text-risk">
          {error}
        </p>
      )}
    </div>
  );
}
