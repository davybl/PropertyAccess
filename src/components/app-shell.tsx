"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bookmark,
  Building2,
  Compass,
  KeyRound,
  LogOut,
  MapPin,
  ShieldCheck,
  User,
} from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { NotificationBell } from "@/components/notification-bell";
import { LegalLinks } from "@/components/legal-links";
import { createClient } from "@/lib/supabase/client";
import { clearSessionToken } from "@/lib/device";
import { usePublicPassPricing } from "@/hooks/use-public-pass-pricing";
import type { ActivePassSummary } from "@/types/property";

interface AppShellProps {
  children: React.ReactNode;
  userEmail?: string | null;
  userRole?: string | null;
  activePasses?: ActivePassSummary[];
  revealsUsedToday?: number;
}

export function AppShell({
  children,
  userEmail,
  userRole,
  activePasses = [],
  revealsUsedToday = 0,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const passPricing = usePublicPassPricing();
  const remainingToday = Math.max(0, 7 - revealsUsedToday);

  const handleSignOut = async () => {
    const supabase = createClient();
    clearSessionToken();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  };

  const navItems = [
    { href: "/", label: "Explore", icon: Compass },
    { href: "/saved", label: "Saved", icon: Bookmark },
    { href: "/my-unlocks", label: "My Unlocks", icon: KeyRound },
    ...(userRole === "admin"
      ? [{ href: "/admin", label: "Admin", icon: ShieldCheck }]
      : userRole === "manager"
      ? [{ href: "/manager", label: "Manager", icon: Building2 }]
      : !userEmail
      ? [{ href: "/login", label: "Sign In", icon: User }]
      : []),
  ];

  const isNavItemActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  return (
    <div className="min-h-screen bg-canvas pb-24 text-ink md:pb-10">
      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-subtle bg-canvas/90 backdrop-blur-md">
        <div className="mx-auto flex min-w-0 max-w-6xl items-center justify-between gap-2 px-3 py-3 sm:gap-3 sm:px-4">
          {/* Brand + Active Area */}
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/"
              className="shrink-0 whitespace-nowrap text-[14px] font-extrabold tracking-tight sm:text-xl"
            >
              propertyaccess<span className="text-emerald-brand">.ke</span>
            </Link>
            <span className="hidden items-center gap-1 rounded-full border border-subtle bg-card px-2.5 py-1 text-xs font-medium text-ink-secondary sm:inline-flex">
              <MapPin className="h-3.5 w-3.5 text-emerald-brand" />
              Nairobi &amp; Kiambu
            </span>
          </div>

          {/* Desktop Navigation Links */}
          <nav className="hidden min-w-0 items-center gap-5 md:flex">
            {navItems.map((item) => {
              const isActive = isNavItemActive(item.href);
              return (
                <Link
                  key={item.href + item.label}
                  href={item.href}
                  className={`text-xs font-bold transition ${
                    isActive
                      ? "text-emerald-brand"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Right Controls: Pass Pill + Theme Switcher + Sign Out */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {activePasses.length > 0 ? (
              <Link
                href="/my-unlocks"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-brand/40 bg-emerald-brand/10 px-2 py-1.5 text-[10px] font-bold text-emerald-brand whitespace-nowrap sm:gap-1.5 sm:px-3 sm:text-[11px]"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">
                  {remainingToday}/7 left
                </span>
                <span className="hidden sm:inline">
                  {activePasses.length} Pass • Active • {remainingToday}/7 left
                </span>
              </Link>
            ) : (
              <Link
                href="/my-unlocks"
                className="hidden items-center gap-1 rounded-full border border-subtle bg-card px-3 py-1.5 text-[11px] font-semibold text-ink-secondary hover:border-emerald-brand sm:inline-flex"
              >
                <KeyRound className="h-3 w-3 text-emerald-brand" />
                <span>
                  {passPricing ? `${passPricing.durationDays}-Day Pass: ` : "Pass: "}
                  {passPricing
                    ? `KES ${passPricing.amountKes.toLocaleString()}`
                    : "See pricing"}
                </span>
              </Link>
            )}

            {userEmail && <NotificationBell />}

            <ThemeToggle />

            {userEmail && (
              <button
                type="button"
                onClick={handleSignOut}
                title="Sign out"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-subtle bg-card text-ink-secondary transition hover:border-danger hover:text-danger"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full min-w-0 max-w-6xl px-4 pt-5">{children}</main>

      <footer className="mx-auto w-full min-w-0 max-w-6xl px-4 pb-8 pt-6">
        <LegalLinks />
      </footer>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 w-full max-w-[100vw] border-t border-subtle bg-card/95 px-2 py-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        <div className="mx-auto flex w-full max-w-md items-center justify-evenly">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = isNavItemActive(item.href);
            return (
              <Link
                key={item.href + item.label}
                href={item.href}
                className={`flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl px-1 py-1 text-[10px] font-bold transition sm:text-[11px] ${
                  isActive
                    ? "text-emerald-brand"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="whitespace-nowrap">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
