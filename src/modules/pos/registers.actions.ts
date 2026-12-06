"use server";

// «Настройки → Кассы»: the tills of the shops and the computers they work on. Every function is a public
// entry point: it checks the rights, validates the input and runs in runAction(). A computer is bound
// to a till only from the till app (/kassa), by an owner or admin with their phone and password.

import type { PoolClient } from "pg";

import { APP_TIME_ZONE, todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import { createRegister, listRegisters, type RegisterRow } from "@/modules/pos/devices";
import { listPointDisplays, type PointDisplayRow } from "@/modules/pos/display";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 60;

export type RegistersPageData = {
  registers: RegisterRow[];
  points: Array<{ id: string; name: string }>;
  /** The customer display of each working point. */
  displays: PointDisplayRow[];
  today: string;
  /** Server time when the page was read: «на связи N мин назад» counts from it. */
  now: string;
  unit: string;
  rights: { manage: true };
};

function requireId(value: unknown, message = "Касса не найдена."): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError(message, 404);
  return value;
}

function cleanName(value: unknown): string {
  if (typeof value !== "string") throw new ActionError("Укажите название кассы.");
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) throw new ActionError("Укажите название кассы.");
  if (name.length > NAME_MAX) throw new ActionError(`Название кассы — не больше ${NAME_MAX} символов.`);
  return name;
}

type LockedRegister = { id: string; code: string; name: string; archived: boolean; point_name: string; point_archived: boolean };

/** The till with its row locked for the change. */
async function lockRegister(client: PoolClient, companyId: string, registerId: string): Promise<LockedRegister> {
  const result = await client.query<LockedRegister>(
    `select r.id, r.code, r.name, r.archived_at is not null as archived, w.name as point_name, w.archived_at is not null as point_archived
     from pos_registers r
     join warehouses w on w.id = r.warehouse_id and w.company_id = r.company_id
     where r.company_id = $1 and r.id = $2
     for update of r`,
    [companyId, registerId],
  );
  const row = result.rows[0];
  if (!row) throw new ActionError("Касса не найдена.", 404);
  return row;
}

export async function loadRegistersPage(): Promise<ActionResult<RegistersPageData>> {
  return runAction("Registers page load error", async () => {
    const context = await requirePermission("pos.registers");
    const pool = getPool();
    const [registers, points, company, displays] = await Promise.all([
      listRegisters(pool, context.companyId, todayInAppZone(), APP_TIME_ZONE),
      pool.query<{ id: string; name: string }>(
        "select id, name from warehouses where company_id = $1 and archived_at is null order by sort_order, name",
        [context.companyId],
      ),
      getCompany(context.companyId),
      listPointDisplays(pool, context.companyId),
    ]);
    return {
      registers,
      points: points.rows,
      displays,
      today: todayInAppZone(),
      now: new Date().toISOString(),
      unit: currencyLabel(company.currency),
      rights: { manage: true },
    };
  });
}

export async function createRegisterAction(input: {
  warehouseId: string;
  name?: string | null;
}): Promise<ActionResult<{ id: string; code: string; name: string }>> {
  return runAction("Register create error", async () => {
    const context = await requirePermission("pos.registers");
    const warehouseId = requireId(input?.warehouseId, "Выберите точку.");
    const rawName = typeof input?.name === "string" ? input.name.trim() : "";
    const name = rawName ? cleanName(rawName) : null;
    // createRegister() writes the audit record itself.
    return withTransaction((client) => createRegister(client, context, { warehouseId, name }));
  });
}

export async function renameRegister(id: string, name: string): Promise<ActionResult<{ name: string }>> {
  return runAction("Register rename error", async () => {
    const context = await requirePermission("pos.registers");
    const registerId = requireId(id);
    const next = cleanName(name);
    return withTransaction(async (client) => {
      const register = await lockRegister(client, context.companyId, registerId);
      if (register.name === next) return { name: next };
      await client.query("update pos_registers set name = $3 where company_id = $1 and id = $2", [context.companyId, registerId, next]);
      await recordAudit(
        context,
        {
          action: "pos_register.update",
          entityType: "pos_register",
          entityId: registerId,
          summary: `Касса «${register.name}» (чеки ${register.code}) переименована в «${next}»`,
          details: { code: register.code, changes: { name: { from: register.name, to: next } } },
        },
        client,
      );
      return { name: next };
    });
  });
}

/** Archiving also unbinds its computer: the till disappears from the till app. */
export async function setRegisterArchived(id: string, archived: boolean): Promise<ActionResult<{ archived: boolean }>> {
  return runAction("Register archive error", async () => {
    const context = await requirePermission("pos.registers");
    const registerId = requireId(id);
    if (typeof archived !== "boolean") throw new ActionError("Некорректное значение.");
    return withTransaction(async (client) => {
      const register = await lockRegister(client, context.companyId, registerId);
      if (register.archived === archived) return { archived };
      if (!archived && register.point_archived) {
        throw new ActionError(`Точка «${register.point_name}» в архиве. Сначала верните точку.`);
      }
      let unbound = 0;
      if (archived) {
        const revoked = await client.query(
          "update pos_devices set revoked_at = now() where company_id = $1 and register_id = $2 and revoked_at is null",
          [context.companyId, registerId],
        );
        unbound = revoked.rowCount ?? 0;
      }
      await client.query(
        "update pos_registers set archived_at = case when $3::boolean then now() else null end where company_id = $1 and id = $2",
        [context.companyId, registerId, archived],
      );
      await recordAudit(
        context,
        {
          action: archived ? "pos_register.archive" : "pos_register.restore",
          entityType: "pos_register",
          entityId: registerId,
          summary: archived
            ? `Касса «${register.name}» (${register.point_name}) убрана в архив${unbound > 0 ? ", компьютер отвязан" : ""}`
            : `Касса «${register.name}» (${register.point_name}) возвращена из архива`,
          details: {
            code: register.code,
            name: register.name,
            point: register.point_name,
            changes: { archived: { from: register.archived, to: archived } },
            ...(archived ? { deviceUnbound: unbound > 0 } : {}),
          },
        },
        client,
      );
      return { archived };
    });
  });
}

/** The computer was lost or replaced: it can no longer sell for the till; receipts it already made still arrive. */
export async function unbindRegisterDevice(id: string): Promise<ActionResult<null>> {
  return runAction("Register unbind error", async () => {
    const context = await requirePermission("pos.registers");
    const registerId = requireId(id);
    return withTransaction(async (client) => {
      const register = await lockRegister(client, context.companyId, registerId);
      const revoked = await client.query<{ id: string; label: string | null; bound_by_name: string }>(
        `update pos_devices set revoked_at = now()
         where company_id = $1 and register_id = $2 and revoked_at is null
         returning id, label, bound_by_name`,
        [context.companyId, registerId],
      );
      const device = revoked.rows[0];
      if (!device) throw new ActionError(`К кассе «${register.name}» компьютер не привязан.`);
      await recordAudit(
        context,
        {
          action: "pos_device.unbind",
          entityType: "pos_register",
          entityId: registerId,
          summary: `Компьютер${device.label ? ` «${device.label}»` : ""} отвязан от кассы «${register.name}» (${register.point_name})`,
          details: { code: register.code, register: register.name, deviceId: device.id, label: device.label, boundBy: device.bound_by_name },
        },
        client,
      );
      return null;
    });
  });
}
