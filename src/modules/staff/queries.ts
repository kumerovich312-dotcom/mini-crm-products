// Employees: reads and small helpers for other modules. No "use server": these are not entry points.

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import type { EmployeeHistoryItem, EmployeeRow, OwnPoint, PointOption } from "@/modules/staff/types";

type Runner = Pool | PoolClient;

const EMPLOYEE_SELECT = `
  select
    e.id,
    e.full_name as "fullName",
    e.phone,
    u.email,
    e.position,
    e.warehouse_id as "warehouseId",
    w.name as "warehouseName",
    e.own_point_only as "ownPointOnly",
    e.hired_on as "hiredOn",
    e.fired_on as "firedOn",
    e.comment,
    e.user_id as "userId",
    coalesce(p.role, i.role) as role,
    coalesce(p.role = 'owner', false) as "isOwner",
    case
      when p.id is not null and p.disabled_at is null and e.fired_on is null then 'active'
      when p.id is not null then 'closed'
      when i.id is not null and i.expires_at > now() then 'invited'
      when i.id is not null then 'expired'
      else 'none'
    end as access,
    u.last_login_at as "lastLoginAt",
    i.expires_at as "inviteExpiresAt",
    coalesce(i.id is not null and i.role is null, false) as "invitePasswordOnly",
    e.created_at as "createdAt"
  from employees e
  left join warehouses w on w.company_id = e.company_id and w.id = e.warehouse_id
  left join profiles p on p.company_id = e.company_id and p.user_id = e.user_id
  left join users u on u.id = p.user_id
  left join lateral (
    select si.id, si.role, si.expires_at
    from staff_invites si
    where si.company_id = e.company_id and si.employee_id = e.id and si.used_at is null and si.revoked_at is null
    order by si.created_at desc
    limit 1
  ) i on true`;

/** Everyone in the company: the owner first, then by name. */
export async function listEmployees(companyId: string, runner: Runner = getPool()): Promise<EmployeeRow[]> {
  const result = await runner.query<EmployeeRow>(
    `${EMPLOYEE_SELECT}
     where e.company_id = $1
     order by coalesce(p.role = 'owner', false) desc, e.full_name, e.created_at`,
    [companyId],
  );
  return result.rows;
}

/** One employee; `lock` holds the card row until the transaction ends. */
export async function getEmployee(
  companyId: string,
  id: string,
  runner: Runner = getPool(),
  lock = false,
): Promise<EmployeeRow | null> {
  const result = await runner.query<EmployeeRow>(
    `${EMPLOYEE_SELECT}
     where e.company_id = $1 and e.id = $2
     ${lock ? "for update of e" : ""}`,
    [companyId, id],
  );
  return result.rows[0] ?? null;
}

/** Changes of the card from the action log, newest first. */
export async function employeeHistory(companyId: string, id: string): Promise<EmployeeHistoryItem[]> {
  const result = await getPool().query<EmployeeHistoryItem>(
    `select id, created_at as "createdAt", actor_name as "actorName", action, summary
     from audit_log
     where company_id = $1 and entity_type = 'employee' and entity_id = $2
     order by id desc
     limit 200`,
    [companyId, id],
  );
  return result.rows;
}

/** Points for «Своя точка»: active ones, plus the archived point an employee may still have. */
export async function listPointOptions(companyId: string): Promise<PointOption[]> {
  const result = await getPool().query<PointOption>(
    `select id, name, archived_at is not null as archived
     from warehouses
     where company_id = $1
     order by archived_at is not null, sort_order, name`,
    [companyId],
  );
  return result.rows;
}

/**
 * The own point of the signed-in user, for the stock module: put into new documents, and with
 * `only` documents are limited to it. Null when the user has no own point or it is in the archive.
 */
export async function getOwnPoint(companyId: string, userId: string, runner: Runner = getPool()): Promise<OwnPoint | null> {
  const result = await runner.query<OwnPoint>(
    `select e.warehouse_id as "warehouseId", w.name as "warehouseName", e.own_point_only as only
     from employees e
     join warehouses w on w.company_id = e.company_id and w.id = e.warehouse_id
     where e.company_id = $1 and e.user_id = $2 and w.archived_at is null
     limit 1`,
    [companyId, userId],
  );
  return result.rows[0] ?? null;
}

/** The card of a new company's owner; called by onboarding in the same transaction as the profile. */
export async function createOwnerCard(
  client: PoolClient,
  owner: { companyId: string; userId: string; fullName: string | null; login: string },
) {
  const name = owner.fullName?.trim() || owner.login.split("@")[0] || "Владелец";
  await client.query(
    `insert into employees (company_id, full_name, position, hired_on, user_id, created_by)
     values ($1, $2, 'Владелец', current_date, $3, $3)
     on conflict (user_id) do nothing`,
    [owner.companyId, name.slice(0, 120), owner.userId],
  );
}

/** Names of the people working now, for «Кому» of a money operation. */
export async function workingEmployeeNames(companyId: string): Promise<string[]> {
  const result = await getPool().query<{ full_name: string }>(
    "select full_name from employees where company_id = $1 and fired_on is null order by full_name limit 500",
    [companyId],
  );
  return result.rows.map((row) => row.full_name);
}
