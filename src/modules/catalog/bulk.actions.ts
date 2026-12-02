"use server";

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import {
  BULK_STATUS_LABELS,
  MAX_BULK_KEYWORDS,
  MAX_BULK_PRODUCTS,
  MAX_KEYWORD_LENGTH,
  applyPriceChange,
  priceChangeLabel,
  type BulkResult,
  type BulkSelection,
  type BulkStatus,
  type PriceChange,
} from "@/modules/catalog/bulk";
import { categoryPathLabel, flattenCategoryTree } from "@/modules/catalog/category-tree";
import { cleanProductFilters } from "@/modules/catalog/product-filters";
import { searchProductIds } from "@/modules/catalog/product-search";
import { listCategories } from "@/modules/catalog/queries";
import { namesList, productsWithStockHistory } from "@/modules/stock/catalog-stock";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAuditMany, type AuditEntry } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import type { ProductStatus } from "@/types/database";

// Bulk actions of the products list: category, status, the bot, prices, keywords, delete.
// Each one runs in one transaction with the products locked, and writes one log row per product,
// so the product's "История" shows it like a change made in the card.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXAMPLES = 3;

type LockedProduct = {
  id: string;
  name: string;
  sku: string;
  category_id: string | null;
  status: ProductStatus;
  is_visible_in_api: boolean;
  price: string;
  keywords: string[];
};

const money = (value: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
const label = (product: { name: string; sku: string }) => `«${product.name}» (${product.sku})`;

/** The chosen products' ids: the ticked rows, or the list as filtered now. */
async function resolveSelection(client: PoolClient, companyId: string, selection: BulkSelection): Promise<string[]> {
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

/** The products, locked until the end of the transaction. Products deleted meanwhile are not there. */
async function lockProducts(client: PoolClient, companyId: string, ids: string[]) {
  const result = await client.query<LockedProduct>(
    `select id, name, sku, category_id, status, is_visible_in_api, price::text as price, keywords
     from products where company_id = $1 and id = any($2::uuid[])
     order by id
     for update`,
    [companyId, ids],
  );
  return result.rows;
}

function skip(reason: string, products: Array<{ name: string }>) {
  return products.length > 0 ? [{ reason, count: products.length, examples: products.slice(0, EXAMPLES).map((p) => p.name) }] : [];
}

/** Starts a bulk action: permission, selection, locked products and the id that ties its log rows. */
async function bulkAction<T>(
  permission: Parameters<typeof requirePermission>[0],
  selection: BulkSelection,
  body: (input: { context: CompanyContext; client: PoolClient; products: LockedProduct[]; bulkId: string }) => Promise<T>,
) {
  const context = await requirePermission(permission);
  return withTransaction(async (client) => {
    const ids = await resolveSelection(client, context.companyId, selection);
    const products = await lockProducts(client, context.companyId, ids);
    if (products.length === 0) throw new ActionError("Выбранных товаров уже нет. Обновите страницу.", 404);
    return body({ context, client, products, bulkId: randomUUID() });
  });
}

function productEntry(
  product: { id: string },
  bulkId: string,
  summary: string,
  details: Record<string, unknown>,
  action: AuditEntry["action"] = "product.update",
): AuditEntry {
  return { action, entityType: "product", entityId: product.id, summary, details: { ...details, bulk: bulkId } };
}

/** Moves the products to another category (or out of every category). */
export async function bulkSetCategory(selection: BulkSelection, categoryId: string | null): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk category error", () =>
    bulkAction("catalog.edit", selection, async ({ context, client, products, bulkId }) => {
      const target = categoryId ? String(categoryId) : null;
      if (target && !UUID_PATTERN.test(target)) throw new ActionError("Категория не найдена. Обновите страницу.", 404);
      const tree = flattenCategoryTree(await listCategories(context.companyId));
      const paths = new Map(tree.map((row) => [row.id, categoryPathLabel(row)]));
      if (target && !paths.has(target)) throw new ActionError("Категория не найдена. Обновите страницу.", 404);
      const pathOf = (id: string | null) => (id ? (paths.get(id) ?? "—") : "Без категории");

      // Sizes and colours of the variants must stay characteristics of the product's category.
      const blocked = await client.query<{ id: string }>(
        `select distinct v.product_id as id
         from product_variants v
         cross join lateral jsonb_object_keys(v.options) as k(field_id)
         where v.company_id = $1 and v.product_id = any($2::uuid[])
           and not exists (select 1 from catalog_category_field_ids($1, $3::uuid) a where a = k.field_id::uuid)`,
        [context.companyId, products.map((product) => product.id), target],
      );
      const blockedIds = new Set(blocked.rows.map((row) => row.id));
      const already = products.filter((product) => product.category_id === target);
      const withVariants = products.filter((product) => product.category_id !== target && blockedIds.has(product.id));
      const moving = products.filter((product) => product.category_id !== target && !blockedIds.has(product.id));

      if (moving.length > 0) {
        await client.query("update products set category_id = $3 where company_id = $1 and id = any($2::uuid[])", [
          context.companyId,
          moving.map((product) => product.id),
          target,
        ]);
        await recordAuditMany(
          context,
          moving.map((product) =>
            productEntry(product, bulkId, `Товар ${label(product)} перенесён: ${pathOf(product.category_id)} → ${pathOf(target)}`, {
              changes: { category: { from: pathOf(product.category_id), to: pathOf(target) } },
            }),
          ),
          client,
        );
      }
      return {
        changed: moving.length,
        skipped: [
          ...skip("уже в этой категории", already),
          ...skip("варианты различаются по характеристике, которой нет в новой категории", withVariants),
        ],
      };
    }),
  );
}

