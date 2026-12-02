"use client";

import { Menu } from "lucide-react";

import type { ShellInfo } from "@/components/layout/nav-config";
import { CompanyLogo } from "@/components/layout/sidebar";
import { Button } from "@/components/ui/button";

// Only below the lg breakpoint, where the side menu is hidden: a slim bar with the menu button.
// On a computer the side menu shows the company, the user and the role, so the page starts right away.
export function TopHeader({ info, onOpenMenu }: { info: ShellInfo; onOpenMenu: () => void }) {
  return (
    <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b bg-white/90 px-2 backdrop-blur lg:hidden">
      <Button aria-label="Открыть меню" size="icon" type="button" variant="ghost" onClick={onOpenMenu}>
        <Menu />
      </Button>
      <CompanyLogo info={info} className="size-7 text-xs" />
      <p className="min-w-0 truncate text-sm font-semibold">{info.companyName}</p>
    </header>
  );
}
