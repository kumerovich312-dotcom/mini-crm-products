import {
  ArrowLeftRight,
  BarChart3,
  Bot,
  Boxes,
  CalendarDays,
  Coins,
  Contact,
  FileText,
  History,
  Layers,
  LayoutDashboard,
  ScanLine,
  Settings,
  ShoppingBag,
  Store,
  Truck,
  Users,
  Wallet,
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
  counter?: "products" | "drafts" | "staff" | "suppliers" | "orders" | "customers";
  /** The counter in red: money the company owes. */
  counterTone?: "danger";
  /** Opens in a new browser tab (the till app). */
  newTab?: boolean;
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
    id: "sales",
    label: "Продажи",
    items: [
      {
        id: "orders",
        href: "/dashboard/orders",
        label: "Заказы",
        icon: ShoppingBag,
        permission: "orders.view",
        counter: "orders",
        quickAdd: { href: "/dashboard/orders/new", label: "Новый заказ", permission: "orders.manage" },
      },
      { id: "clients", href: "/dashboard/clients", label: "Клиенты", icon: Contact, permission: "customers.view", counter: "customers" },
      { id: "shop-sales", href: "/dashboard/sales", label: "Продажи магазинов", icon: Store, permission: "sales.view" },
      // Shop sales happen only in the till app; the CRM just opens it.
      { id: "kassa", href: "/kassa", label: "Открыть кассу", icon: ScanLine, permission: "pos.sell", newTab: true },
    ],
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
        // Catalog settings, import and export open from the products page ("Импорт и экспорт", "⋯"),
        // so the menu stays short; those pages keep "Товары" lit.
        alsoActiveOn: [
          "/dashboard/categories",
          "/dashboard/custom-fields",
          "/dashboard/synonyms",
          "/dashboard/labels",
          "/dashboard/import",
        ],
      },
    ],
  },
  {
    id: "stock",
    label: "Склад",
    items: [
      {
        id: "stock",
        href: "/dashboard/stock",
        label: "Остатки",
        icon: Layers,
        exact: true,
        permission: "stock.view",
        alsoActiveOn: ["/dashboard/warehouses"],
      },
      {
        id: "stock-documents",
        href: "/dashboard/stock/documents",
        label: "Документы",
        icon: FileText,
        permission: "stock.view",
        counter: "drafts",
      },
    ],
  },
  {
    id: "team",
    label: "Команда",
    items: [
      { id: "staff", href: "/dashboard/staff", label: "Сотрудники", icon: Users, permission: "staff.view", counter: "staff" },
      { id: "timesheet", href: "/dashboard/timesheet", label: "Табель", icon: CalendarDays, permission: "payroll.view" },
      { id: "payroll", href: "/dashboard/payroll", label: "Зарплата", icon: Coins, permission: "payroll.view" },
    ],
  },
  {
    id: "money",
    label: "Деньги",
    items: [
      { id: "cash", href: "/dashboard/money", label: "Касса", icon: Wallet, exact: true, permission: "money.cash" },
      { id: "money-operations", href: "/dashboard/money/operations", label: "Операции", icon: ArrowLeftRight, permission: "money.cash" },
      {
        id: "suppliers",
        href: "/dashboard/suppliers",
        label: "Поставщики",
        icon: Truck,
        permission: "suppliers.view",
        counter: "suppliers",
        counterTone: "danger",
      },
      { id: "money-report", href: "/dashboard/money/report", label: "Итоги месяца", icon: BarChart3, permission: "money.view" },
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
  /** Rights in effect for the signed-in user (the menu hides what they may not open). */
  permissions: Permission[];
  userName: string;
  /** Already formatted on the server ("1 248"), so server and browser render the same text; "" hides it. */
  counters: { products: string; drafts: string; staff: string; suppliers: string; orders: string; customers: string };
};
