"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown, LogOut, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";

import {
  NAV_GROUPS,
  isNavItemActive,
  type NavGroup,
  type NavItem,
  type ShellInfo,
} from "@/components/layout/nav-config";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { signOut } from "@/lib/auth/client";
import { logAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { ROLE_LABELS, has } from "@/server/permissions";

type NavState = {
  info: ShellInfo;
  closedGroups: ReadonlySet<string>;
  onToggleGroup: (groupId: string) => void;
};

/** Groups and items the role may see; groups left without items are dropped. */
function visibleGroups(info: ShellInfo, placement: NavGroup["placement"]) {
  return NAV_GROUPS.filter((group) => group.placement === placement)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.permission || has(info, item.permission)),
    }))
    .filter((group) => group.items.length > 0);
}

function initials(name: string) {
  const parts = name.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function CompanyLogo({ info, className }: { info: ShellInfo; className?: string }) {
  if (info.logoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={info.logoUrl}
        alt={`Логотип ${info.companyName}`}
        className={cn("size-9 shrink-0 rounded-lg border bg-white object-contain p-0.5", className)}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground",
        className,
      )}
    >
      {info.companyName.trim()[0]?.toUpperCase() ?? "К"}
    </div>
  );
}

function Brand({ info, collapsed }: { info: ShellInfo; collapsed: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <CompanyLogo info={info} />
      {collapsed ? null : (
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{info.companyName}</p>
          <p className="text-xs text-muted-foreground">Мини-CRM</p>
        </div>
      )}
    </div>
  );
}

