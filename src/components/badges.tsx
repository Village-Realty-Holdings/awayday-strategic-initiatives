"use client";

import type { InitiativeStatus, Quadrant } from "@/generated/prisma/client";
import { statusDisplay, QUADRANT_META } from "@/lib/initiatives";
import { Badge } from "@/components/ui/badge";
import { retiredLabel } from "@/lib/retirement";

export function StatusBadge({ status, className }: { status: InitiativeStatus | null; className?: string }) {
  const m = statusDisplay(status);
  return (
    <Badge variant={m.variant} className={className}>
      <span aria-hidden className="text-nano leading-none">{m.glyph}</span>
      {m.label}
    </Badge>
  );
}

/**
 * An SI whose retirement has taken effect. `on` is the effective day
 * (YYYY-MM-DD or a Date); the plain-text reason is the tooltip.
 */
export function RetiredBadge({ on, reason, className }: { on: string | Date; reason?: string | null; className?: string }) {
  const day = typeof on === "string" ? new Date(`${on}T00:00:00.000Z`) : on;
  return (
    <Badge variant="outline" data-retired={day.toISOString().slice(0, 10)} title={reason ?? undefined} className={className}>
      {retiredLabel(day)}
    </Badge>
  );
}

export function QuadrantBadge({ quadrant }: { quadrant: Quadrant }) {
  const m = QUADRANT_META[quadrant];
  return (
    <Badge variant="custom" title={m.hint} className={`${m.bg} ${m.fg}`}>
      {m.label}
    </Badge>
  );
}

// Thin horizontal progress bar with tabular % label.
export function ProgressBar({ value, hideLabel = false }: { value: number; hideLabel?: boolean }) {
  const pct = Math.round(value * 100); // can exceed 100 (e.g. 125% of target)
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="presentation">
        <div
          className="h-full rounded-full bg-navy transition-[width] duration-500"
          style={{ width: `${Math.min(100, pct)}%`, transitionTimingFunction: "var(--ease-out-quint)" }}
        />
      </div>
      {!hideLabel && <span className="tabular w-9 shrink-0 text-right text-xs text-ink-muted">{pct}%</span>}
    </div>
  );
}
