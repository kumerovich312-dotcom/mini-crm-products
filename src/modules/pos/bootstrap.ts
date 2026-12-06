// What a till downloads to sell without internet: goods with prices and what is free at each point,
// customers, payment methods and the state of its shift. No "use server": the /api/pos routes call these.

import { createHash } from "node:crypto";

import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import { retailCustomerId, tillCustomers } from "@/modules/customers/customers";
import { variantLabel } from "@/modules/catalog/variant-helpers";
import { releaseExpiredReserves } from "@/modules/orders/orders";
import { MAX_DISCOUNT_PERCENT, lineNets } from "@/modules/orders/sales";
import { orderNumberText } from "@/modules/orders/sql";
import { PHOTO_SQL } from "@/modules/orders/queries";
import type { DeviceContext } from "@/modules/pos/devices";
import { shopDisplay } from "@/modules/pos/display";
import type { PosBootstrap, PosCategory, PosMethod, PosProduct, PosReceipt, PosShift } from "@/modules/pos/types";
import { variantAxisOrder } from "@/modules/stock/documents";
import { withTransaction } from "@/server/action";
import type { VariantOptions } from "@/types/database";

const money2 = (value: number) => Math.round(value * 100) / 100;

/** Whether the point's desk works by shifts, and the open shift. */
export async function tillShift(companyId: string, warehouseId: string): Promise<PosShift> {
  const result = await getPool().query<{
    shifts_enabled: boolean;
    balance: string | null;
    id: string | null;
    opened_at: string | null;
    opened_by_name: string | null;
    opening_counted: string | null;
  }>(
    `select a.shifts_enabled, a.balance, s.id, s.opened_at, s.opened_by_name, s.opening_counted
     from money_accounts a
     left join cash_shifts s on s.account_id = a.id and s.company_id = a.company_id and s.closed_at is null
     where a.company_id = $1 and a.kind = 'cash' and a.warehouse_id = $2`,
    [companyId, warehouseId],
  );
  const row = result.rows[0];
  return {
    required: row?.shifts_enabled ?? false,
    open: row?.id
      ? { id: row.id, openedAt: row.opened_at!, openedByName: row.opened_by_name ?? "", openingCounted: Number(row.opening_counted ?? 0) }
      : null,
    cash: Number(row?.balance ?? 0),
  };
}

export async function registerLastNumber(registerId: string): Promise<number> {
  const result = await getPool().query<{ last_number: number }>("select last_number from pos_registers where id = $1", [registerId]);
  return result.rows[0]?.last_number ?? 0;
}

export async function buildBootstrap(device: DeviceContext): Promise<PosBootstrap> {
  const { companyId } = device;
  await withTransaction((client) => releaseExpiredReserves(client, companyId));
  const pool = getPool();
  const [rows, stock, axes, points, customers, methods, retailId, register, shift, categories, display, logo] = await Promise.all([
    pool.query<{
      product_id: string;
      name: string;
      product_sku: string;
      category_id: string | null;
      category: string | null;
      image: string | null;
      variant_id: string;
      options: VariantOptions | null;
      sku: string;
      barcode: string | null;
      price: string;
      service: boolean;
      price_at_sale: boolean;
    }>(
      `select p.id as product_id, p.name, p.sku as product_sku, cat.id as category_id, cat.name as category, ${PHOTO_SQL("p")} as image,
              v.id as variant_id, v.options, v.sku, v.barcode, coalesce(v.price, p.price) as price,
              p.kind = 'service' as service, p.price_at_sale
       from products p
       join product_variants v on v.product_id = p.id and v.company_id = p.company_id
       left join categories cat on cat.id = p.category_id and cat.company_id = p.company_id
       where p.company_id = $1 and v.is_active
       order by p.name, p.id, v.sort_order, v.sku`,
      [companyId],
    ),
    pool.query<{ variant_id: string; warehouse_id: string; free: string }>(
      `select b.variant_id, b.warehouse_id, b.quantity - b.reserved as free
       from stock_balances b
       join warehouses w on w.id = b.warehouse_id and w.company_id = b.company_id
       where b.company_id = $1 and w.archived_at is null and (b.quantity <> 0 or b.reserved <> 0)`,
      [companyId],
    ),
    variantAxisOrder(companyId),
    pool.query<{ id: string; name: string; address: string | null; phone: string | null }>(
      "select id, name, address, phone from warehouses where company_id = $1 and archived_at is null order by sort_order, name",
      [companyId],
    ),
    tillCustomers(companyId),
    pool.query<{ id: string; name: string; place: "cash" | "cashless"; income_only: boolean; for_till: boolean }>(
      `select id, name, place, income_only, for_till from payment_methods
       where company_id = $1 and hidden_at is null and place in ('cash', 'cashless')
       order by sort_order, name`,
      [companyId],
    ),
    retailCustomerId(pool, companyId),
    pool.query<{ last_number: number }>("select last_number from pos_registers where id = $1", [device.register.id]),
    tillShift(companyId, device.register.warehouseId),
    pool.query<{ id: string; name: string; parent_id: string | null }>(
      "select id, name, parent_id from categories where company_id = $1 and is_active order by sort_order, name",
      [companyId],
    ),
    shopDisplay(pool, companyId),
    pool.query<{ logo_path: string | null }>("select logo_path from companies where id = $1", [companyId]),
  ]);

  const stockByVariant = new Map<string, Record<string, number>>();
  for (const row of stock.rows) {
    const entry = stockByVariant.get(row.variant_id) ?? {};
    entry[row.warehouse_id] = Number(row.free);
    stockByVariant.set(row.variant_id, entry);
  }
  const products: PosProduct[] = [];
  let current: PosProduct | null = null;
  for (const row of rows.rows) {
    if (!current || current.id !== row.product_id) {
      current = { id: row.product_id, name: row.name, sku: row.product_sku, image: row.image, categoryId: row.category_id, search: "", variants: [] };
      if (row.service) {
        current.service = true;
        if (row.price_at_sale) current.priceAtSale = true;
      }
      products.push(current);
      current.search = [row.name, row.product_sku, row.category ?? "", row.service ? "услуга" : ""].join(" ");
    }
    const label = variantLabel(row.options ?? {}, axes);
    current.variants.push({ id: row.variant_id, label, sku: row.sku, barcode: row.barcode, price: Number(row.price), stock: stockByVariant.get(row.variant_id) ?? {} });
    current.search += ` ${row.sku} ${row.barcode ?? ""} ${label}`;
  }
  for (const product of products) product.search = product.search.toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ").trim();

  const point = points.rows.find((entry) => entry.id === device.register.warehouseId);
  const methodList: PosMethod[] = methods.rows.map((row) => ({ id: row.id, name: row.name, place: row.place, incomeOnly: row.income_only, forTill: row.for_till }));
  // A hidden parent hides its branch: the till shows only categories it can reach from the top.
  const active = new Map(categories.rows.map((row) => [row.id, row]));
  const reachable = (id: string, depth = 0): boolean => {
    const row = active.get(id);
    return Boolean(row) && depth < 4 && (row!.parent_id === null || reachable(row!.parent_id, depth + 1));
  };
  const categoryList: PosCategory[] = categories.rows.filter((row) => reachable(row.id)).map((row) => ({ id: row.id, name: row.name, parentId: row.parent_id }));
  const data = {
    company: {
      name: device.companyName,
      currency: device.currency,
      unit: device.unit,
      logo: logo.rows[0]?.logo_path ? mediaPublicUrl(logo.rows[0].logo_path) : null,
    },
    register: {
      id: device.register.id,
      code: device.register.code,
      name: device.register.name,
      warehouseId: device.register.warehouseId,
      pointName: device.register.pointName,
      pointAddress: point?.address ?? null,
      pointPhone: point?.phone ?? null,
      lastNumber: register.rows[0]?.last_number ?? 0,
    },
    points: points.rows.map((row) => ({ id: row.id, name: row.name })),
    products,
    categories: categoryList,
    customers,
    retailCustomerId: retailId,
    methods: methodList,
    display,
    maxDiscountPercent: MAX_DISCOUNT_PERCENT,
  };
  const version = createHash("sha1").update(JSON.stringify(data)).digest("base64url").slice(0, 16);
  return { ...data, version, serverTime: new Date().toISOString(), shift };
}