function ItemLink({
  item,
  info,
  active,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  info: ShellInfo;
  active: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const counter = item.counter ? info.counters[item.counter] : null;
  const quickAdd = item.quickAdd && has(info, item.quickAdd.permission) ? item.quickAdd : null;
  const tone = active
    ? "bg-primary/10 text-primary"
    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground";

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={item.href}
            target={item.newTab ? "_blank" : undefined}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            onClick={onNavigate}
            className={cn(
              "mx-auto flex size-10 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tone,
            )}
          >
            <Icon className="size-[18px]" />
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">
          {item.label}
          {counter ? ` · ${counter}` : null}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <div className={cn("group flex items-center rounded-md transition-colors", tone)}>
      <Link
        href={item.href}
        target={item.newTab ? "_blank" : undefined}
        aria-current={active ? "page" : undefined}
        onClick={onNavigate}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="size-[18px] shrink-0" />
        <span className="truncate">{item.label}</span>
        {counter ? (
          <span className={cn("ml-auto pl-2 text-xs tabular-nums", item.counterTone === "danger" ? "font-medium text-red-600" : "opacity-80")}>
            {counter}
          </span>
        ) : null}
      </Link>
      {quickAdd ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href={quickAdd.href}
              aria-label={quickAdd.label}
              onClick={onNavigate}
              className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-current transition hover:bg-primary/15 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:opacity-0 lg:group-hover:opacity-100"
            >
              <Plus className="size-4" />
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right">{quickAdd.label}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}

function NavGroups({
  groups,
  state,
  collapsed,
  onNavigate,
}: {
  groups: NavGroup[];
  state: NavState;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();

  return (
    <>
      {groups.map((group, index) => {
        const containsActive = group.items.some((item) => isNavItemActive(item, pathname));
        // Folding applies to labelled groups in the wide menu; the narrow one shows every icon.
        const isOpen = collapsed || !group.label || !state.closedGroups.has(group.id);
        const listId = `nav-group-${group.id}`;

        return (
          <div key={group.id} className={cn(index > 0 && (collapsed ? "mt-2 border-t pt-2" : "mt-3"))}>
            {group.label && !collapsed ? (
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={listId}
                onClick={() => state.onToggleGroup(group.id)}
                className={cn(
                  "flex w-full items-center justify-between rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  containsActive && !isOpen ? "text-primary" : "text-muted-foreground/80",
                )}
              >
                {group.label}
                <ChevronDown className={cn("size-4 transition-transform", !isOpen && "-rotate-90")} />
              </button>
            ) : null}
            {isOpen ? (
              <div id={listId} className="mt-1 space-y-0.5">
                {group.items.map((item) => (
                  <ItemLink
                    key={item.id}
                    item={item}
                    info={state.info}
                    active={isNavItemActive(item, pathname)}
                    collapsed={collapsed}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function UserCard({ info, collapsed }: { info: ShellInfo; collapsed: boolean }) {
  const router = useRouter();
  const roleLabel = info.role ? ROLE_LABELS[info.role] : "";

  async function handleLogout() {
    const { error } = await signOut();
    if (error) logAppError("Logout error", error);
    router.push("/login");
    router.refresh();
  }

  const avatar = (
    <div
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600"
    >
      {initials(info.userName)}
    </div>
  );

  const logoutButton = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Выйти"
          onClick={() => void handleLogout()}
          className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LogOut className="size-[18px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">Выйти</TooltipContent>
    </Tooltip>
  );

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 border-t px-2 py-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              tabIndex={0}
              aria-label={`${info.userName}${roleLabel ? `, ${roleLabel}` : ""}`}
              className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {avatar}
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">
            {info.userName}
            {roleLabel ? ` · ${roleLabel}` : null}
          </TooltipContent>
        </Tooltip>
        {logoutButton}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 border-t px-3 py-3">
      {avatar}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{info.userName}</p>
        <p className="truncate text-xs text-muted-foreground">{roleLabel}</p>
      </div>
      {logoutButton}
    </div>
  );
}

/** Desktop menu (lg and wider): full width or a narrow column of icons. `onToggleCollapsed` folds it, or — where the window leaves room only for the icons — opens the full menu as a drawer. */
export function Sidebar({
  collapsed,
  animate,
  onToggleCollapsed,
  ...state
}: NavState & {
  collapsed: boolean;
  /** Slide to the new width. Off until the user folds the menu: the width chosen for the window appears at once. */
  animate: boolean;
  onToggleCollapsed: (() => void) | null;
}) {
  const toggleLabel = collapsed ? "Развернуть меню" : "Свернуть меню";
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggle = onToggleCollapsed ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={toggleLabel}
          onClick={onToggleCollapsed}
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            collapsed && "mx-auto",
          )}
        >
          <ToggleIcon className="size-[18px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{toggleLabel}</TooltipContent>
    </Tooltip>
  ) : null;

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r bg-white lg:flex",
        animate && "transition-[width] duration-200",
        collapsed ? "w-[72px]" : "w-64",
      )}
    >
      <div className={cn("flex h-16 shrink-0 items-center border-b", collapsed ? "justify-center px-2" : "gap-2 px-4")}>
        <div className={cn("min-w-0", !collapsed && "flex-1")}>
          <Brand info={state.info} collapsed={collapsed} />
        </div>
        {collapsed ? null : toggle}
      </div>
      <nav aria-label="Главное меню" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3">
        <NavGroups groups={visibleGroups(state.info, undefined)} state={state} collapsed={collapsed} />
        <div className="mt-auto border-t pt-3">
          <NavGroups groups={visibleGroups(state.info, "bottom")} state={state} collapsed={collapsed} />
          {collapsed && toggle ? <div className="mt-1">{toggle}</div> : null}
        </div>
      </nav>
      <UserCard info={state.info} collapsed={collapsed} />
    </aside>
  );
}

/** Phone and tablet menu, and the full menu behind the icon rail of a small laptop: slides in from the left, closes on navigation, Esc or a tap outside. */
export function MobileSidebar({
  open,
  onOpenChange,
  ...state
}: NavState & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const close = () => onOpenChange(false);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="xl:hidden">
        <SheetTitle className="sr-only">Меню</SheetTitle>
        <div className="flex h-16 shrink-0 items-center border-b px-4 pr-12">
          <Brand info={state.info} collapsed={false} />
        </div>
        <nav aria-label="Главное меню" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-3">
          <NavGroups groups={visibleGroups(state.info, undefined)} state={state} collapsed={false} onNavigate={close} />
          <div className="mt-auto border-t pt-3">
            <NavGroups
              groups={visibleGroups(state.info, "bottom")}
              state={state}
              collapsed={false}
              onNavigate={close}
            />
          </div>
        </nav>
        <UserCard info={state.info} collapsed={false} />
      </SheetContent>
    </Sheet>
  );
}
