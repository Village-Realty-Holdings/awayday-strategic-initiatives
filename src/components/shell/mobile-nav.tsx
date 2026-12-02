"use client";

import { useState } from "react";
import { Menu } from "@/components/icons";
import { SidebarNav } from "@/components/shell/nav";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/**
 * Narrow-screen navigation.
 *
 * The shell's sidebar is a fixed 240px column, which on a phone leaves almost no
 * room for the page: at 390px the content column was 150px wide and the top bar
 * overflowed. Below `md` the sidebar is hidden and this button opens the same
 * navigation in a left sheet, so every page (and the account menu in the top
 * bar) stays reachable at phone widths.
 *
 * It is the same SidebarNav as the sidebar, so there is one source of navigation
 * truth. Settings, Admin and sign out are in the account menu at every width.
 */
export function MobileNav({ ai = false, admin = false, draft = false }: { ai?: boolean; admin?: boolean; draft?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          className="mobile-nav__trigger grid place-items-center md:hidden"
          aria-label="Open navigation"
          title="Navigation"
        >
          <Menu size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </SheetTrigger>
      <SheetContent side="left" className="w-64 max-w-[80vw] p-0">
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <div className="flex min-h-0 flex-1 flex-col">
          {/* A tap on a link goes there and closes the sheet: it would otherwise stay open over the new page. */}
          <div
            className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
            onClickCapture={(e) => {
              if ((e.target as HTMLElement).closest("a")) setOpen(false);
            }}
          >
            <SidebarNav ai={ai} admin={admin} draft={draft} />
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
