"use client";

import { Suspense, useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronLeft } from "@/components/icons";
import { parseStack, readRaw, recordVisit, screenBefore, screenHref, subscribe } from "@/lib/last-screen";

function Recorder() {
  const path = usePathname();
  const query = useSearchParams().toString();
  useEffect(() => recordVisit(screenHref(path, query)), [path, query]);
  return null;
}

/** Remembers the screens visited in this tab, for BackLink. Renders nothing. */
export function ScreenRecorder() {
  return (
    <Suspense fallback={null}>
      <Recorder />
    </Suspense>
  );
}

/** Back to the last screen; `back` is where it goes when this tab has none. */
export function BackLink({ back, icon = false, className }: { back: { href: string; label: string }; icon?: boolean; className?: string }) {
  const path = usePathname();
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  const last = screenBefore(parseStack(raw), path);
  const href = last ?? back.href;
  const label = last && last.split(/[?#]/)[0] !== back.href ? "Back" : `Back to ${back.label}`;
  return (
    <Link href={href} className={className} {...(icon && { "aria-label": label, title: label })}>
      <ChevronLeft size={icon ? 16 : 14} aria-hidden />
      {!icon && <> {label}</>}
    </Link>
  );
}
