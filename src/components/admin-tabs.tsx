"use client";

import { Database, KeyRound, Layers, LineChart, SlidersHorizontal, Target, Users, CalendarCheck, Compass, FileSlides } from "@/components/icons";
import { LinkTabs, type LinkTab } from "@/components/shell/link-tabs";

const TABS: LinkTab[] = [
  { label: "People & access", href: "/admin/people", icon: Users },
  { label: "Groups", href: "/admin/groups", icon: Layers },
  { label: "Data sources", href: "/admin/data-sources", icon: Database },
  { label: "Measure mappings", href: "/admin/measure-mappings", icon: SlidersHorizontal },
  { label: "Review data quality", href: "/admin/review-data-quality", icon: LineChart },
  { label: "Review brief", href: "/admin/review-brief", icon: CalendarCheck },
  { label: "Charter decks", href: "/admin/decks", icon: FileSlides },
  { label: "Initiatives", href: "/admin/initiatives", icon: Target },
  { label: "Plan versions", href: "/admin/plans", icon: CalendarCheck },
  { label: "Strategy reference", href: "/admin/reference", icon: Compass },
  { label: "AI telemetry", href: "/admin/ai-telemetry", icon: LineChart },
  { label: "Connected apps", href: "/admin/connected-apps", icon: KeyRound },
];

export function AdminTabs() {
  return <LinkTabs items={TABS} label="Admin sections" />;
}
