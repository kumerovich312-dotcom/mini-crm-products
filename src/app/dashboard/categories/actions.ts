"use server";

import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { ActionError, MANAGERS, requireCompany, requireRole } from "@/server/context";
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
    const { companyId } = await requireRole(MANAGERS);
    const value = cleanInput(input);
    const result = await getPool().query<Category>(
      `insert into categories (company_id, name, code, sort_order, is_active)
       values ($1, $2, $3, $4, $5) returning *`,
      [companyId, value.name, value.code, value.sortOrder, value.isActive],
    );
    return result.rows[0];
  });
}

export async function updateCategory(id: string, input: CategoryInput): Promise<ActionResult<Category>> {
  return runAction("Category update error", async () => {
    const { companyId } = await requireRole(MANAGERS);
    const value = cleanInput(input);
    const result = await getPool().query<Category>(
      `update categories set name = $3, code = $4, sort_order = $5, is_active = $6
       where id = $1 and company_id = $2 returning *`,
      [id, companyId, value.name, value.code, value.sortOrder, value.isActive],
    );
    if (!result.rows[0]) throw new ActionError("Категория не найдена.", 404);
    return result.rows[0];
  });
}

export async function setCategoryActive(id: string, isActive: boolean): Promise<ActionResult<null>> {
  return runAction("Category toggle error", async () => {
    const { companyId } = await requireRole(MANAGERS);
    const result = await getPool().query("update categories set is_active = $3 where id = $1 and company_id = $2", [
      id,
      companyId,
      Boolean(isActive),
    ]);
    if (result.rowCount !== 1) throw new ActionError("Категория не найдена.", 404);
    return null;
  });
}

/** Swaps the sort order of two categories of the current company. */
export async function swapCategoryOrder(firstId: string, secondId: string): Promise<ActionResult<null>> {
  return runAction("Category reorder error", async () => {
    const { companyId } = await requireRole(MANAGERS);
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
    const { companyId } = await requireRole(MANAGERS);
    const result = await getPool().query("delete from categories where id = $1 and company_id = $2", [id, companyId]);
    if (result.rowCount !== 1) throw new ActionError("Категория не найдена.", 404);
    return null;
  });
}