/** Active, draft or hidden. Hidden products and drafts are not shown to the bot. */
export async function bulkSetStatus(selection: BulkSelection, status: BulkStatus): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk status error", () =>
    bulkAction("catalog.edit", selection, async ({ context, client, products, bulkId }) => {
      if (!(status in BULK_STATUS_LABELS)) throw new ActionError("Выберите статус.");
      const already = products.filter((product) => product.status === status);
      const changing = products.filter((product) => product.status !== status);
      const statusLabel = (value: ProductStatus) =>
        value === "out_of_stock" ? "Нет в наличии" : BULK_STATUS_LABELS[value as BulkStatus];

      if (changing.length > 0) {
        await client.query(
          `update products
           set status = $3, is_visible_in_api = case when $3 in ('hidden', 'draft') then false else is_visible_in_api end
           where company_id = $1 and id = any($2::uuid[])`,
          [context.companyId, changing.map((product) => product.id), status],
        );
        await recordAuditMany(
          context,
          changing.map((product) =>
            productEntry(
              product,
              bulkId,
              `Статус товара ${label(product)}: ${statusLabel(product.status)} → ${BULK_STATUS_LABELS[status]}`,
              { changes: { status: { from: product.status, to: status } } },
            ),
          ),
          client,
        );
      }
      return { changed: changing.length, skipped: skip(`уже «${BULK_STATUS_LABELS[status]}»`, already) };
    }),
  );
}

/** Shows the products to the bot and the API, or hides them. Drafts and hidden products are left as they are. */
export async function bulkSetBotVisibility(selection: BulkSelection, visible: boolean): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk bot visibility error", () =>
    bulkAction("catalog.edit", selection, async ({ context, client, products, bulkId }) => {
      const show = Boolean(visible);
      const notActive = products.filter((product) => product.status === "hidden" || product.status === "draft");
      const eligible = products.filter((product) => product.status !== "hidden" && product.status !== "draft");
      const already = eligible.filter((product) => product.is_visible_in_api === show);
      const changing = eligible.filter((product) => product.is_visible_in_api !== show);

      if (changing.length > 0) {
        await client.query("update products set is_visible_in_api = $3 where company_id = $1 and id = any($2::uuid[])", [
          context.companyId,
          changing.map((product) => product.id),
          show,
        ]);
        await recordAuditMany(
          context,
          changing.map((product) =>
            productEntry(
              product,
              bulkId,
              `Товар ${label(product)} ${show ? "показывается боту и в API" : "скрыт от бота и API"}`,
              { changes: { is_visible_in_api: { from: !show, to: show } } },
            ),
          ),
          client,
        );
      }
      return {
        changed: changing.length,
        skipped: [
          ...(show ? skip("черновик или скрыт — сначала сделайте товар активным", notActive) : []),
          ...skip(show ? "бот уже видит" : "бот уже не видит", already),
        ],
      };
    }),
  );
}

