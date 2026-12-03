"use server";

import { deleteUserSessions } from "@/lib/auth/session";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import { has, isRole, type Role } from "@/server/permissions";
import { countDraftsBy } from "@/modules/stock/documents";
import { createInvite, revokeInvites } from "@/modules/staff/invites";
import { employeeHistory, getEmployee, listEmployees, listPointOptions } from "@/modules/staff/queries";
import {
  ASSIGNABLE_ROLES,
  roleLabel,
  type EmployeeHistoryItem,
  type EmployeeInput,
  type EmployeeRow,
  type InviteLink,
  type PointOption,
} from "@/modules/staff/types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type StaffRights = {
  canManage: boolean;
  canAccess: boolean;
  isOwner: boolean;
  selfUserId: string;
};

export type StaffPageData = StaffRights & { rows: EmployeeRow[]; points: PointOption[] };

export type EmployeeCardData = StaffRights & {
  employee: EmployeeRow;
  history: EmployeeHistoryItem[];
  points: PointOption[];
  /** Drafts of stock documents the employee created; the «Уволить» dialog warns about them. */
  drafts: number;
};

function rights(context: CompanyContext): StaffRights {
  return {
    canManage: has(context, "staff.manage"),
    canAccess: has(context, "staff.access"),
    isOwner: context.role === "owner",
    selfUserId: context.userId,
  };
}

function requireId(id: unknown): string {
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new ActionError("Сотрудник не найден.", 404);
  return id;
}

function text(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const cleaned = value.trim().replace(/[ \t]+/g, " ");
  if (!cleaned) return null;
  if (cleaned.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return cleaned;
}

function dateValue(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !DATE_PATTERN.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new ActionError(`${label}: некорректная дата.`);
  }
  return value;
}

function phoneValue(value: unknown): string | null {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const phone = normalizePhone(value);
  if (!phone) throw new ActionError("Телефон: например +996 555 123 456.");
  return phone;
}

function roleValue(value: unknown): Role {
  if (!isRole(value) || !ASSIGNABLE_ROLES.includes(value)) throw new ActionError("Выберите роль в системе.");
  return value;
}

/** The owner's card is the owner's own; admins' access is changed only by the owner. */
function checkAccessTarget(context: CompanyContext, employee: EmployeeRow) {
  if (employee.isOwner) throw new ActionError("Доступ владельца изменить нельзя.", 403);
  if (employee.userId === context.userId) throw new ActionError("Свой доступ и свою роль изменить нельзя.", 403);
  if (employee.role === "admin" && context.role !== "owner") {
    throw new ActionError("Доступ администратора меняет только владелец.", 403);
  }
}

function checkRoleGrant(context: CompanyContext, role: Role) {
  if (role === "admin" && context.role !== "owner") throw new ActionError("Роль «Администратор» даёт только владелец.", 403);
}

async function lockEmployee(client: Parameters<typeof getEmployee>[2], context: CompanyContext, id: string) {
  const employee = await getEmployee(context.companyId, requireId(id), client, true);
  if (!employee) throw new ActionError("Сотрудник не найден.", 404);
  return employee;
}

/** «Сотрудники»: everyone in the company with their access. */
export async function loadStaffPage(): Promise<ActionResult<StaffPageData>> {
  return runAction("Staff load error", async () => {
    const context = await requirePermission("staff.view");
    const [rows, points] = await Promise.all([listEmployees(context.companyId), listPointOptions(context.companyId)]);
    return { ...rights(context), rows, points };
  });
}

/** The employee's card with its history. */
export async function loadEmployeeCard(id: string): Promise<ActionResult<EmployeeCardData>> {
  return runAction("Employee load error", async () => {
    const context = await requirePermission("staff.view");
    const employeeId = requireId(id);
    const employee = await getEmployee(context.companyId, employeeId);
    if (!employee) throw new ActionError("Сотрудник не найден.", 404);
    const [history, points, drafts] = await Promise.all([
      employeeHistory(context.companyId, employeeId),
      listPointOptions(context.companyId),
      employee.userId ? countDraftsBy(context.companyId, employee.userId) : Promise.resolve(0),
    ]);
    return { ...rights(context), employee, history, points, drafts };
  });
}

/**
 * Adds an employee or saves the card. When adding with `accessRole`, makes a link on which the
 * employee sets the password; the link is returned once and only its hash is kept.
 */
