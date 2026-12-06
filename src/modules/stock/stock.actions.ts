"use server";

import { getCompany, listCategories } from "@/modules/catalog/queries";
import { formatQuantity, parseQuantity, variantLabel } from "@/modules/catalog/variant-helpers";
import { variantAxisOrder } from "@/modules/stock/documents";
import { STOCK_PAGE_SIZE, listMinimums, listStockGrid, stockTotals } from "@/modules/stock/stock";
import {
  documentNumber,
  type DocumentKind,
  type DocumentStatus,
  type StockAvailability,
  type StockGridProduct,
  type StockTotals,
  type Warehouse,
} from "@/modules/stock/types";
import { getWarehouse, listWarehouses } from "@/modules/stock/warehouses";
import { getOwnPoint } from "@/modules/staff/queries";
import type { OwnPoint } from "@/modules/staff/types";
import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";
import { has } from "@/server/permissions";
import type { Category, ProductKind, VariantOptions } from "@/types/database";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AVAILABILITY: StockAvailability[] = ["all", "in", "low", "out"];
const SERVICE_HAS_NO_STOCK = "У услуги нет остатка: её не приходуют и не списывают.";

export type StockPageInput = {
  query?: string | null;
  categoryId?: string | null;
  availability?: StockAvailability | null;
  page?: number | null;
};

export type StockPageData = {
  warehouses: Warehouse[];
  products: StockGridProduct[];
  total: number;
  page: number;
  pageSize: number;
  totals: StockTotals;
  categories: Category[];
  canDraft: boolean;
  canSeeCost: boolean;
  canManagePoints: boolean;
  /** May change «Мин.». */
  canSetMin: boolean;
  currency: string;
  /** The own point: new documents open there (see «Сотрудники»). */
  ownPoint: OwnPoint | null;
};

/** «Остатки»: products by name, a column per point, totals for the whole company. */
export async function loadStockPage(input: StockPageInput): Promise<ActionResult<StockPageData>> {
  return runAction("Stock page load error", async () => {
    const context = await requirePermission("stock.view");
    const canSeeCost = has(context, "stock.cost");
    const page = Number.isInteger(input.page) && input.page! > 0 ? input.page! : 1;
    const availability = AVAILABILITY.includes(input.availability as StockAvailability)
      ? (input.availability as StockAvailability)
      : "all";
    const categoryId = typeof input.categoryId === "string" && UUID_PATTERN.test(input.categoryId) ? input.categoryId : null;
    const query = typeof input.query === "string" ? input.query.trim().slice(0, 100) : "";

    const [warehouses, grid, totals, categories, company, ownPoint] = await Promise.all([
      listWarehouses(context.companyId),
      listStockGrid(context.companyId, { query, categoryId, availability }, page, canSeeCost),
      stockTotals(context.companyId, canSeeCost),
      listCategories(context.companyId),
      getCompany(context.companyId),
      getOwnPoint(context.companyId, context.userId),
    ]);
    return {
      warehouses,
      ...grid,
      page,
      pageSize: STOCK_PAGE_SIZE,
      totals,
      categories,
      canDraft: has(context, "stock.draft"),
      canSeeCost,
      canManagePoints: has(context, "stock.warehouses"),
      canSetMin: has(context, "stock.min"),
      currency: company.currency,
      ownPoint,
    };
  });
}

// ---------------------------------------------------------------------------
// The product card: stock by point and «Поправить остаток»
// ---------------------------------------------------------------------------

export type ProductStockVariant = {
  variantId: string;
  title: string;
  sku: string;
  isActive: boolean;
  byWarehouse: Record<string, number>;
  reserved: number;
  total: number;
  /** «Мин.»; null — not set. */
  min: number | null;
};

export type ProductStockDocument = {
  id: string;
  label: string;
  kind: DocumentKind;
  status: DocumentStatus;
  docDate: string;
  warehouseName: string;
  /** Change for this product at that point (+/−). */
  quantity: number;
};

export type ProductStockData = {
  warehouses: Warehouse[];
  variants: ProductStockVariant[];
  /** Average cost over all points; null when unknown or hidden. */
  avgCost: number | null;
  currency: string;
  recent: ProductStockDocument[];
  canAdjust: boolean;
  canDraft: boolean;
  canSeeCost: boolean;
  canSetMin: boolean;
};

