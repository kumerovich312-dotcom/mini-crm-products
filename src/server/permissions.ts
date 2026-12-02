// Roles and what each of them may do. Pure data: safe to import from client components
// (to hide buttons), but the server check in requirePermission() is what actually protects.

export const ROLES = ["owner", "admin", "manager", "storekeeper", "cashier", "accountant"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Владелец",
  admin: "Администратор",
  manager: "Менеджер продаж",
  storekeeper: "Кладовщик",
  cashier: "Кассир",
  accountant: "Бухгалтер",
};

/**
 * Permission → roles that have it. Reading the catalog is open to every role.
 * New modules add their own keys here (stock.*, orders.*, finance.*, payroll.*).
 */
const PERMISSIONS = {
  /** Create and edit products, their photos/videos and field values. */
  "catalog.edit": ["owner", "admin", "manager", "storekeeper"],
  /** Delete products. */
  "catalog.delete": ["owner", "admin"],
  /** Change the price of many products at once (+10%, −200 сом). One product's price is catalog.edit. */
  "catalog.bulk_price": ["owner", "admin"],
  /** Categories and custom fields. */
  "catalog.structure": ["owner", "admin"],
  /** Bulk import from Excel/CSV. */
  "catalog.import": ["owner", "admin"],
  /** Description drafts from AI in the product card (paid OpenAI requests). */
  "catalog.ai": ["owner", "admin", "manager", "storekeeper"],
  /** Label templates: size and what is printed. Printing labels is open to every role. */
  "labels.manage": ["owner", "admin", "manager", "storekeeper"],
  /** Company settings, Telegram connection, API access. */
  "settings.manage": ["owner", "admin"],
  /** Read the action log. */
  "audit.view": ["owner", "admin"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
