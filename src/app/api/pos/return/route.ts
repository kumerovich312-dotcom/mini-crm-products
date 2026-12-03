import { auditActor, readSeller, returnOrderGoods } from "@/modules/orders/sales";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json, readBody } from "@/modules/pos/http";
import type { PosReturnInput } from "@/modules/pos/types";
import { withTransaction } from "@/server/action";
import { ActionError } from "@/server/context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);

/**
 * Goods brought back to the till: back to this point, the money from this till's desk. The receipt comes
 * by its id in the system, or — for a return made without internet — by the device's id of a sale of this till.
 */
export async function POST(request: Request) {
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  const body = await readBody<PosReturnInput>(request);
  try {
    if (!isUuid(body.id)) throw new ActionError("Неверные данные возврата.");
    const result = await withTransaction(async (client) => {
      let orderId = isUuid(body.orderId) ? body.orderId : null;
      if (!orderId && isUuid(body.deviceSaleId)) {
        const sale = await client.query<{ id: string }>("select id from orders where company_id = $1 and device_sale_id = $2", [
          device.companyId,
          body.deviceSaleId,
        ]);
        orderId = sale.rows[0]?.id ?? null;
        if (!orderId) throw new ActionError("Чека этого возврата ещё нет в системе: сначала должен уйти сам чек.", 409);
      }
      if (!orderId) throw new ActionError("Чек не найден.", 404);
      const seller = await readSeller(client, device.companyId, String(body.sellerId ?? ""));
      if (!seller) throw new ActionError("Войдите в кассу заново.", 403);
      if (!seller.rights.return) throw new ActionError("Оформлять возвраты вам не разрешено. Позовите администратора.", 403);
      return returnOrderGoods(client, device.companyId, {
        orderId,
        items: Array.isArray(body.items) ? body.items : [],
        methodId: isUuid(body.methodId) ? body.methodId : null,
        reason: typeof body.reason === "string" ? body.reason : "",
        source: "pos",
        registerId: device.register.id,
        deviceReturnId: body.id!,
        actor: auditActor(device.companyId, seller),
        unit: device.unit,
        at: { warehouseId: device.register.warehouseId, pointName: device.register.pointName },
        returnedAt: typeof body.returnedAt === "string" ? body.returnedAt.slice(0, 40) : null,
        refund: typeof body.refund === "number" ? body.refund : null,
      });
    });
    return json(result);
  } catch (error) {
    const { message, status } = errorMessage("POS return error", error);
    return fail(message, status);
  }
}