export async function loadProductStock(productId: string): Promise<ActionResult<ProductStockData>> {
  return runAction("Product stock load error", async () => {
    const context = await requirePermission("stock.view");
    if (typeof productId !== "string" || !UUID_PATTERN.test(productId)) throw new ActionError("Товар не найден.", 404);
    const canSeeCost = has(context, "stock.cost");
    const pool = getPool();
    const [product, variants, balances, recent, warehouses, axes, company, minimums] = await Promise.all([
      pool.query<{ kind: ProductKind }>("select kind from products where company_id = $1 and id = $2", [context.companyId, productId]),
      pool.query<{ id: string; options: VariantOptions; sku: string; is_active: boolean }>(
        `select id, options, sku, is_active from product_variants
         where company_id = $1 and product_id = $2 order by sort_order, sku`,
        [context.companyId, productId],
      ),
      pool.query<{ variant_id: string; warehouse_id: string; quantity: string; reserved: string; avg_cost: string | null }>(
        `select b.variant_id, b.warehouse_id, b.quantity, b.reserved, b.avg_cost
         from stock_balances b
         join product_variants v on v.id = b.variant_id and v.company_id = b.company_id
         where b.company_id = $1 and v.product_id = $2`,
        [context.companyId, productId],
      ),
      pool.query<{
        id: string;
        kind: DocumentKind;
        number: number;
        status: DocumentStatus;
        doc_date: string;
        warehouse_name: string;
        quantity: string | null;
      }>(
        `select d.id, d.kind, d.number, d.status, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date, w.name as warehouse_name,
                (select sum(m.quantity) from stock_movements m
                 join product_variants mv on mv.id = m.variant_id and mv.company_id = m.company_id
                 where m.document_id = d.id and m.company_id = d.company_id and mv.product_id = $2
                   and m.warehouse_id = d.warehouse_id and not m.is_reversal) as quantity
         from stock_documents d
         join warehouses w on w.id = d.warehouse_id and w.company_id = d.company_id
         where d.company_id = $1 and exists (
           select 1 from stock_document_lines l
           join product_variants lv on lv.id = l.variant_id and lv.company_id = l.company_id
           where l.document_id = d.id and l.company_id = d.company_id and lv.product_id = $2
         )
         order by d.created_at desc
         limit 6`,
        [context.companyId, productId],
      ),
      listWarehouses(context.companyId),
      variantAxisOrder(context.companyId),
      getCompany(context.companyId),
      listMinimums(context.companyId, [productId]),
    ]);
    if (variants.rows.length === 0) throw new ActionError("Товар не найден.", 404);
    // A service has no stock: nothing by point, nothing to fix, no minimum.
    if (product.rows[0]?.kind === "service") {
      return {
        warehouses: [],
        variants: [],
        avgCost: null,
        currency: company.currency,
        recent: [],
        canAdjust: false,
        canDraft: false,
        canSeeCost,
        canSetMin: false,
      };
    }

    let value = 0;
    let known = 0;
    const byVariant = new Map<string, { byWarehouse: Record<string, number>; reserved: number; total: number }>();
    for (const row of balances.rows) {
      const acc = byVariant.get(row.variant_id) ?? { byWarehouse: {}, reserved: 0, total: 0 };
      const quantity = Number(row.quantity);
      acc.byWarehouse[row.warehouse_id] = quantity;
      acc.reserved += Number(row.reserved);
      acc.total += quantity;
      byVariant.set(row.variant_id, acc);
      if (row.avg_cost !== null && quantity > 0) {
        value += quantity * Number(row.avg_cost);
        known += quantity;
      }
    }
    // Archived points still show when something is left there (it should not be).
    const used = new Set(balances.rows.filter((row) => Number(row.quantity) > 0).map((row) => row.warehouse_id));
    const shown = [...warehouses];
    for (const id of used) {
      if (!shown.some((point) => point.id === id)) {
        const point = await getWarehouse(context.companyId, id);
        if (point) shown.push(point);
      }
    }

    return {
      warehouses: shown,
      variants: variants.rows.map((row) => {
        const acc = byVariant.get(row.id);
        return {
          variantId: row.id,
          title: variantLabel(row.options ?? {}, axes),
          sku: row.sku,
          isActive: row.is_active,
          byWarehouse: acc?.byWarehouse ?? {},
          reserved: acc?.reserved ?? 0,
          total: Math.round((acc?.total ?? 0) * 1000) / 1000,
          min: minimums.get(row.id) ?? null,
        };
      }),
      avgCost: canSeeCost && known > 0 ? Math.round((value / known) * 100) / 100 : null,
      currency: company.currency,
      recent: recent.rows.map((row) => ({
        id: row.id,
        label: documentNumber(row.kind, row.number),
        kind: row.kind,
        status: row.status,
        docDate: row.doc_date,
        warehouseName: row.warehouse_name,
        quantity: Number(row.quantity ?? 0),
      })),
      canAdjust: has(context, "stock.adjust"),
      canDraft: has(context, "stock.draft"),
      canSeeCost,
      canSetMin: has(context, "stock.min"),
    };
  });
}

