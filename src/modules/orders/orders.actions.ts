"use server";

// «Заказы»: online orders of sales managers — the board, the card, the form, statuses, money and returns.
// Sales in shops are not made here: they come from the till app. Every function is a public entry point:
// it checks the rights, validates the input and runs in runAction().

import { todayInAppZone } from "@/lib/dates";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import { customerHit } from "@/modules/customers/customers";
import { getPool } from "@/lib/db/pool";
import {
  addOrderComment,
  addOrderPayment,
  cancelOrder,
  changeOrderStatus,
  refundOrderMoney,
  releaseExpiredReserves,
  saveOrder,
} from "@/modules/orders/orders";
import {
  boardOrders,
  findOrderVariants,
  listOrders,
  orderManagers,
  orderMethods,
  ordersSummary,
  readOrderView,
  sellingPoints,
  shopSales,
  variantHits,
  type OrderFilters,
} from "@/modules/orders/queries";
import { returnOrderGoods } from "@/modules/orders/sales";
import {
  ONLINE_CHANNELS,
  STATUS_FLOW,
  type OnlineChannel,
  type OrderFormData,
  type OrderInput,
  type OrderPageData,
  type OrderStatus,
  type OrderVariantHit,
  type OrdersBoardData,
  type ShopSalesData,
} from "@/modules/orders/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_PAGE_SIZE = 50;
const SALES_PAGE_SIZE = 50;

function requireId(value: unknown, message = "Заказ не найден."): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError(message, 404);
  return value;
}

async function unitOf(companyId: string) {
  return currencyLabel((await getCompany(companyId)).currency);
}

const orderRights = (context: CompanyContext) => ({ pay: has(context, "orders.pay"), moneyManage: has(context, "money.manage") });

/** New orders not confirmed in 24 hours let go of their goods before anything is read. */
async function freeExpired(companyId: string) {
  await withTransaction((client) => releaseExpiredReserves(client, companyId));
}

export async function loadOrdersBoard(input: {
  view?: string;
  query?: string;
  channel?: string;
  manager?: string;
  status?: string;
  page?: number;
}): Promise<ActionResult<OrdersBoardData>> {
  return runAction("Orders board error", async () => {
    const context = await requirePermission("orders.view");
    await freeExpired(context.companyId);
    const view = input?.view === "list" ? "list" : "board";
    const filters: OrderFilters = {
      query: typeof input?.query === "string" ? input.query.slice(0, 100) : "",
      channel: ONLINE_CHANNELS.includes(input?.channel as OnlineChannel) ? String(input.channel) : "",
      manager: typeof input?.manager === "string" && (input.manager === "none" || UUID_PATTERN.test(input.manager)) ? input.manager : "",
      status: typeof input?.status === "string" ? input.status.slice(0, 20) : "",
    };
    const page = Math.max(1, Math.min(10_000, Math.floor(Number(input?.page) || 1)));
    const [columns, list, summary, managers, unit] = await Promise.all([
      view === "board" ? boardOrders(context.companyId, filters) : Promise.resolve([]),
      view === "list" ? listOrders(context.companyId, filters, page, LIST_PAGE_SIZE) : Promise.resolve({ rows: [], total: 0 }),
      ordersSummary(context.companyId),
      orderManagers(context.companyId),
      unitOf(context.companyId),
    ]);
    return {
      view,
      columns,
      list: { ...list, page, pageSize: LIST_PAGE_SIZE },
      summary,
      filters,
      managers,
      unit,
      today: todayInAppZone(),
      rights: { manage: has(context, "orders.manage"), ship: has(context, "orders.ship"), pay: has(context, "orders.pay") },
    };
  });
}

/** The card of an online order, or of a till sale (for those who see shop sales). */
export async function loadOrderPage(id: string): Promise<ActionResult<OrderPageData>> {
  return runAction("Order page error", async () => {
    const context = await requireCompany();
    const orderId = requireId(id);
    if (!has(context, "orders.view") && !has(context, "sales.view")) throw new ActionError("Недостаточно прав для этого действия.", 403);
    await freeExpired(context.companyId);
    const order = await readOrderView(getPool(), context.companyId, orderId);
    if (!order) throw new ActionError("Заказ не найден.", 404);
    if (order.isSale ? !has(context, "sales.view") && !has(context, "orders.view") : !has(context, "orders.view")) {
      throw new ActionError("Недостаточно прав для этого действия.", 403);
    }
    const [company, methods, point] = await Promise.all([
      getCompany(context.companyId),
      orderMethods(context.companyId),
      getPool().query<{ phone: string | null }>("select phone from warehouses where company_id = $1 and id = $2", [context.companyId, order.warehouseId]),
    ]);
    return {
      order,
      methods,
      unit: currencyLabel(company.currency),
      today: todayInAppZone(),
      company: { name: company.name, phone: point.rows[0]?.phone ?? null },
      rights: {
        manage: has(context, "orders.manage"),
        ship: has(context, "orders.ship"),
        pay: has(context, "orders.pay"),
        customers: has(context, "customers.view"),
      },
    };
  });
}

