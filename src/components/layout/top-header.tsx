"use client";

import { Menu, Search } from "lucide-react";

import type { ShellInfo } from "@/components/layout/nav-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ROLE_LABELS } from "@/server/permissions";

// Logout and the company logo live in the side menu; on phones the menu button opens it.
export function TopHeader({ info, onOpenMenu }: { info: ShellInfo; onOpenMenu: () => void }) {
  return (
    <header className="sticky top-0 z-20 border-b bg-white/90 backdrop-blur">
      <div className="flex h-16 items-center justify-between gap-3 px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Button aria-label="Открыть меню" className="lg:hidden" size="icon" type="button" variant="outline" onClick={onOpenMenu}>
            <Menu />
          </Button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-muted-foreground">
              {info.companyName}
              {info.role ? <span className="font-normal"> · {ROLE_LABELS[info.role]}</span> : null}
            </p>
            <h1 className="truncate text-lg font-semibold">Каталог товаров</h1>
          </div>
        </div>
        <div className="relative hidden w-72 md:block">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Поиск товаров" />
        </div>
      </div>
    </header>
  );
}
