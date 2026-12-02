"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import type { Category } from "@/types/database";

export type CategoryItem = Category & { productsCount: number };

export type CategoryInput = {
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
};

function cleanInput(input: CategoryInput) {
  const name = String(input.name ?? "").trim();
  const code = String(input.code ?? "").trim();
  const sortOrder = Number(input.sortOrder);
  if (!name) throw new ActionError("Название не должно быть пустым.");
  if (!/^\d{3}$/.test(code)) throw new ActionError("Код должен быть в формате 001, 002, 003.");
  if (!Number.isInteger(sortOrder)) throw new ActionError("Порядок должен быть целым числом.");
  return { name, code, sortOrder, isActive: Boolean(input.isActive) };
}

export async function listCategoriesWithCounts(): Promise<ActionResult<CategoryItem[]>> {
  return runAction("Categories list error", async () => {
    const { companyId } = await requireCompany();
    const result = await getPool().query<CategoryItem>(
      `select c.*, count(p.id)::int as "productsCount"
       from categories c
       left join products p on p.category_id = c.id and p.company_id = c.company_id
       where c.company_id = $1
       group by c.id
       order by c.sort_order asc, c.name asc`,
      [companyId],
    );
    return result.rows;
  });
}

export async function createCategory(input: CategoryInput): Promise<ActionResult<Category>> {
  return runAction("Category create error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const result = await client.query<Category>(
        `insert into categories (company_id, name, code, sort_order, is_active)
         values ($1, $2, $3, $4, $5) returning *`,
        [context.companyId, value.name, value.code, value.sortOrder, value.isActive],
      );
      const category = result.rows[0];
      await recordAudit(
        context,
        {
          action: "category.create",
          entityType: "category",
          entityId: category.id,
          summary: `Создана категория «${category.name}» (${category.code})`,
        },
        client,
      );
      return category;
    });
  });
}

export async function updateCategory(id: string, input: CategoryInput): Promise<ActionResult<Category>> {
  return runAction("Category update error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const before = await client.query<Category>(
        "select * from categories where id = $1 and company_id = $2 for update",
        [id, context.companyId],
      );
      if (!before.rows[0]) throw new ActionError("Категория не найдена.", 404);
      const result = await client.query<Category>(
        `update categories set name = $3, code = $4, sort_order = $5, is_active = $6
         where id = $1 and company_id = $2 returning *`,
        [id, context.companyId, value.name, value.code, value.sortOrder, value.isActive],
      );
      const category = result.rows[0];
      const old = before.rows[0];
      const changes = diffFields(
        { name: old.name, code: old.code, sort_order: old.sort_order, is_active: old.is_active },
        { name: category.name, code: category.code, sort_order: category.sort_order, is_active: category.is_active },
      );
      if (Object.keys(changes).length > 0) {
        await recordAudit(
          context,
          {
            action: "category.update",
            entityType: "category",
            entityId: category.id,
            summary: `Изменена категория «${category.name}»`,
            details: { changes },
          },
          client,
        );
      }
      return category;
    });
  });
}

export async function setCategoryActive(id: string, isActive: boolean): Promise<ActionResult<null>> {
  return runAction("Category toggle error", async () => {
    const context = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const result = await client.query<{ name: string }>(
        "update categories set is_active = $3 where id = $1 and company_id = $2 returning name",
        [id, context.companyId, Boolean(isActive)],
      );
      if (result.rowCount !== 1) throw new ActionError("Категория не найдена.", 404);
      await recordAudit(
        context,
        {
          action: "category.update",
          entityType: "category",
          entityId: id,
          summary: `Категория «${result.rows[0].name}» ${isActive ? "включена" : "выключена"}`,
          details: { changes: { is_active: { from: !isActive, to: Boolean(isActive) } } },
        },
        client,
      );
    });
    return null;
  });
}

/** Swaps the sort order of two categories of the current company. Not logged: order only. */
export async function swapCategoryOrder(firstId: string, secondId: string): Promise<ActionResult<null>> {
  return runAction("Category reorder error", async () => {
    const { companyId } = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const rows = await client.query<{ id: string; sort_order: number }>(
        "select id, sort_order from categories where company_id = $1 and id = any($2::uuid[]) for update",
        [companyId, [firstId, secondId]],
      );
      if (rows.rowCount !== 2) throw new ActionError("Категория не найдена.", 404);
      const [a, b] = rows.rows;
      await client.query("update categories set sort_order = $3 where id = $1 and company_id = $2", [a.id, companyId, b.sort_order]);
      await client.query("update categories set sort_order = $3 where id = $1 and company_id = $2", [b.id, companyId, a.sort_order]);
    });
    return null;
  });
}

export async function deleteCategory(id: string): Promise<ActionResult<null>> {
  return runAction("Category delete error", async () => {
    const context = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const result = await client.query<{ name: string; code: string }>(
        "delete from categories where id = $1 and company_id = $2 returning name, code",
        [id, context.companyId],
      );
      if (result.rowCount !== 1) throw new ActionError("Категория не найдена.", 404);
      const { name, code } = result.rows[0];
      await recordAudit(
        context,
        { action: "category.delete", entityType: "category", entityId: id, summary: `Удалена категория «${name}» (${code})` },
        client,
      );
    });
    return null;
  });
}
