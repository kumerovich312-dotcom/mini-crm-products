"use client";

import { useEffect, useState } from "react";

import {
  SIDEBAR_CLOSED_GROUPS_COOKIE,
  SIDEBAR_COLLAPSED_COOKIE,
  SIDEBAR_NARROW_COOKIE,
  type ShellInfo,
} from "@/components/layout/nav-config";
import { MobileSidebar, Sidebar } from "@/components/layout/sidebar";
import { TopHeader, hasDesktopTopBar } from "@/components/layout/top-header";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * Between 1024 and 1280 px (a small laptop, a tablet on its side) the full menu would leave the page about
 * 720 px — as little as a tablet held upright. The menu is a column of icons there, whatever the user chose
 * for wide screens; its button opens the full menu over the page (the drawer of the phone), because a tablet
 * has no hover to show the names of the icons.
 */
const NARROW_QUERY = "(min-width: 1024px) and (max-width: 1279.98px)";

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
  initialNarrow,
  initialClosedGroups,
}: {
  children: React.ReactNode;
  info: ShellInfo;
  initialCollapsed: boolean;
  /** What the window was last time: the server then renders the right menu at once. */
  initialNarrow: boolean;
  initialClosedGroups: string[];
}) {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(() => new Set(initialClosedGroups));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [narrow, setNarrow] = useState(initialNarrow);
  // The menu slides only after the user has folded it by hand; on the first visit at a laptop width it would
  // otherwise be drawn wide and then crawl to the icon rail.
  const [animate, setAnimate] = useState(false);

  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const apply = () => {
      setNarrow(query.matches);
      setMobileOpen(false);
      saveCookie(SIDEBAR_NARROW_COOKIE, query.matches ? "1" : "0");
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  function toggleCollapsed() {
    const next = !collapsed;
    setAnimate(true);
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
          <Sidebar {...navState} collapsed={collapsed || narrow} animate={animate && !narrow} onToggleCollapsed={narrow ? () => setMobileOpen(true) : toggleCollapsed} />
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
