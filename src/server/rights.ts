import { cache } from "react";

import { getPool } from "@/lib/db/pool";
import { PERMISSIONS, resolvePermissions, type Permission, type Role } from "@/server/permissions";

/**
 * The rights in effect for a role in a company: the defaults from server/permissions.ts with the
 * company's own ticks («Роли и права») on top. Read once per request.
 */
export const loadPermissions = cache(async (companyId: string, role: Role): Promise<Permission[]> => {
  if (role === "owner") return [...PERMISSIONS];
  const result = await getPool().query<{ permission: string; allowed: boolean }>(
    "select permission, allowed from role_permission_overrides where company_id = $1 and role = $2",
    [companyId, role],
  );
  return resolvePermissions(role, result.rows);
});