function cleanPriceChange(change: PriceChange): PriceChange {
  const value = Number(change?.value);
  if (!Number.isFinite(value)) throw new ActionError("Впишите число.");
  if (!["1", "10", "100", "0.01"].includes(change?.rounding)) throw new ActionError("Выберите округление.");
  if (change.mode === "percent") {
    if (value === 0 || value < -99 || value > 1000) throw new ActionError("Процент — от −99 до +1000, не ноль.");
  } else if (change.mode === "amount") {
    if (value === 0 || Math.abs(value) > 100_000_000) throw new ActionError("Впишите, на сколько сом изменить цену.");
  } else if (change.mode === "set") {
    if (value < 0 || value > 1_000_000_000) throw new ActionError("Цена — не меньше нуля.");
  } else {
    throw new ActionError("Выберите, как менять цену.");
  }
  return { mode: change.mode, value, rounding: change.rounding };
}

/**
 * Changes the price of the products and the own prices of their variants by one rule.
 * The old (crossed-out) price stays; it is shown only while above the new price.
 */
export async function bulkChangePrice(selection: BulkSelection, rawChange: PriceChange): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk price error", () =>
    bulkAction("catalog.bulk_price", selection, async ({ context, client, products, bulkId }) => {
      const change = cleanPriceChange(rawChange);
      const variants = await client.query<{ id: string; product_id: string; price: string }>(
        `select id, product_id, price::text as price from product_variants
         where company_id = $1 and product_id = any($2::uuid[]) and price is not null
         order by id
         for update`,
        [context.companyId, products.map((product) => product.id)],
      );

      const belowZero: LockedProduct[] = [];
      const productPrices = new Map<string, number>();
      for (const product of products) {
        const next = applyPriceChange(Number(product.price), change);
        if (next === null) belowZero.push(product);
        else if (next !== Number(product.price)) productPrices.set(product.id, next);
      }
      // null: the variant drops its own price and follows the product's.
      const variantPrices = new Map<string, { productId: string; price: number | null }>();
      for (const variant of variants.rows) {
        // "Новая цена" is one price for the whole product, so its variants stop having their own.
        if (change.mode === "set") {
          variantPrices.set(variant.id, { productId: variant.product_id, price: null });
          continue;
        }
        const next = applyPriceChange(Number(variant.price), change);
        const product = products.find((item) => item.id === variant.product_id)!;
        if (next === null) {
          if (!belowZero.includes(product)) belowZero.push(product);
        } else if (next !== Number(variant.price)) {
          variantPrices.set(variant.id, { productId: variant.product_id, price: next });
        }
      }
      if (belowZero.length > 0) {
        throw new ActionError(
          `У ${belowZero.length} товаров цена стала бы меньше нуля: ` +
            belowZero
              .slice(0, EXAMPLES)
              .map((product) => `«${product.name}»`)
              .join(", ") +
            (belowZero.length > EXAMPLES ? " и других" : "") +
            ". Уберите их из выбора или измените правило.",
        );
      }

      if (productPrices.size > 0) {
        await client.query(
          `update products p set price = v.price
           from unnest($2::uuid[], $3::numeric[]) as v(id, price)
           where p.company_id = $1 and p.id = v.id`,
          [context.companyId, [...productPrices.keys()], [...productPrices.values()]],
        );
      }
      if (variantPrices.size > 0) {
        await client.query(
          `update product_variants pv set price = v.price
           from unnest($2::uuid[], $3::numeric[]) as v(id, price)
           where pv.company_id = $1 and pv.id = v.id`,
          [context.companyId, [...variantPrices.keys()], [...variantPrices.values()].map((item) => item.price)],
        );
      }

      const variantCounts = new Map<string, number>();
      for (const item of variantPrices.values()) variantCounts.set(item.productId, (variantCounts.get(item.productId) ?? 0) + 1);
      const changed = products.filter((product) => productPrices.has(product.id) || variantCounts.has(product.id));
      const rule = priceChangeLabel(change);
      await recordAuditMany(
        context,
        changed.map((product) => {
          const next = productPrices.get(product.id);
          const variantsChanged = variantCounts.get(product.id) ?? 0;
          const priceText = next === undefined ? "цена товара та же" : `${money(Number(product.price))} → ${money(next)}`;
          return productEntry(
            product,
            bulkId,
            `Цена товара ${label(product)}: ${priceText} (${rule})` +
              (variantsChanged === 0
                ? ""
                : change.mode === "set"
                  ? `, свои цены вариантов сброшены: ${variantsChanged}`
                  : `, своих цен вариантов: ${variantsChanged}`),
            {
              changes: next === undefined ? {} : { price: { from: Number(product.price), to: next } },
              rule: { mode: change.mode, value: change.value, rounding: change.rounding },
              variants_changed: variantsChanged,
            },
          );
        }),
        client,
      );
      return {
        changed: changed.length,
        skipped: skip("цена не изменилась", products.filter((product) => !changed.includes(product))),
      };
    }),
  );
}