/**
 * «Мин.» of one variant: at or below it the goods are «мало». Empty — no minimum (then «мало»
 * is 1–3 pieces of the product in all); 0 — no warning.
 */
export async function setStockMinimum(input: {
  variantId: string;
  quantity: number | string | null;
}): Promise<ActionResult<{ min: number | null }>> {
  return runAction("Stock minimum error", async () => {
    const context = await requirePermission("stock.min");
    if (typeof input?.variantId !== "string" || !UUID_PATTERN.test(input.variantId)) throw new ActionError("Товар не найден.", 404);
    const text = input.quantity === null || input.quantity === undefined ? "" : String(input.quantity).trim();
    const min = text === "" ? null : parseQuantity(text);
    if (text !== "" && min === null) throw new ActionError("Минимум — число 0 или больше, до 3 знаков после запятой.");

    return withTransaction(async (client) => {
      const variant = await client.query<{ product_id: string; product_name: string; options: VariantOptions; sku: string; kind: ProductKind }>(
        `select v.product_id, p.name as product_name, v.options, v.sku, p.kind
         from product_variants v join products p on p.id = v.product_id and p.company_id = v.company_id
         where v.company_id = $1 and v.id = $2
         for update of v`,
        [context.companyId, input.variantId],
      );
      const row = variant.rows[0];
      if (!row) throw new ActionError("Товар не найден.", 404);
      // A minimum left from the time the service was goods can still be cleared.
      if (row.kind === "service" && min !== null) throw new ActionError(SERVICE_HAS_NO_STOCK);
      const current = await client.query<{ quantity: number }>(
        "select quantity from stock_minimums where company_id = $1 and variant_id = $2",
        [context.companyId, input.variantId],
      );
      const before = current.rows[0] ? Number(current.rows[0].quantity) : null;
      if (before === min) return { min };

      if (min === null) {
        await client.query("delete from stock_minimums where company_id = $1 and variant_id = $2", [context.companyId, input.variantId]);
      } else {
        await client.query(
          `insert into stock_minimums (company_id, variant_id, quantity, updated_by)
           values ($1, $2, $3, $4)
           on conflict (company_id, variant_id) do update
             set quantity = excluded.quantity, updated_at = now(), updated_by = excluded.updated_by`,
          [context.companyId, input.variantId, min, context.userId],
        );
      }
      const axes = await variantAxisOrder(context.companyId, client);
      const title = variantLabel(row.options ?? {}, axes);
      const shown = (value: number | null) => (value === null ? "не задан" : `${formatQuantity(value)} шт`);
      await recordAudit(
        context,
        {
          action: "stock.min",
          entityType: "product",
          entityId: row.product_id,
          summary: `Минимальный остаток: ${row.product_name}${title ? ` · ${title}` : ""} — ${shown(before)} → ${shown(min)}`,
          details: { sku: row.sku, changes: { min: { from: before, to: min } } },
        },
        client,
      );
      return { min };
    });
  });
}

