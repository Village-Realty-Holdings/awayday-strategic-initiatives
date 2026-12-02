import Image from "next/image";
import { SidebarNav } from "@/components/shell/nav";
import { SidebarWheel } from "@/components/shell/sidebar-wheel";
import { BreadcrumbProvider, Breadcrumbs } from "@/components/shell/breadcrumbs";
import { InsetScrollReset } from "@/components/shell/inset-scroll-reset";
import { AskPanel } from "@/components/ask-panel";
import { FlashToaster } from "@/components/flash-toaster";
import { SessionKeepalive } from "@/components/shell/session-keepalive";
import { DevTestingTool } from "@/components/dev-testing/dev-testing-tool";
import { MobileNav } from "@/components/shell/mobile-nav";
import { UserMenu } from "@/components/shell/user-menu";
import { isDevAuthEnabled } from "@/lib/dev-auth";
import { DEFAULT_THEME_PREFERENCE, type ThemePreference } from "@/lib/theme";

// Shared app chrome (sidebar, header strip, footer, flash toaster). Layouts
// own their auth/access checks and pass the session user in.
export function AppShell({
  user,
  theme = DEFAULT_THEME_PREFERENCE,
  ai = false,
  planDraft = false,
  children,
}: {
  user: { name: string; email?: string | null; role?: string | null };
  /** The stored colour-theme preference, so the toggle shows the current choice. */
  theme?: ThemePreference;
  /** AI features are available (a key is set and an admin has not turned them off). */
  ai?: boolean;
  /** The plan draft is on: its page is in the navigation. */
  planDraft?: boolean;
  children: React.ReactNode;
}) {
  return (
    <BreadcrumbProvider>
    <div className="app-shell flex h-dvh overflow-hidden bg-bg">
      {/* A fixed column from md up; below it the same navigation lives in
            MobileNav, so the page keeps its full width on a phone. */}
      <aside data-chrome className="hidden h-full w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
        <div className="flex h-14 shrink-0 items-center border-b border-border px-5">
          <Image
            src="/awayday-logo.png"
            alt="Awayday"
            width={475}
            height={101}
            className="h-6 w-auto"
            priority
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4">
          <SidebarNav ai={ai} admin={user.role === "admin"} draft={planDraft} />
        </div>
        {/* Settings and Admin live in the account menu (top right), not here. */}
        <SidebarWheel />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar is level with the logo row; its bottom border continues the
            logo row's, so sidebar and top bar form one white frame. */}
        <header
          data-chrome
          className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1 sm:gap-3 sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <MobileNav ai={ai} admin={user.role === "admin"} draft={planDraft} />
            <Breadcrumbs />
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
            {ai && <AskPanel role={user.role} />}
            {/* The account menu: theme (Light, Dark, System), Settings, Admin
                and sign out, at every width. */}
            <UserMenu user={user} theme={theme} />
          </div>
        </header>
        {/* Content area: the page's scroll container, framed by the sidebar
            and top bar. */}
        <div className="app-inset flex min-h-0 flex-1 flex-col overflow-y-auto scroll-smooth">
          <InsetScrollReset />
          <main className="flex-1 px-6 py-7">{children}</main>
          <footer data-chrome className="border-t border-border bg-surface px-6 py-4 text-center text-note text-ink-faint">
            Awayday Strategic Initiatives · Confidential · for Awayday leadership. Changes are versioned in the audit log.
          </footer>
        </div>
      </div>
      <FlashToaster />
      <DevTestingTool role={user.role} />
      {/* The local DEV_AUTH_AS bypass has no real session to keep alive. */}
      {!isDevAuthEnabled() && <SessionKeepalive />}
    </div>
    </BreadcrumbProvider>
  );
}