export async function loadOrderForm(input: { id?: string | null; customerId?: string | null }): Promise<ActionResult<OrderFormData>> {
  return runAction("Order form error", async () => {
    const context = await requirePermission("orders.manage");
    const pool = getPool();
    const [points, managers, methods, unit] = await Promise.all([
      sellingPoints(context.companyId),
      orderManagers(context.companyId),
      orderMethods(context.companyId),
      unitOf(context.companyId),
    ]);
    const base = {
      points,
      managers,
      methods: methods.filter((method) => method.place !== "bank").map(({ id, name, place }) => ({ id, name, place })),
      selfId: context.userId,
      unit,
      rights: { pay: has(context, "orders.pay"), customers: has(context, "customers.manage") },
    };
    if (!input?.id) {
      const customer =
        input?.customerId && UUID_PATTERN.test(input.customerId) ? await customerHit(pool, context.companyId, input.customerId) : null;
      return { ...base, order: null, lines: [], customer: customer && !customer.isRetail ? customer : null };
    }
    const orderId = requireId(input.id);
    await freeExpired(context.companyId);
    const order = await readOrderView(pool, context.companyId, orderId);
    if (!order || order.isSale) throw new ActionError("Заказ не найден.", 404);
    if (order.status === "cancelled" || ["shipped", "handed", "done"].includes(order.status)) {
      throw new ActionError(`Заказ № ${order.number} уже нельзя изменить.`);
    }
    const hits = new Map((await variantHits(pool, context.companyId, order.items.map((item) => item.variantId))).map((hit) => [hit.variantId, hit]));
    // Goods this order holds count as free for it.
    const lines = order.items.map((item) => {
      const hit = hits.get(item.variantId)!;
      return {
        ...hit,
        name: item.name,
        stock: hit.stock.map((entry) => (entry.warehouseId === order.warehouseId ? { ...entry, free: entry.free + item.reserved } : entry)),
        quantity: item.quantity,
        price: item.price,
        discount: item.discount,
      };
    });
    return {
      ...base,
      order: {
        id: order.id,
        number: order.number,
        status: order.status,
        channel: order.channel,
        customerId: order.customer.id,
        warehouseId: order.warehouseId,
        lines: order.items.map((item) => ({ variantId: item.variantId, quantity: item.quantity, price: item.price, discount: item.discount })),
        discount: order.discount,
        delivery: order.delivery ?? "pickup",
        deliveryAddress: order.deliveryAddress,
        deliveryWhen: order.deliveryWhen,
        deliveryCost: order.deliveryCost,
        courier: order.courier,
        managerId: order.managerId,
        comment: order.comment,
        payTerm: order.payTerm,
      },
      lines,
      customer: await customerHit(pool, context.companyId, order.customer.id),
    };
  });
}

export async function findOrderGoods(query: string): Promise<ActionResult<OrderVariantHit[]>> {
  return runAction("Order goods search error", async () => {
    const context = await requirePermission("orders.manage");
    return findOrderVariants(context.companyId, typeof query === "string" ? query : "");
  });
}

export async function saveOrderAction(input: OrderInput): Promise<ActionResult<{ id: string; number: string; short: number }>> {
  return runAction("Order save error", async () => {
    const context = await requirePermission("orders.manage");
    const unit = await unitOf(context.companyId);
    return withTransaction((client) => saveOrder(client, context.companyId, context, input, orderRights(context), unit));
  });
}