export async function saveEmployee(input: EmployeeInput): Promise<ActionResult<{ id: string; invite: InviteLink | null }>> {
  return runAction("Employee save error", async () => {
    const context = await requirePermission("staff.manage");
    const fullName = text(input?.fullName, "ФИО", 120);
    if (!fullName) throw new ActionError("Укажите имя сотрудника.");
    const warehouseId = input.warehouseId ? requireIdOf(input.warehouseId, "Точка не найдена.") : null;
    const values = {
      fullName,
      phone: phoneValue(input.phone),
      position: text(input.position, "Должность", 80),
      hiredOn: dateValue(input.hiredOn, "Дата приёма"),
      warehouseId,
      ownPointOnly: input.ownPointOnly === true && warehouseId !== null,
      comment: text(input.comment, "Комментарий", 1000),
    };
    if (input.ownPointOnly === true && !warehouseId) throw new ActionError("Чтобы работать только на своей точке, выберите точку.");

    return withTransaction(async (client) => {
      const checkPoint = async (current: string | null) => {
        if (!values.warehouseId || values.warehouseId === current) return;
        const point = await client.query<{ archived: boolean }>(
          "select archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
          [context.companyId, values.warehouseId],
        );
        if (!point.rows[0]) throw new ActionError("Точка не найдена.", 404);
        if (point.rows[0].archived) throw new ActionError("Точка в архиве. Выберите другую.");
      };

      if (!input.id) {
        await checkPoint(null);
        const accessRole = input.accessRole ? roleValue(input.accessRole) : null;
        if (accessRole) {
          if (!has(context, "staff.access")) throw new ActionError("Недостаточно прав, чтобы давать доступ в систему.", 403);
          checkRoleGrant(context, accessRole);
          if (!values.phone) throw new ActionError("Для входа в систему нужен телефон сотрудника.");
        }
        const created = await client.query<{ id: string }>(
          `insert into employees
             (company_id, full_name, phone, position, hired_on, warehouse_id, own_point_only, comment, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           returning id`,
          [
            context.companyId,
            values.fullName,
            values.phone,
            values.position,
            values.hiredOn,
            values.warehouseId,
            values.ownPointOnly,
            values.comment,
            context.userId,
          ],
        );
        const id = created.rows[0].id;
        await recordAudit(
          context,
          {
            action: "employee.create",
            entityType: "employee",
            entityId: id,
            summary: `Добавлен сотрудник «${values.fullName}»${values.position ? `, ${values.position}` : ""}`,
            details: { after: values },
          },
          client,
        );
        let invite: InviteLink | null = null;
        if (accessRole) {
          invite = await createInvite(client, { companyId: context.companyId, employeeId: id, role: accessRole, createdBy: context.userId });
          await recordAudit(
            context,
            {
              action: "employee.invite",
              entityType: "employee",
              entityId: id,
              summary: `«${values.fullName}»: ссылка для входа, роль «${roleLabel(accessRole)}»`,
              details: { role: accessRole, expiresAt: invite.expiresAt },
            },
            client,
          );
        }
        return { id, invite };
      }

      const before = await lockEmployee(client, context, input.id);
      if (before.isOwner && context.role !== "owner") throw new ActionError("Карточку владельца меняет только он сам.", 403);
      await checkPoint(before.warehouseId);
      if (before.userId && values.phone !== before.phone) {
        // The phone is the login: changing someone else's is an access change.
        if (before.userId !== context.userId) {
          if (!has(context, "staff.access")) throw new ActionError("Телефон — логин сотрудника. Его меняет тот, кто даёт доступ.", 403);
          checkAccessTarget(context, before);
        }
        const login = await client.query<{ email: string | null }>("select email from users where id = $1", [before.userId]);
        if (!values.phone && !login.rows[0]?.email) {
          throw new ActionError("Сотрудник входит по этому телефону — его нельзя убрать. Укажите новый номер.");
        }
        if (values.phone) {
          const taken = await client.query("select 1 from users where phone = $1 and id <> $2", [values.phone, before.userId]);
          if (taken.rowCount) throw new ActionError("Этот номер уже используется для входа другим пользователем.", 409);
        }
        await client.query("update users set phone = $2 where id = $1", [before.userId, values.phone]);
      }
      await client.query(
        `update employees
         set full_name = $3, phone = $4, position = $5, hired_on = $6, warehouse_id = $7, own_point_only = $8, comment = $9
         where company_id = $1 and id = $2`,
        [
          context.companyId,
          before.id,
          values.fullName,
          values.phone,
          values.position,
          values.hiredOn,
          values.warehouseId,
          values.ownPointOnly,
          values.comment,
        ],
      );
      if (before.userId && values.fullName !== before.fullName) {
        await client.query("update profiles set full_name = $3 where company_id = $1 and user_id = $2", [
          context.companyId,
          before.userId,
          values.fullName,
        ]);
      }
      const changes = diffFields(
        {
          fullName: before.fullName,
          phone: before.phone,
          position: before.position,
          hiredOn: before.hiredOn,
          warehouseId: before.warehouseId,
          ownPointOnly: before.ownPointOnly,
          comment: before.comment,
        },
        values,
      );
      if (Object.keys(changes).length > 0) {
        const names = describeChanges(changes);
        await recordAudit(
          context,
          {
            action: "employee.update",
            entityType: "employee",
            entityId: before.id,
            summary: `Изменена карточка «${values.fullName}»: ${names}`.slice(0, 500),
            details: { changes },
          },
          client,
        );
      }
      return { id: before.id, invite: null };
    });
  });
}

