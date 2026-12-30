"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";

const subscribe = () => () => undefined;
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  if (!mounted) {
    return (
      <div className="h-8 w-8 shrink-0 rounded-full border border-subtle bg-card animate-pulse sm:h-9 sm:w-24" />
    );
  }

  const cycleTheme = () => {
    if (theme === "light") setTheme("dark");
    else if (theme === "dark") setTheme("system");
    else setTheme("light");
  };

  return (
    <button
      type="button"
      onClick={cycleTheme}
      aria-label="Cycle color theme"
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-subtle bg-card px-0 text-xs font-semibold text-ink transition hover:border-emerald-brand sm:h-auto sm:w-auto sm:gap-1.5 sm:px-3 sm:py-1.5"
    >
      {theme === "dark" && (
        <>
          <Moon className="h-3.5 w-3.5 text-emerald-brand" />
          <span className="hidden sm:inline">Dark</span>
        </>
      )}
      {theme === "light" && (
        <>
          <Sun className="h-3.5 w-3.5 text-amber-featured" />
          <span className="hidden sm:inline">Light</span>
        </>
      )}
      {theme === "system" && (
        <>
          <Monitor className="h-3.5 w-3.5 text-ink-secondary" />
          <span className="hidden sm:inline">System</span>
        </>
      )}
    </button>
  );
}
