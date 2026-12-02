"use client";

import { Clock } from "@/components/icons";
import { LinkTabs } from "@/components/shell/link-tabs";

/** The plan draft's tab bar (design §11). Only Versions exists so far (P3). */
export function DraftTabs() {
  return <LinkTabs label="Plan draft" items={[{ label: "Versions", href: "/plan/draft/versions", icon: Clock }]} />;
}