export type AdjustStockInput = {
  variantId: string;
  warehouseId: string;
  /** What is really there now. */
  quantity: number | string;
  comment?: string | null;
};

/**
 * «Поправить остаток» in the product card: a count of one line at one point, posted at once
 * (ИН-…, «Корректировка из карточки»). The history shows who changed what and when.
 */
export async function adjustVariantStock(input: AdjustStockInput): Promise<ActionResult<{ number: string | null }>> {
  return runAction("Stock adjust error", async () => {
    const context = await requirePermission("stock.adjust");
    if (typeof input?.variantId !== "string" || !UUID_PATTERN.test(input.variantId)) throw new ActionError("Товар не найден.", 404);
    if (typeof input.warehouseId !== "string" || !UUID_PATTERN.test(input.warehouseId)) throw new ActionError("Точка не найдена.", 404);
    const quantity = parseQuantity(input.quantity);
    if (quantity === null) throw new ActionError("Остаток — число 0 или больше, до 3 знаков после запятой.");
    const comment = typeof input.comment === "string" ? input.comment.trim().replace(/\s+/g, " ").slice(0, 500) || null : null;
    const actor = context.fullName?.trim() || context.login;

    return withTransaction(async (client) => {
      const point = await getWarehouse(context.companyId, input.warehouseId, client);
      if (!point) throw new ActionError("Точка не найдена.", 404);
      if (point.archivedAt) throw new ActionError(`Точка «${point.name}» в архиве.`);
      const own = await getOwnPoint(context.companyId, context.userId, client);
      if (own?.only && own.warehouseId !== point.id) {
        throw new ActionError(`Вы работаете только со своей точкой «${own.warehouseName}».`, 403);
      }
      const variant = await client.query<{ product_name: string; options: VariantOptions; sku: string; kind: ProductKind }>(
        `select p.name as product_name, v.options, v.sku, p.kind
         from product_variants v join products p on p.id = v.product_id and p.company_id = v.company_id
         where v.company_id = $1 and v.id = $2`,
        [context.companyId, input.variantId],
      );
      if (!variant.rows[0]) throw new ActionError("Товар не найден.", 404);
      if (variant.rows[0].kind === "service") throw new ActionError(SERVICE_HAS_NO_STOCK);
      const balance = await client.query<{ quantity: string }>(
        "select quantity from stock_balances where company_id = $1 and warehouse_id = $2 and variant_id = $3 for update",
        [context.companyId, point.id, input.variantId],
      );
      const before = Number(balance.rows[0]?.quantity ?? 0);
      if (before === quantity) return { number: null };

      const created = await client.query<{ id: string; number: number }>(
        `insert into stock_documents (company_id, kind, warehouse_id, source, comment, created_by, created_by_name, count_started_at, doc_date)
         values ($1, 'count', $2, 'card', $3, $4, $5, now(), $6)
         returning id, number`,
        [context.companyId, point.id, comment ?? "Корректировка из карточки товара", context.userId, actor, todayInAppZone()],
      );
      const doc = created.rows[0];
      await client.query(
        `insert into stock_document_lines (company_id, document_id, variant_id, expected, quantity)
         values ($1, $2, $3, $4, $5)`,
        [context.companyId, doc.id, input.variantId, before, quantity],
      );
      await client.query("select stock_post_document($1, $2, $3, $4)", [context.companyId, doc.id, context.userId, actor]);

      const axes = await variantAxisOrder(context.companyId, client);
      const title = variantLabel(variant.rows[0].options ?? {}, axes);
      const number = documentNumber("count", doc.number);
      await recordAudit(
        context,
        {
          action: "stock.adjust",
          entityType: "stock_document",
          entityId: doc.id,
          summary: `Остаток поправлен: ${variant.rows[0].product_name}${title ? ` · ${title}` : ""} на «${point.name}»: ${formatQuantity(
            before,
          )} → ${formatQuantity(quantity)} (${number})`.slice(0, 500),
          details: {
            sku: variant.rows[0].sku,
            warehouse: point.name,
            changes: { stock: { from: before, to: quantity } },
            comment,
          },
        },
        client,
      );
      return { number };
    });
  });
}
