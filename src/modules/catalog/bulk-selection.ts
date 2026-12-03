import type { PoolClient } from "pg";

import { MAX_BULK_PRODUCTS, type BulkSelection } from "@/modules/catalog/bulk";
import { cleanProductFilters } from "@/modules/catalog/product-filters";
import { searchProductIds } from "@/modules/catalog/product-search";
import { ActionError } from "@/server/context";

// What a bulk action of the products list acts on. No "use server": bulk.actions.ts and
// ai-bulk.actions.ts call it inside their transactions.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The chosen products' ids: the ticked rows, or the list as filtered now. */
export async function resolveSelection(client: PoolClient, companyId: string, selection: BulkSelection): Promise<string[]> {
  let ids: string[];
  if (selection?.kind === "filter") {
    const found = await searchProductIds(companyId, cleanProductFilters(selection.filters), { limit: MAX_BULK_PRODUCTS }, client);
    if (found.total > MAX_BULK_PRODUCTS) {
      throw new ActionError(
        `В списке ${found.total.toLocaleString("ru-RU")} товаров, за раз — не больше ` +
          `${MAX_BULK_PRODUCTS.toLocaleString("ru-RU")}. Сузьте список фильтрами.`,
      );
    }
    if (Number(selection.expected) !== found.total) {
      throw new ActionError("Список товаров изменился, пока вы выбирали. Обновите страницу и выберите ещё раз.");
    }
    ids = found.ids;
  } else if (selection?.kind === "ids" && Array.isArray(selection.ids)) {
    if (selection.ids.length > MAX_BULK_PRODUCTS) {
      throw new ActionError(`За раз — не больше ${MAX_BULK_PRODUCTS.toLocaleString("ru-RU")} товаров.`);
    }
    ids = [...new Set(selection.ids.map((id) => String(id ?? "").trim()))];
    if (ids.some((id) => !UUID_PATTERN.test(id))) throw new ActionError("Товар не найден. Обновите страницу.", 404);
  } else {
    throw new ActionError("Не выбрано ни одного товара.");
  }
  if (ids.length === 0) throw new ActionError("Не выбрано ни одного товара.");
  return ids;
}
