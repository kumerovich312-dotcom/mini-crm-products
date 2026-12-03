"use server";

import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";
import { has } from "@/server/permissions";
import { WAREHOUSE_KINDS, WAREHOUSE_KIND_LABELS, type WarehouseKind, type WarehouseRow } from "@/modules/stock/types";
import { getWarehouse, listWarehouseRows } from "@/modules/stock/warehouses";
import { getCompany } from "@/modules/catalog/queries";
import { deskState, removeUnusedDesk } from "@/modules/money/places";
import { currencyLabel, formatAmount } from "@/lib/money";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WarehousesPageData = {
  rows: WarehouseRow[];
  canManage: boolean;
  canSeeCost: boolean;
  currency: string;
};

export type WarehouseInput = {
  id?: string | null;
  name: string;
  kind: WarehouseKind;
  address: string;
  phone: string;
  sellsHere: boolean;
  botMentions: boolean;
};

function requireId(id: unknown): string {
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new ActionError("Точка не найдена.", 404);
  return id;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return null;
  if (text.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return text;
}

/** Points with what lies there, for «Склады и точки». */
export async function loadWarehousesPage(): Promise<ActionResult<WarehousesPageData>> {
  return runAction("Warehouses load error", async () => {
    const context = await requirePermission("stock.view");
    const canSeeCost = has(context, "stock.cost");
    const [rows, company] = await Promise.all([listWarehouseRows(context.companyId), getCompany(context.companyId)]);
    return {
      currency: company.currency,
      rows: canSeeCost ? rows : rows.map((row) => ({ ...row, value: null, unknownCost: 0 })),
      canManage: has(context, "stock.warehouses"),
      canSeeCost,
    };
  });
}

/** Adds a point or changes its name, type, address, phone and switches. */
export async function saveWarehouse(input: WarehouseInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Warehouse save error", async () => {
    const context = await requirePermission("stock.warehouses");
    const name = optionalText(input?.name, "Название", 100);
    if (!name) throw new ActionError("Укажите название точки, например «Магазин на Токтогула».");
    if (!WAREHOUSE_KINDS.includes(input.kind)) throw new ActionError("Выберите, что это: магазин, склад или пункт выдачи.");
    const values = {
      name,
      kind: input.kind,
      address: optionalText(input.address, "Адрес", 300),
      phone: optionalText(input.phone, "Телефон", 40),
      sellsHere: input.sellsHere === true,
      botMentions: input.botMentions === true,
    };

    return withTransaction(async (client) => {
      if (!input.id) {
        const created = await client.query<{ id: string }>(
          `insert into warehouses (company_id, name, kind, address, phone, sells_here, bot_mentions, sort_order)
           values ($1, $2, $3, $4, $5, $6, $7,
                   (select coalesce(max(sort_order), 0) + 1 from warehouses where company_id = $1))
           returning id`,
          [context.companyId, values.name, values.kind, values.address, values.phone, values.sellsHere, values.botMentions],
        );
        const id = created.rows[0].id;
        await recordAudit(
          context,
          {
            action: "warehouse.create",
            entityType: "warehouse",
            entityId: id,
            summary: `Добавлена точка «${values.name}» (${WAREHOUSE_KIND_LABELS[values.kind].toLowerCase()})`,
            details: { after: values },
          },
          client,
        );
        return { id };
      }

      const id = requireId(input.id);
      const before = await getWarehouse(context.companyId, id, client, true);
      if (!before) throw new ActionError("Точка не найдена.", 404);
      await client.query(
        `update warehouses
         set name = $3, kind = $4, address = $5, phone = $6, sells_here = $7, bot_mentions = $8
         where company_id = $1 and id = $2`,
        [context.companyId, id, values.name, values.kind, values.address, values.phone, values.sellsHere, values.botMentions],
      );
      const changes = diffFields(
        {
          name: before.name,
          kind: before.kind,
          address: before.address,
          phone: before.phone,
          sellsHere: before.sellsHere,
          botMentions: before.botMentions,
        },
        values,
      );
      if (Object.keys(changes).length > 0) {
        await recordAudit(
          context,
          {
            action: "warehouse.update",
            entityType: "warehouse",
            entityId: id,
            summary: `Изменена точка «${values.name}»`,
            details: { changes },
          },
          client,
        );
      }
      return { id };
    });
  });
}

