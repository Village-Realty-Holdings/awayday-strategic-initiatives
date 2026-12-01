"use client";

import { useState } from "react";
import Link from "next/link";
import { LogOut, Monitor, Moon, Settings, ShieldCheck, Sun, type AppIcon } from "@/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useSignOut } from "@/components/sign-out-button";
import { applyThemePreference } from "@/components/theme/apply-theme";
import { saveThemePreference } from "@/app/(app)/theme-actions";
import { THEME_DESCRIPTIONS, THEME_LABELS, THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

const THEME_ICONS: Record<ThemePreference, AppIcon> = { light: Sun, dark: Moon, system: Monitor };

/**
 * Applies a theme choice at once (attribute and cookie, the signed-out fallback)
 * and saves it on the account, so it follows the person to other devices. A
 * failed save keeps the cookie, so this device still shows the choice.
 */
export function chooseTheme(next: ThemePreference, save: (value: ThemePreference) => Promise<unknown> = saveThemePreference): void {
  applyThemePreference(next);
  void save(next).catch(() => {});
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

const itemClass = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-navy";

/**
 * The account menu at the top right: avatar and name, the colour theme (Light,
 * Dark or System, saved in the preference cookie), Settings, Admin for admins,
 * and sign out. There is no app switcher: this app does not switch apps.
 */
export function UserMenu({
  user,
  theme: saved,
}: {
  user: { name: string; email?: string | null; role?: string | null };
  theme: ThemePreference;
}) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ThemePreference>(saved);
  const signOut = useSignOut();
  const role = user.role === "admin" ? "Admin" : "Member";

  const choose = (next: ThemePreference) => {
    setTheme(next);
    chooseTheme(next);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-2 rounded-full px-1 py-1 text-left hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-navy lg:rounded-lg lg:px-1.5"
          aria-label={`Account menu for ${user.name}`}
        >
          <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-navy/10 text-note font-semibold text-navy-deep">
            {initials(user.name)}
          </span>
          <span className="hidden leading-tight lg:block">
            <span className="block max-w-40 truncate text-xs font-medium text-ink">{user.name}</span>
            <span className="block text-micro text-ink-faint">{role}</span>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="bottom" className="w-72 rounded-lg p-2" data-user-menu>
        <UserMenuPanel user={user} theme={theme} onTheme={choose} onNavigate={() => setOpen(false)} onSignOut={() => void signOut()} />
      </PopoverContent>
    </Popover>
  );
}

/** The menu's contents, separate from the popover so it renders on its own. */
export function UserMenuPanel({
  user,
  theme,
  onTheme,
  onNavigate,
  onSignOut,
}: {
  user: { name: string; email?: string | null; role?: string | null };
  theme: ThemePreference;
  onTheme: (next: ThemePreference) => void;
  onNavigate?: () => void;
  onSignOut: () => void;
}) {
  const role = user.role === "admin" ? "Admin" : "Member";
  return (
    <>
    <div className="flex items-center gap-2 px-1.5 pb-2">
      <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-navy/10 text-note font-semibold text-navy-deep">
        {initials(user.name)}
      </span>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm font-medium text-ink">{user.name}</p>
        {user.email && <p className="truncate text-micro text-ink-faint">{user.email}</p>}
        <p className="text-micro text-ink-faint">{role}</p>
      </div>
    </div>
    <div className="flex items-center justify-between gap-2 border-t border-border px-1.5 pt-2" data-theme-row>
      <span className="text-xs text-ink-muted" aria-hidden>
        Theme
      </span>
      {/* One row: a compact three-way segmented control (Light · Dark · System). */}
      <RadioGroup aria-label="Colour theme" value={theme} onValueChange={(value) => onTheme(value as ThemePreference)} orientation="horizontal" className="theme-toggle flex-nowrap">
        {THEME_PREFERENCES.map((option) => {
          const Icon = THEME_ICONS[option];
          return (
            <RadioGroupItem key={option} value={option} variant="pill" className="theme-toggle__option" aria-label={THEME_LABELS[option]} title={THEME_DESCRIPTIONS[option]}>
              <Icon size={12} strokeWidth={2} aria-hidden />
              <span>{THEME_LABELS[option]}</span>
            </RadioGroupItem>
          );
        })}
      </RadioGroup>
      <span className="sr-only" aria-live="polite">{`${THEME_LABELS[theme]} theme selected`}</span>
    </div>
    <div className="mt-2 flex flex-col gap-0.5 border-t border-border pt-2">
      <Link href="/settings" className={itemClass} onClick={onNavigate}>
        <Settings size={14} strokeWidth={1.75} aria-hidden /> Settings
      </Link>
      {user.role === "admin" && (
        <Link href="/admin" className={itemClass} onClick={onNavigate}>
          <ShieldCheck size={14} strokeWidth={1.75} aria-hidden /> Admin
        </Link>
      )}
      <button type="button" className={itemClass} onClick={onSignOut}>
        <LogOut size={14} strokeWidth={1.75} aria-hidden /> Sign out
      </button>
    </div>
    </>
  );
}