function requireIdOf(value: unknown, message: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError(message, 404);
  return value;
}

const FIELD_NAMES: Record<string, string> = {
  fullName: "имя",
  phone: "телефон",
  position: "должность",
  hiredOn: "дата приёма",
  warehouseId: "своя точка",
  ownPointOnly: "только своя точка",
  comment: "комментарий",
};

function describeChanges(changes: Record<string, { from: unknown; to: unknown }>): string {
  return Object.keys(changes)
    .map((key) => {
      if (key === "phone") {
        const change = changes[key];
        return `телефон ${formatPhone(change.from as string | null) || "—"} → ${formatPhone(change.to as string | null) || "—"}`;
      }
      return FIELD_NAMES[key] ?? key;
    })
    .join(", ");
}

/**
 * A new link: for an employee without a login it opens access with `role`; for one who logs in
 * it only sets a new password. The previous link stops working.
 */
export async function makeEmployeeLink(id: string, role?: Role | null): Promise<ActionResult<InviteLink>> {
  return runAction("Employee link error", async () => {
    const context = await requirePermission("staff.access");
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      checkAccessTarget(context, employee);
      if (employee.firedOn) throw new ActionError("Увольнение оформлено. Сначала верните сотрудника на работу.");

      let inviteRole: Role | null = null;
      if (employee.userId) {
        if (employee.access === "closed") throw new ActionError("Доступ закрыт. Сначала откройте доступ.");
      } else {
        inviteRole = roleValue(role ?? employee.role);
        checkRoleGrant(context, inviteRole);
        if (!employee.phone) throw new ActionError("Укажите телефон сотрудника: по нему он будет входить.");
      }
      const invite = await createInvite(client, {
        companyId: context.companyId,
        employeeId: employee.id,
        role: inviteRole,
        createdBy: context.userId,
      });
      await recordAudit(
        context,
        {
          action: inviteRole ? "employee.invite" : "employee.password_link",
          entityType: "employee",
          entityId: employee.id,
          summary: inviteRole
            ? `«${employee.fullName}»: ссылка для входа, роль «${roleLabel(inviteRole)}»`
            : `«${employee.fullName}»: ссылка для нового пароля`,
          details: { role: inviteRole, expiresAt: invite.expiresAt },
        },
        client,
      );
      return invite;
    });
  });
}

/** A new role for the login, or for the open link of an employee who has not set the password yet. */
export async function changeEmployeeRole(id: string, role: Role): Promise<ActionResult<null>> {
  return runAction("Employee role error", async () => {
    const context = await requirePermission("staff.access");
    const next = roleValue(role);
    checkRoleGrant(context, next);
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      checkAccessTarget(context, employee);
      if (employee.role === next) return null;
      if (employee.userId) {
        await client.query("update profiles set role = $3 where company_id = $1 and user_id = $2", [
          context.companyId,
          employee.userId,
          next,
        ]);
      } else {
        const updated = await client.query(
          `update staff_invites set role = $3
           where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null and role is not null`,
          [context.companyId, employee.id, next],
        );
        if (!updated.rowCount) throw new ActionError("У сотрудника нет доступа в систему. Сначала дайте доступ.");
      }
      await recordAudit(
        context,
        {
          action: "employee.role",
          entityType: "employee",
          entityId: employee.id,
          summary: `«${employee.fullName}»: роль «${roleLabel(employee.role)}» → «${roleLabel(next)}»`,
          details: { changes: { role: { from: employee.role, to: next } } },
        },
        client,
      );
      return null;
    });
  });
}