/** Makes the point the main one: new documents and sales use it by default. */
export async function setMainWarehouse(id: string): Promise<ActionResult<null>> {
  return runAction("Warehouse main error", async () => {
    const context = await requirePermission("stock.warehouses");
    const target = requireId(id);
    return withTransaction(async (client) => {
      const points = await client.query<{ id: string; name: string; is_main: boolean; archived_at: string | null }>(
        "select id, name, is_main, archived_at from warehouses where company_id = $1 order by id for update",
        [context.companyId],
      );
      const next = points.rows.find((row) => row.id === target);
      if (!next) throw new ActionError("Точка не найдена.", 404);
      if (next.archived_at) throw new ActionError("Точка в архиве. Сначала верните её из архива.");
      if (next.is_main) return null;
      const previous = points.rows.find((row) => row.is_main);
      await client.query("update warehouses set is_main = false where company_id = $1 and is_main", [context.companyId]);
      await client.query("update warehouses set is_main = true where company_id = $1 and id = $2", [context.companyId, target]);
      await recordAudit(
        context,
        {
          action: "warehouse.main",
          entityType: "warehouse",
          entityId: target,
          summary: `Основная точка: «${next.name}»${previous ? ` вместо «${previous.name}»` : ""}`,
          details: { changes: { main: { from: previous?.name ?? null, to: next.name } } },
        },
        client,
      );
      return null;
    });
  });
}

/** New order of the active points (the same order as the columns in «Остатки»). */
export async function reorderWarehouses(ids: string[]): Promise<ActionResult<null>> {
  return runAction("Warehouse reorder error", async () => {
    const context = await requirePermission("stock.warehouses");
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500) throw new ActionError("Некорректный порядок точек.");
    const wanted = ids.map(requireId);
    return withTransaction(async (client) => {
      const active = await client.query<{ id: string; name: string }>(
        "select id, name from warehouses where company_id = $1 and archived_at is null order by sort_order, name for update",
        [context.companyId],
      );
      const known = new Set(active.rows.map((row) => row.id));
      if (wanted.length !== known.size || new Set(wanted).size !== wanted.length || wanted.some((id) => !known.has(id))) {
        throw new ActionError("Список точек изменился. Обновите страницу.", 409);
      }
      const before = active.rows.map((row) => row.name);
      await client.query(
        `update warehouses w set sort_order = o.position
         from unnest($2::uuid[]) with ordinality as o(id, position)
         where w.company_id = $1 and w.id = o.id`,
        [context.companyId, wanted],
      );
      const names = new Map(active.rows.map((row) => [row.id, row.name]));
      const after = wanted.map((id) => names.get(id) ?? "");
      await recordAudit(
        context,
        {
          action: "warehouse.reorder",
          entityType: "warehouse",
          entityId: null,
          summary: `Новый порядок точек: ${after.join(", ")}`.slice(0, 500),
          details: { changes: { order: { from: before, to: after } } },
        },
        client,
      );
      return null;
    });
  });
}

