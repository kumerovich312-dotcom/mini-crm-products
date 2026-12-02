import {
  ArrowLeftRight,
  Bot,
  Boxes,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Settings,
  SlidersHorizontal,
  Tag,
  type LucideIcon,
} from "lucide-react";

import type { Permission, Role } from "@/server/permissions";

// The side menu, in one place. New modules (stock, orders, customers, finance, staff)
// add their group here when they are ready; a group with no visible items is not shown.

export type NavItem = {
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
  /** Active only on exactly this path (otherwise also on its sub-pages). */
  exact?: boolean;
  /** Pages without their own menu item that belong here, e.g. the category settings under "Products". */
  alsoActiveOn?: string[];
  /** Shown only to roles with this permission. Pages check permissions again on the server. */
  permission?: Permission;
  /** Small number on the right, e.g. how many products there are. */
  counter?: "products";
  /** "+" button next to the item, e.g. "new product" next to "Products". */
  quickAdd?: { href: string; label: string; permission: Permission };
};

export type NavGroup = {
  id: string;
  /** Groups with a label can be folded; groups without one are always open. */
  label: string | null;
  /** "bottom" groups sit at the foot of the menu, above the user card. */
  placement?: "bottom";
  items: NavItem[];
};

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "home",
    label: null,
    items: [{ id: "dashboard", href: "/dashboard", label: "Главная", icon: LayoutDashboard, exact: true }],
  },
  {
    id: "catalog",
    label: "Каталог",
    items: [
      {
        id: "products",
        href: "/dashboard/products",
        label: "Товары",
        icon: Boxes,
        counter: "products",
        quickAdd: { href: "/dashboard/products/new", label: "Новый товар", permission: "catalog.edit" },
        // The category tree lives in the products list; its settings open from there (the gear).
        alsoActiveOn: ["/dashboard/categories"],
      },
      { id: "fields", href: "/dashboard/custom-fields", label: "Характеристики", icon: SlidersHorizontal },
      {
        id: "synonyms",
        href: "/dashboard/synonyms",
        label: "Синонимы",
        icon: ArrowLeftRight,
        permission: "catalog.structure",
      },
      // Printing is open to everyone; the menu item is for those who set the labels up.
      { id: "labels", href: "/dashboard/labels", label: "Этикетки", icon: Tag, permission: "labels.manage" },
      {
        id: "import",
        href: "/dashboard/import",
        label: "Импорт",
        icon: FileSpreadsheet,
        permission: "catalog.import",
      },
    ],
  },
  {
    id: "integrations",
    label: "Интеграции",
    items: [{ id: "api", href: "/dashboard/api", label: "Боты и API", icon: Bot }],
  },
  {
    id: "system",
    label: null,
    placement: "bottom",
    items: [
      { id: "audit", href: "/dashboard/audit", label: "Журнал действий", icon: History, permission: "audit.view" },
      { id: "settings", href: "/dashboard/settings", label: "Настройки", icon: Settings },
    ],
  },
];

export function isNavItemActive(item: NavItem, pathname: string) {
  const matches = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  if (item.exact) return pathname === item.href;
  return matches(item.href) || (item.alsoActiveOn ?? []).some(matches);
}

/** Cookies that keep the menu as the user left it, read by the dashboard layout on the server. */
export const SIDEBAR_COLLAPSED_COOKIE = "sidebar_collapsed";
export const SIDEBAR_CLOSED_GROUPS_COOKIE = "sidebar_closed_groups";

/** What the menu shows about the company and the signed-in user. Built on the server. */
export type ShellInfo = {
  companyName: string;
  logoUrl: string | null;
  role: Role | null;
  userName: string;
  /** Already formatted on the server ("1 248"), so server and browser render the same text. */
  counters: { products: string };
};