/** Closes access at once on every device; an open link stops working too. */
export async function closeEmployeeAccess(id: string): Promise<ActionResult<null>> {
  return runAction("Employee close access error", async () => {
    const context = await requirePermission("staff.access");
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      checkAccessTarget(context, employee);
      const hadLink = await revokeInvites(client, context.companyId, employee.id);
      if (employee.userId) {
        await client.query(
          "update profiles set disabled_at = coalesce(disabled_at, now()) where company_id = $1 and user_id = $2",
          [context.companyId, employee.userId],
        );
        await deleteUserSessions(employee.userId, client);
      } else if (!hadLink) {
        return null;
      }
      await recordAudit(
        context,
        {
          action: "employee.close_access",
          entityType: "employee",
          entityId: employee.id,
          summary: employee.userId ? `«${employee.fullName}»: доступ в систему закрыт` : `«${employee.fullName}»: ссылка для входа отменена`,
        },
        client,
      );
      return null;
    });
  });
}

/** Opens access again with the same password and role. */
export async function openEmployeeAccess(id: string): Promise<ActionResult<null>> {
  return runAction("Employee open access error", async () => {
    const context = await requirePermission("staff.access");
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      checkAccessTarget(context, employee);
      if (employee.firedOn) throw new ActionError("Увольнение оформлено. Сначала верните сотрудника на работу.");
      if (!employee.userId) throw new ActionError("У сотрудника ещё нет входа. Дайте доступ ссылкой.");
      if (employee.access !== "closed") return null;
      await client.query("update profiles set disabled_at = null where company_id = $1 and user_id = $2", [
        context.companyId,
        employee.userId,
      ]);
      await recordAudit(
        context,
        {
          action: "employee.open_access",
          entityType: "employee",
          entityId: employee.id,
          summary: `«${employee.fullName}»: доступ в систему открыт`,
        },
        client,
      );
      return null;
    });
  });
}

/** Fires the employee: access closes at once; the card, documents and payments stay. */
export async function fireEmployee(id: string, firedOn: string): Promise<ActionResult<null>> {
  return runAction("Employee fire error", async () => {
    const context = await requirePermission("staff.manage");
    const date = dateValue(firedOn, "Дата увольнения");
    if (!date) throw new ActionError("Укажите дату увольнения.");
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      if (employee.isOwner) throw new ActionError("Владельца уволить нельзя.", 403);
      if (employee.userId === context.userId) throw new ActionError("Себя уволить нельзя.", 403);
      if (employee.role === "admin" && employee.userId && context.role !== "owner") {
        throw new ActionError("Администратора увольняет только владелец.", 403);
      }
      if (employee.firedOn) throw new ActionError("Увольнение уже оформлено.");
      if (employee.hiredOn && date < employee.hiredOn) throw new ActionError("Дата увольнения раньше даты приёма.");
      await client.query("update employees set fired_on = $3 where company_id = $1 and id = $2", [context.companyId, employee.id, date]);
      await revokeInvites(client, context.companyId, employee.id);
      if (employee.userId) {
        await client.query(
          "update profiles set disabled_at = coalesce(disabled_at, now()) where company_id = $1 and user_id = $2",
          [context.companyId, employee.userId],
        );
        await deleteUserSessions(employee.userId, client);
      }
      await recordAudit(
        context,
        {
          action: "employee.fire",
          entityType: "employee",
          entityId: employee.id,
          summary: `Увольнение: «${employee.fullName}» с ${date.split("-").reverse().join(".")}`,
          details: { firedOn: date, accessClosed: Boolean(employee.userId) },
        },
        client,
      );
      return null;
    });
  });
}

/** Takes a fired employee back. Access stays closed: it is opened separately. */
export async function rehireEmployee(id: string): Promise<ActionResult<null>> {
  return runAction("Employee rehire error", async () => {
    const context = await requirePermission("staff.manage");
    return withTransaction(async (client) => {
      const employee = await lockEmployee(client, context, id);
      if (!employee.firedOn) return null;
      await client.query("update employees set fired_on = null where company_id = $1 and id = $2", [context.companyId, employee.id]);
      await recordAudit(
        context,
        {
          action: "employee.rehire",
          entityType: "employee",
          entityId: employee.id,
          summary: `Сотрудник «${employee.fullName}» снова работает`,
          details: { changes: { firedOn: { from: employee.firedOn, to: null } } },
        },
        client,
      );
      return null;
    });
  });
}
