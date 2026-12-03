// Employees: types and labels shared by the server and the screens. Pure data: safe in client components.

import { EDITABLE_ROLES, ROLE_LABELS, type Role } from "@/server/permissions";

/**
 * Access to the system:
 *   none    — no login and no link;
 *   invited — a link to set the password was given and still works;
 *   expired — the link was not used in time;
 *   active  — logs in;
 *   closed  — access closed (or the employee was fired).
 */
export type AccessState = "none" | "invited" | "expired" | "active" | "closed";

export const ACCESS_LABELS: Record<AccessState, string> = {
  none: "Без входа",
  invited: "Приглашение",
  expired: "Ссылка истекла",
  active: "Входит",
  closed: "Доступ закрыт",
};

/** Roles that can be given to an employee. The owner role is never given. */
export const ASSIGNABLE_ROLES: readonly Role[] = EDITABLE_ROLES;

export function roleLabel(role: Role | null | undefined): string {
  return role ? ROLE_LABELS[role] : "—";
}

/** How long a link to set the password works. */
export const INVITE_HOURS = 48;

export type EmployeeRow = {
  id: string;
  fullName: string;
  /** +996555123456 */
  phone: string | null;
  /** The email of the login, for those who log in by email (the owner). */
  email: string | null;
  position: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  ownPointOnly: boolean;
  /** yyyy-mm-dd */
  hiredOn: string | null;
  firedOn: string | null;
  comment: string | null;
  userId: string | null;
  /** Role of the login, or of the link for an employee who has not set the password yet. */
  role: Role | null;
  isOwner: boolean;
  access: AccessState;
  lastLoginAt: string | null;
  inviteExpiresAt: string | null;
  /** The open link only sets a new password for an existing login. */
  invitePasswordOnly: boolean;
  createdAt: string;
};

export type EmployeeHistoryItem = {
  id: number;
  createdAt: string;
  actorName: string;
  action: string;
  summary: string;
};

export type PointOption = { id: string; name: string; archived: boolean };

export type EmployeeInput = {
  id?: string | null;
  fullName: string;
  phone: string;
  position: string;
  /** yyyy-mm-dd or empty */
  hiredOn: string;
  warehouseId: string | null;
  ownPointOnly: boolean;
  comment: string;
  /** Only when adding: give access with this role and make a link to set the password. */
  accessRole?: Role | null;
};

/** A link to set the password: shown once, right after it is made; only its hash is kept. */
export type InviteLink = { token: string; expiresAt: string };

/** The employee's own point, for documents and sales. */
export type OwnPoint = { warehouseId: string; warehouseName: string; only: boolean };
