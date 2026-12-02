import { getSession } from "@/lib/auth/session";

export type Role = "owner" | "admin" | "member";

export type CompanyContext = {
  userId: string;
  email: string;
  companyId: string;
  role: Role;
  fullName: string | null;
};

/**
 * Who may do what. Reading is open to every member of the company.
 * - CATALOG_EDITORS: create and edit products, their photos/videos and field values.
 * - MANAGERS: delete products, manage categories and custom fields, run imports,
 *   change company settings and connect Telegram.
 */
export const CATALOG_EDITORS: readonly Role[] = ["owner", "admin", "member"];
export const MANAGERS: readonly Role[] = ["owner", "admin"];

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

function toRole(value: string | null): Role {
  return value === "owner" || value === "admin" ? value : "member";
}

/** The signed-in user's company. Every query must be scoped by `companyId` from here, never from the client. */
export async function requireCompany(): Promise<CompanyContext> {
  const session = await getSession();
  if (!session) throw new ActionError("Сессия истекла. Войдите заново.", 401);
  if (!session.companyId) throw new ActionError("Компания текущего пользователя не найдена.", 403);

  return {
    userId: session.userId,
    email: session.email,
    companyId: session.companyId,
    role: toRole(session.role),
    fullName: session.fullName,
  };
}

export async function requireRole(roles: readonly Role[]): Promise<CompanyContext> {
  const context = await requireCompany();
  if (!roles.includes(context.role)) throw new ActionError("Недостаточно прав для этого действия.", 403);
  return context;
}