/** Archive: the point disappears from lists and new documents; its history stays. */
export async function archiveWarehouse(id: string): Promise<ActionResult<null>> {
  return runAction("Warehouse archive error", async () => {
    const context = await requirePermission("stock.warehouses");
    const target = requireId(id);
    return withTransaction(async (client) => {
      const point = await getWarehouse(context.companyId, target, client, true);
      if (!point) throw new ActionError("Точка не найдена.", 404);
      if (point.archivedAt) return null;
      if (point.isMain) throw new ActionError("Основную точку нельзя убрать в архив. Сначала сделайте основной другую.");
      const state = await client.query<{ quantity: string; reserved: string; drafts: number }>(
        `select coalesce((select sum(quantity) from stock_balances where company_id = $1 and warehouse_id = $2), 0) as quantity,
                coalesce((select sum(reserved) from stock_balances where company_id = $1 and warehouse_id = $2), 0) as reserved,
                (select count(*)::int from stock_documents
                 where company_id = $1 and status = 'draft' and (warehouse_id = $2 or to_warehouse_id = $2)) as drafts`,
        [context.companyId, target],
      );
      const { quantity, reserved, drafts } = state.rows[0];
      if (Number(quantity) > 0 || Number(reserved) > 0) {
        throw new ActionError(
          `На точке ещё ${Number(quantity)} шт. Сначала переместите товар на другую точку или спишите его.`,
        );
      }
      if (drafts > 0) throw new ActionError(`По точке есть черновики документов (${drafts}). Проведите или удалите их.`);
      const desk = await deskState(client, context.companyId, target);
      if (desk.balance > 0) {
        const unit = currencyLabel((await getCompany(context.companyId)).currency);
        throw new ActionError(
          `В кассе точки ещё ${formatAmount(desk.balance)} ${unit}. Сначала переведите деньги в другую кассу или на счёт («Касса» → «Перевод»).`,
        );
      }
      if (desk.shiftOpen) throw new ActionError("На кассе точки открыта смена. Сначала закройте её.");
      await client.query("update warehouses set archived_at = now() where company_id = $1 and id = $2", [context.companyId, target]);
      await recordAudit(
        context,
        {
          action: "warehouse.archive",
          entityType: "warehouse",
          entityId: target,
          summary: `Точка «${point.name}» убрана в архив`,
          details: {},
        },
        client,
      );
      return null;
    });
  });
}

export async function restoreWarehouse(id: string): Promise<ActionResult<null>> {
  return runAction("Warehouse restore error", async () => {
    const context = await requirePermission("stock.warehouses");
    const target = requireId(id);
    return withTransaction(async (client) => {
      const point = await getWarehouse(context.companyId, target, client, true);
      if (!point) throw new ActionError("Точка не найдена.", 404);
      if (!point.archivedAt) return null;
      await client.query(
        `update warehouses
         set archived_at = null,
             sort_order = (select coalesce(max(sort_order), 0) + 1 from warehouses where company_id = $1 and archived_at is null)
         where company_id = $1 and id = $2`,
        [context.companyId, target],
      );
      await recordAudit(
        context,
        {
          action: "warehouse.restore",
          entityType: "warehouse",
          entityId: target,
          summary: `Точка «${point.name}» возвращена из архива`,
          details: {},
        },
        client,
      );
      return null;
    });
  });
}

/** Deletes a point that no document ever used (added by mistake). */
export async function deleteWarehouse(id: string): Promise<ActionResult<null>> {
  return runAction("Warehouse delete error", async () => {
    const context = await requirePermission("stock.warehouses");
    const target = requireId(id);
    return withTransaction(async (client) => {
      const point = await getWarehouse(context.companyId, target, client, true);
      if (!point) throw new ActionError("Точка не найдена.", 404);
      if (point.isMain) throw new ActionError("Основную точку нельзя удалить.");
      const used = await client.query(
        `select 1 from stock_documents where company_id = $1 and (warehouse_id = $2 or to_warehouse_id = $2) limit 1`,
        [context.companyId, target],
      );
      if (used.rowCount) throw new ActionError("По этой точке есть документы — её нельзя удалить, только убрать в архив.");
      await removeUnusedDesk(client, context.companyId, target);
      await client.query("delete from warehouses where company_id = $1 and id = $2", [context.companyId, target]);
      await recordAudit(
        context,
        {
          action: "warehouse.delete",
          entityType: "warehouse",
          entityId: target,
          summary: `Удалена точка «${point.name}»`,
          details: { before: point },
        },
        client,
      );
      return null;
    });
  });
}
