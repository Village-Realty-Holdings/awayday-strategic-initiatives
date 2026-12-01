"use client";

import { useEffect, useRef } from "react";

// The page scrolls inside the content panel (.app-inset), not the window, so a
// wheel or trackpad scroll over the sidebar had nothing to move: the browser
// rubber-banded the whole frame instead. This sends such a scroll to the
// content panel, unless something in the sidebar (the nav list on a short
// window) can still scroll that way itself.

/** Pixels for one wheel event, whatever unit the device reports it in. */
export function wheelPixels(e: Pick<WheelEvent, "deltaY" | "deltaMode">, pageHeight: number): number {
  if (e.deltaMode === 1) return e.deltaY * 16; // lines
  if (e.deltaMode === 2) return e.deltaY * pageHeight; // pages
  return e.deltaY;
}

/** Whether `el` or an ancestor up to `stop` can still scroll by `dy`. */
export function canScrollWithin(el: Element | null, stop: Element, dy: number): boolean {
  for (let node = el as HTMLElement | null; node && node !== stop.parentElement; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (dy < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
  }
  return false;
}

export function SidebarWheel() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const aside = marker.current?.parentElement;
    if (!aside) return;
    const onWheel = (e: WheelEvent) => {
      // Pinch-zoom and horizontal scrolls keep their default behaviour.
      if (e.ctrlKey || e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const panel = document.querySelector<HTMLElement>(".app-inset");
      if (!panel) return;
      const dy = wheelPixels(e, panel.clientHeight);
      if (canScrollWithin(e.target as Element, aside, dy)) return;
      e.preventDefault();
      panel.scrollBy({ top: dy, behavior: "instant" });
    };
    aside.addEventListener("wheel", onWheel, { passive: false });
    return () => aside.removeEventListener("wheel", onWheel);
  }, []);
  return <span ref={marker} hidden />;
}
