"use client";

import { useState } from "react";

import {
  SIDEBAR_CLOSED_GROUPS_COOKIE,
  SIDEBAR_COLLAPSED_COOKIE,
  type ShellInfo,
} from "@/components/layout/nav-config";
import { MobileSidebar, Sidebar } from "@/components/layout/sidebar";
import { TopHeader, hasDesktopTopBar } from "@/components/layout/top-header";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Values are "0"/"1" or comma-separated group ids (latin letters), safe to store as is. */
function saveCookie(name: string, value: string) {
  document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax`;
}

// Access is checked on the server in app/dashboard/layout.tsx before this renders.
// The layout also reads the menu cookies, so the first render already matches what the user left.
export function DashboardShell({
  children,
  info,
  initialCollapsed,
  initialClosedGroups,
}: {
  children: React.ReactNode;
  info: ShellInfo;
  initialCollapsed: boolean;
  initialClosedGroups: string[];
}) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(() => new Set(initialClosedGroups));
  const [mobileOpen, setMobileOpen] = useState(false);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    saveCookie(SIDEBAR_COLLAPSED_COOKIE, next ? "1" : "0");
  }

  function toggleGroup(groupId: string) {
    const next = new Set(closedGroups);
    if (next.has(groupId)) next.delete(groupId);
    else next.add(groupId);
    setClosedGroups(next);
    saveCookie(SIDEBAR_CLOSED_GROUPS_COOKIE, [...next].join(","));
  }

  const navState = { info, closedGroups, onToggleGroup: toggleGroup };

  return (
    <TooltipProvider delayDuration={200}>
      {/* --shell-top: the height of the bar above the page, for sticky bars inside pages. */}
      <div className={cn("min-h-screen bg-slate-50 [--shell-top:3rem]", !hasDesktopTopBar(info) && "lg:[--shell-top:0px]")}>
        <div className="flex min-h-screen">
          <Sidebar {...navState} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
          <div className="min-w-0 flex-1">
            <TopHeader info={info} onOpenMenu={() => setMobileOpen(true)} />
            {/* Full width: tables and filters use the whole screen, however wide. */}
            <main className="w-full px-4 py-4 md:px-6 lg:py-5">{children}</main>
          </div>
        </div>
        <MobileSidebar {...navState} open={mobileOpen} onOpenChange={setMobileOpen} />
      </div>
    </TooltipProvider>
  );
}
