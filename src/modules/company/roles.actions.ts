"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import {
  EDITABLE_ROLES,
  PERMISSION_INFO,
  ROLE_LABELS,
  allowedByDefault,
  has,
  isPermission,
  isRole,
  type Permission,
  type Role,
} from "@/server/permissions";

export type RoleRightChange = { role: Role; permission: Permission; allowed: boolean };

export type RoleRightsData = {
  /** Only the owner changes rights; others with access to settings see them. */
  canEdit: boolean;
  /** Ticks that differ from the defaults in this company. */
  overrides: RoleRightChange[];
};

async function readOverrides(companyId: string): Promise<RoleRightChange[]> {
  const result = await getPool().query<{ role: string; permission: string; allowed: boolean }>(
    "select role, permission, allowed from role_permission_overrides where company_id = $1",
    [companyId],
  );
  return result.rows.flatMap((row) =>
    isRole(row.role) && isPermission(row.permission) ? [{ role: row.role, permission: row.permission, allowed: row.allowed }] : [],
  );
}

/** The company's changes to the default rights, for «Настройки → Роли и права». */
export async function loadRoleRights(): Promise<ActionResult<RoleRightsData>> {
  return runAction("Role rights load error", async () => {
    const context = await requireCompany();
    if (!has(context, "roles.manage") && !has(context, "settings.manage")) {
      throw new ActionError("Недостаточно прав для этого действия.", 403);
    }
    return { canEdit: has(context, "roles.manage"), overrides: await readOverrides(context.companyId) };
  });
}

const yesNo = (allowed: boolean) => (allowed ? "да" : "нет");

/** Saves ticks: one equal to the default removes the company's change, any other is stored. */
export async function saveRoleRights(changes: RoleRightChange[]): Promise<ActionResult<{ changed: number }>> {
  return runAction("Role rights save error", async () => {
    const context = await requirePermission("roles.manage");
    if (!Array.isArray(changes) || changes.length === 0) throw new ActionError("Нет изменений.");
    if (changes.length > 500) throw new ActionError("Слишком много изменений за раз.");

    const wanted = new Map<string, RoleRightChange>();
    for (const change of changes) {
      if (!change || !isRole(change.role) || !(EDITABLE_ROLES as readonly string[]).includes(change.role)) {
        throw new ActionError("Права владельца не меняются.");
      }
      if (!isPermission(change.permission) || PERMISSION_INFO[change.permission].ownerOnly) {
        throw new ActionError("Это право есть только у владельца.");
      }
      if (typeof change.allowed !== "boolean") throw new ActionError("Некорректное значение права.");
      wanted.set(`${change.role}:${change.permission}`, change);
    }

    return withTransaction(async (client) => {
      const current = await client.query<{ role: string; permission: string; allowed: boolean }>(
        "select role, permission, allowed from role_permission_overrides where company_id = $1 for update",
        [context.companyId],
      );
      const before = new Map(current.rows.map((row) => [`${row.role}:${row.permission}`, row.allowed]));
      const applied: Array<{ role: Role; permission: Permission; before: boolean; after: boolean }> = [];

      for (const { role, permission, allowed } of wanted.values()) {
        const key = `${role}:${permission}`;
        const was = before.get(key) ?? allowedByDefault(role, permission);
        if (was === allowed) continue;
        if (allowed === allowedByDefault(role, permission)) {
          await client.query(
            "delete from role_permission_overrides where company_id = $1 and role = $2 and permission = $3",
            [context.companyId, role, permission],
          );
        } else {
          await client.query(
            `insert into role_permission_overrides (company_id, role, permission, allowed)
             values ($1, $2, $3, $4)
             on conflict (company_id, role, permission) do update set allowed = excluded.allowed, updated_at = now()`,
            [context.companyId, role, permission, allowed],
          );
        }
        applied.push({ role, permission, before: was, after: allowed });
      }
      if (applied.length === 0) return { changed: 0 };

      const list = applied
        .slice(0, 5)
        .map((item) => `${ROLE_LABELS[item.role]} — «${PERMISSION_INFO[item.permission].label}»: ${yesNo(item.after)}`)
        .join("; ");
      await recordAudit(
        context,
        {
          action: "roles.update",
          entityType: "company",
          entityId: context.companyId,
          summary: `Права изменены: ${list}${applied.length > 5 ? ` и ещё ${applied.length - 5}` : ""}`.slice(0, 500),
          details: {
            changes: applied.map((item) => ({
              role: item.role,
              permission: item.permission,
              before: item.before,
              after: item.after,
            })),
          },
        },
        client,
      );
      return { changed: applied.length };
    });
  });
}

/** Removes all of the company's changes: every role gets the default rights back. */
export async function resetRoleRights(): Promise<ActionResult<{ changed: number }>> {
  return runAction("Role rights reset error", async () => {
    const context = await requirePermission("roles.manage");
    return withTransaction(async (client) => {
      const removed = await client.query<{ role: string; permission: string; allowed: boolean }>(
        "delete from role_permission_overrides where company_id = $1 returning role, permission, allowed",
        [context.companyId],
      );
      if (removed.rowCount === 0) return { changed: 0 };
      await recordAudit(
        context,
        {
          action: "roles.reset",
          entityType: "company",
          entityId: context.companyId,
          summary: `Права ролей сброшены к умолчанию (изменений было: ${removed.rowCount})`,
          details: { removed: removed.rows },
        },
        client,
      );
      return { changed: removed.rowCount ?? 0 };
    });
  });
}
