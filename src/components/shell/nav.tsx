"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Inbox, Layers, CalendarDays, FileText, Resources, type AppIcon } from "@/components/icons";

/** Text and active-state classes shared by sidebar nav and footer links. */
export function navLinkState(active: boolean) {
  return cn(
    "text-sm transition-colors",
    active ? "bg-navy/10 font-medium text-navy-deep" : "text-ink-muted hover:bg-surface-2 hover:text-ink",
  );
}

type Item = { label: string; href: string; icon: AppIcon; ai?: boolean; admin?: boolean; draft?: boolean };

const NAV: Item[] = [
  { label: "Strategy Review", href: "/", icon: LayoutDashboard },
  { label: "Inbox", href: "/inbox", icon: Inbox },
  { label: "Below the line", href: "/below-the-line", icon: Layers },
  { label: "Timeline", href: "/timeline", icon: CalendarDays },
  // Only while the `plan.draft` setting is on.
  { label: "Plan draft", href: "/plan/draft", icon: FileText, draft: true },
  // The documents the review draws on, ranked; admin work.
  { label: "Resources", href: "/resources", icon: Resources, admin: true },
];

export function SidebarNav({ ai = false, admin = false, draft = false }: { ai?: boolean; admin?: boolean; draft?: boolean } = {}) {
  const pathname = usePathname();
  const items = NAV.filter((item) => (ai || !item.ai) && (admin || !item.admin) && (draft || !item.draft));
  // Longest matching href wins so nested routes (/initiatives/new) highlight
  // only the most specific item, not every prefix.
  const activeHref = items.map((i) => i.href)
    .filter((h) => (h === "/" ? pathname === "/" : pathname === h || pathname.startsWith(h + "/")))
    .sort((a, b) => b.length - a.length)[0];
  return (
    <nav className="flex flex-col gap-1">
      <p className="px-3 pb-5 text-sm font-semibold tracking-tight text-ink">Strategic Initiatives</p>
      {items.map((item) => {
        const active = item.href === activeHref;
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn("flex items-center gap-2.5 rounded-md px-3 py-2", navLinkState(active))}
          >
            <Icon size={16} strokeWidth={1.75} aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
