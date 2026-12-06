"use client";

import { Menu, ScanLine } from "lucide-react";

import type { ShellInfo } from "@/components/layout/nav-config";
import { CompanyLogo } from "@/components/layout/sidebar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { has } from "@/server/permissions";

/** Whether the bar shows on a computer too: there it holds only «Интерфейс кассира». */
export function hasDesktopTopBar(info: ShellInfo) {
  return has(info, "pos.sell");
}

// The bar above the page. On a phone: the menu button and the company. On a computer the side menu
// shows the company and the user, so the bar is there only for those who sell: «Интерфейс кассира»
// on the right, where people used to CloudShop look for it. The till opens in a new tab.
export function TopHeader({ info, onOpenMenu }: { info: ShellInfo; onOpenMenu: () => void }) {
  const canSell = hasDesktopTopBar(info);
  return (
    <header
      className={cn(
        "sticky top-0 z-20 flex h-12 items-center gap-2 border-b bg-white/90 px-2 backdrop-blur",
        canSell ? "lg:px-6" : "lg:hidden",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 lg:hidden">
        <Button aria-label="Открыть меню" size="icon" type="button" variant="ghost" onClick={onOpenMenu}>
          <Menu />
        </Button>
        <CompanyLogo info={info} className="size-7 text-xs" />
        <p className="min-w-0 truncate text-sm font-semibold">{info.companyName}</p>
      </div>
      {canSell ? (
        <Button asChild size="sm" className="ml-auto shrink-0 font-semibold shadow-sm">
          <a href="/kassa" target="_blank" rel="noopener noreferrer" title="Открыть кассу в новой вкладке">
            <ScanLine />
            <span className="sm:hidden">Касса</span>
            <span className="hidden sm:inline">Интерфейс кассира</span>
          </a>
        </Button>
      ) : null}
    </header>
  );
}
