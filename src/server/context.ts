import { getSession } from "@/lib/auth/session";
import { actingUser } from "@/server/acting";
import { has, isRole, type Permission, type Role } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

export type { Permission, Role } from "@/server/permissions";

export type CompanyContext = {
  userId: string;
  /** Email or phone the user logs in with; shown where there is no name. */
  login: string;
  companyId: string;
  role: Role;
  fullName: string | null;
  /** Rights in effect for this user's role in this company (see server/rights.ts). */
  permissions: readonly Permission[];
};

/** An error whose message is safe to show to the user. */
export class ActionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = "ActionError";
  }
}

/** The signed-in user's company. Every query must be scoped by `companyId` from here, never from the client. */
export async function requireCompany(): Promise<CompanyContext> {
  // The staff Telegram bot acts as the employee of the chat (server/acting.ts).
  const acting = actingUser();
  if (acting) return { ...acting, permissions: await loadPermissions(acting.companyId, acting.role) };

  const session = await getSession();
  if (!session) throw new ActionError("Сессия истекла. Войдите заново.", 401);
  if (!session.companyId) throw new ActionError("Компания текущего пользователя не найдена.", 403);
  if (!isRole(session.role)) throw new ActionError("Роль пользователя не распознана. Обратитесь к владельцу.", 403);

  return {
    userId: session.userId,
    login: session.login,
    companyId: session.companyId,
    role: session.role,
    fullName: session.fullName,
    permissions: await loadPermissions(session.companyId, session.role),
  };
}

/** requireCompany() plus a check that the user's role has `permission` (see server/permissions.ts). */
export async function requirePermission(permission: Permission): Promise<CompanyContext> {
  const context = await requireCompany();
  if (!has(context, permission)) throw new ActionError("Недостаточно прав для этого действия.", 403);
  return context;
}