export async function setOrderStatus(id: string, status: string): Promise<ActionResult<{ status: OrderStatus }>> {
  return runAction("Order status error", async () => {
    const context = await requireCompany();
    const orderId = requireId(id);
    if (!STATUS_FLOW.includes(status as OrderStatus)) throw new ActionError("Неизвестный статус.");
    const rights = { manage: has(context, "orders.manage"), ship: has(context, "orders.ship") };
    if (!rights.manage && !rights.ship) throw new ActionError("Недостаточно прав для этого действия.", 403);
    const unit = await unitOf(context.companyId);
    return withTransaction((client) => changeOrderStatus(client, context.companyId, context, orderId, status as OrderStatus, rights, unit));
  });
}

export async function cancelOrderAction(id: string, reason: string): Promise<ActionResult<null>> {
  return runAction("Order cancel error", async () => {
    const context = await requirePermission("orders.manage");
    const orderId = requireId(id);
    const unit = await unitOf(context.companyId);
    await withTransaction((client) => cancelOrder(client, context.companyId, context, orderId, reason, unit));
    return null;
  });
}

export async function addOrderPaymentAction(input: { orderId: string; amount: string | number; methodId: string }): Promise<ActionResult<{ due: number }>> {
  return runAction("Order payment error", async () => {
    const context = await requirePermission("orders.pay");
    const orderId = requireId(input?.orderId);
    const unit = await unitOf(context.companyId);
    return withTransaction((client) =>
      addOrderPayment(client, context.companyId, context, { orderId, amount: input.amount, methodId: input.methodId }, orderRights(context), unit),
    );
  });
}

export async function refundOrderMoneyAction(input: {
  orderId: string;
  amount: string | number;
  methodId: string;
  reason?: string | null;
}): Promise<ActionResult<null>> {
  return runAction("Order refund error", async () => {
    const context = await requirePermission("orders.pay");
    const orderId = requireId(input?.orderId);
    const unit = await unitOf(context.companyId);
    await withTransaction((client) =>
      refundOrderMoney(
        client,
        context.companyId,
        context,
        { orderId, amount: input.amount, methodId: input.methodId, reason: input.reason ?? null },
        orderRights(context),
        unit,
      ),
    );
    return null;
  });
}

export async function addOrderCommentAction(id: string, message: string): Promise<ActionResult<null>> {
  return runAction("Order comment error", async () => {
    const context = await requireCompany();
    if (!has(context, "orders.view") && !has(context, "sales.view")) throw new ActionError("Недостаточно прав для этого действия.", 403);
    const orderId = requireId(id);
    await withTransaction((client) => addOrderComment(client, context.companyId, context, orderId, message));
    return null;
  });
}

/** Goods brought back to an online order or to a till receipt, from the CRM. */
export async function returnOrderGoodsAction(input: {
  orderId: string;
  items: Array<{ orderItemId: string; quantity: number | string }>;
  methodId: string | null;
  reason: string;
}): Promise<ActionResult<{ amount: number; refunded: number }>> {
  return runAction("Order return error", async () => {
    const context = await requirePermission("orders.manage");
    const orderId = requireId(input?.orderId);
    const methodId = input?.methodId && UUID_PATTERN.test(input.methodId) ? input.methodId : null;
    if (methodId && !has(context, "orders.pay")) throw new ActionError("Возвращать деньги по заказам вам не разрешено.", 403);
    const items = Array.isArray(input?.items)
      ? input.items.map((item) => ({ orderItemId: item?.orderItemId, quantity: Number(String(item?.quantity ?? "").replace(",", ".")) }))
      : [];
    const unit = await unitOf(context.companyId);
    const result = await withTransaction((client) =>
      returnOrderGoods(client, context.companyId, {
        orderId,
        items,
        methodId,
        reason: typeof input?.reason === "string" ? input.reason : "",
        source: "order",
        registerId: null,
        deviceReturnId: null,
        actor: context,
        unit,
      }),
    );
    return { amount: result.amount, refunded: result.refunded };
  });
}

export async function loadShopSales(input: { period?: string; register?: string; page?: number }): Promise<ActionResult<ShopSalesData>> {
  return runAction("Shop sales error", async () => {
    const context = await requirePermission("sales.view");
    const page = Math.max(1, Math.min(10_000, Math.floor(Number(input?.page) || 1)));
    const register = typeof input?.register === "string" && UUID_PATTERN.test(input.register) ? input.register : "";
    const [data, unit] = await Promise.all([
      shopSales(context.companyId, { period: String(input?.period ?? "today"), register, page, pageSize: SALES_PAGE_SIZE }),
      unitOf(context.companyId),
    ]);
    return { ...data, register, page, pageSize: SALES_PAGE_SIZE, unit };
  });
}

