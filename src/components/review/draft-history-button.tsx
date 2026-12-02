"use client";

import type { ReactNode } from "react";
import { Clock } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/** Edit Mode's History and changes: the plan draft's lists in a panel over the review. */
export function DraftHistoryButton({ children }: { children: ReactNode }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="secondary" size="sm">
          <Clock size={13} aria-hidden /> History and changes
        </Button>
      </SheetTrigger>
      <SheetContent className="max-w-2xl">
        <SheetHeader>
          <SheetTitle>History and changes</SheetTitle>
          <SheetDescription>The plan draft: nothing in it is live until an admin publishes it.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