function cleanKeywords(raw: string[]) {
  const words: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    const word = String(item ?? "").replace(/\s+/g, " ").trim();
    if (!word) continue;
    if (word.length > MAX_KEYWORD_LENGTH) throw new ActionError(`«${word.slice(0, 20)}…» — не длиннее ${MAX_KEYWORD_LENGTH} знаков.`);
    if (seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
  }
  if (words.length === 0) throw new ActionError("Впишите хотя бы одно слово.");
  if (words.length > MAX_BULK_KEYWORDS) throw new ActionError(`За раз — не больше ${MAX_BULK_KEYWORDS} слов.`);
  return words;
}

/** Adds words to the keywords of the products; words a product already has are not repeated. */
export async function bulkAddKeywords(selection: BulkSelection, rawWords: string[]): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk keywords error", () =>
    bulkAction("catalog.edit", selection, async ({ context, client, products, bulkId }) => {
      const words = cleanKeywords(rawWords);
      const updates: Array<{ product: LockedProduct; added: string[]; keywords: string[] }> = [];
      for (const product of products) {
        const have = new Set(product.keywords.map((word) => word.toLowerCase()));
        const added = words.filter((word) => !have.has(word.toLowerCase()));
        if (added.length > 0) updates.push({ product, added, keywords: [...product.keywords, ...added] });
      }

      if (updates.length > 0) {
        await client.query(
          `update products p set keywords = array(select jsonb_array_elements_text(v.keywords))
           from jsonb_to_recordset($2::jsonb) as v(id uuid, keywords jsonb)
           where p.company_id = $1 and p.id = v.id`,
          [context.companyId, JSON.stringify(updates.map((item) => ({ id: item.product.id, keywords: item.keywords })))],
        );
        await recordAuditMany(
          context,
          updates.map(({ product, added, keywords }) =>
            productEntry(product, bulkId, `Товару ${label(product)} добавлены ключевые слова: ${added.join(", ")}`, {
              changes: { keywords: { from: product.keywords, to: keywords } },
            }),
          ),
          client,
        );
      }
      return {
        changed: updates.length,
        skipped: skip(
          "эти слова уже есть",
          products.filter((product) => !updates.some((item) => item.product === product)),
        ),
      };
    }),
  );
}

/**
 * Deletes the products with their photos, variants and characteristics (foreign key cascade).
 * `confirmCount` is the number the user typed: it must be the number of products deleted.
 */
export async function bulkDeleteProducts(selection: BulkSelection, confirmCount: number): Promise<ActionResult<BulkResult>> {
  return runAction("Bulk delete error", () =>
    bulkAction("catalog.delete", selection, async ({ context, client, products, bulkId }) => {
      if (Number(confirmCount) !== products.length) {
        throw new ActionError(`Впишите число выбранных товаров: ${products.length}.`);
      }
      const onWarehouse = await productsWithStockHistory(
        client,
        context.companyId,
        products.map((product) => product.id),
      );
      if (onWarehouse.length > 0) {
        throw new ActionError(
          `Нельзя удалить: ${namesList(onWarehouse)} уже были на складе (есть документы). ` +
            "Снимите их с выбора или скройте — статус «Скрыт». Ничего не удалено.",
        );
      }
      const deleted = await client.query<{ id: string; name: string; sku: string; price: string; stock: string }>(
        `delete from products where company_id = $1 and id = any($2::uuid[])
         returning id, name, sku, price::text as price, stock::text as stock`,
        [context.companyId, products.map((product) => product.id)],
      );
      await recordAuditMany(
        context,
        deleted.rows.map((product) =>
          productEntry(
            product,
            bulkId,
            `Удалён товар ${label(product)}`,
            { price: Number(product.price), stock: Number(product.stock) },
            "product.delete",
          ),
        ),
        client,
      );
      return { changed: deleted.rowCount ?? 0, skipped: [] };
    }),
  );
}
