"use client";

import { Clock, ListBullets } from "@/components/icons";
import { LinkTabs } from "@/components/shell/link-tabs";

/** The plan draft's tab bar (design §11). Deck proposals stay on the admins' deck review. */
export function DraftTabs() {
  return (
    <LinkTabs
      label="Plan draft"
      items={[
        { label: "Changes", href: "/plan/draft/changes", icon: ListBullets },
        { label: "Versions", href: "/plan/draft/versions", icon: Clock },
      ]}
    />
  );
}
