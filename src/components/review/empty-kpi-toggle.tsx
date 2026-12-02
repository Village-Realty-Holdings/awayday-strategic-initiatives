"use client";

import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

// Remembered per browser only: it changes what this reader sees, nothing stored.
const KEY = "review.hideEmptyKpis";
const listeners = new Set<() => void>();
// Used when the browser refuses storage, so the button still works for the visit.
let fallback = false;

function read(): boolean {
  try {
    const stored = window.localStorage.getItem(KEY);
    return stored === null ? fallback : stored === "1";
  } catch {
    return fallback;
  }
}

function write(hide: boolean) {
  fallback = hide;
  try {
    window.localStorage.setItem(KEY, hide ? "1" : "0");
  } catch {
    // Storage refused: the fallback above holds for this visit.
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/**
 * Hides the KPIs with no value on this page. The rows carry `data-empty-kpi`;
 * globals.css hides them while this button is pressed, except in Edit mode,
 * where an empty measure is exactly what someone may want to fill.
 */
export function EmptyKpiToggle() {
  const hidden = useSyncExternalStore(subscribe, read, () => false);
  return (
    <Button type="button" variant={hidden ? "default" : "secondary"} size="sm" aria-pressed={hidden} data-empty-kpi-toggle="" onClick={() => write(!hidden)}>
      Hide empty KPIs
    </Button>
  );
}