/** A receipt of any till of the company by its number («Т1-0015»; a bare number — this till). */
export async function findReceipt(device: DeviceContext, numberText: string): Promise<PosReceipt | null> {
  const text = numberText.trim().toUpperCase().replace(/\s+/g, "");
  const match = /^(?:([А-ЯЁA-Z][А-ЯЁA-Z0-9]{0,3})-?)?0*(\d{1,8})$/.exec(text);
  if (!match) return null;
  const code = match[1] ?? device.register.code;
  const number = Number(match[2]);
  const pool = getPool();
  const order = await pool.query<{
    id: string;
    number: number;
    code: string;
    created_at: string;
    customer_name: string;
    items_total: string;
    discount: string;
    total: string;
    paid: string;
    refunded: string;
  }>(
    `select o.id, o.number, r.code, o.created_at, c.name as customer_name, o.items_total, o.discount, o.total,
            coalesce((select sum(op.amount * case when op.reverses_id is null then 1 else -1 end)
                      from money_operations op join money_categories mc on mc.id = op.category_id and mc.company_id = op.company_id
                      where op.company_id = o.company_id and op.order_id = o.id and mc.system_key = 'sale'), 0) as paid,
            coalesce((select sum(op.amount * case when op.reverses_id is null then 1 else -1 end)
                      from money_operations op join money_categories mc on mc.id = op.category_id and mc.company_id = op.company_id
                      where op.company_id = o.company_id and op.order_id = o.id and mc.system_key = 'sale_refund'), 0) as refunded
     from orders o
     join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
     join customers c on c.id = o.customer_id and c.company_id = o.company_id
     where o.company_id = $1 and r.code = $2 and o.number = $3`,
    [device.companyId, code, number],
  );
  const row = order.rows[0];
  if (!row) return null;
  const items = await pool.query<{
    id: string;
    variant_id: string;
    name: string;
    variant_label: string | null;
    quantity: string;
    returned: string;
    price: string;
    amount: string;
  }>(
    "select id, variant_id, name, variant_label, quantity, returned, price, amount from order_items where company_id = $1 and order_id = $2 order by sort_order",
    [device.companyId, row.id],
  );
  const nets = lineNets(items.rows.map((item) => ({ id: item.id, amount: Number(item.amount) })), Number(row.discount));
  return {
    orderId: row.id,
    number: orderNumberText(row.number, row.code),
    soldAt: row.created_at,
    customerName: row.customer_name,
    total: Number(row.total),
    paidNet: money2(Number(row.paid) - Number(row.refunded)),
    lines: items.rows.map((item) => ({
      orderItemId: item.id,
      variantId: item.variant_id,
      name: item.name,
      label: item.variant_label,
      quantity: Number(item.quantity),
      returned: Number(item.returned),
      price: Number(item.price),
      unitPaid: money2((nets.get(item.id) ?? Number(item.amount)) / Number(item.quantity)),
    })),
  };
}
