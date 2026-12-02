"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { Freshness } from "@/lib/plan-draft-list";

const EVERY_MS = 30_000;

export function freshnessText(f: Freshness): string {
  if (f.added === 0) return "The draft changed since you opened this list.";
  return `${f.added} new change${f.added === 1 ? "" : "s"}${f.by.length > 0 ? ` by ${f.by.join(", ")}` : ""}.`;
}

/** Says when the draft changed after this list was read ("3 new changes by Dana · Refresh"). Checks while the tab is in view. */
export function DraftFreshness({ revision, seq }: { revision: number; seq: number }) {
  const router = useRouter();
  const [fresh, setFresh] = useState<Freshness | null>(null);

  useEffect(() => {
    let stopped = false;
    const ctl = new AbortController();
    async function check() {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/plan-draft/revision?seq=${seq}`, { cache: "no-store", redirect: "error", signal: ctl.signal });
        if (!res.ok) return;
        const f = (await res.json()) as Freshness;
        if (!stopped) setFresh(f);
      } catch {
        // Offline or signed out: the next check tries again.
      }
    }
    const timer = setInterval(check, EVERY_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      ctl.abort();
      clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [seq]);

  const shown = fresh && fresh.revision !== revision ? fresh : null;
  return (
    <div role="status">
      {shown && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-navy/20 bg-navy/5 px-3.5 py-2.5 text-sm text-ink">
          <span>{freshnessText(shown)}</span>
          <Button type="button" size="xs" variant="secondary" onClick={() => router.refresh()}>
            Refresh
          </Button>
        </div>
      )}
    </div>
  );
}
