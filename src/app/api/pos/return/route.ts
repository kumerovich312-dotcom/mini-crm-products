import { auditActor, readSeller, returnOrderGoods } from "@/modules/orders/sales";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json, readBody } from "@/modules/pos/http";
import type { PosReturnInput } from "@/modules/pos/types";
import { withTransaction } from "@/server/action";
import { ActionError } from "@/server/context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Goods brought back to the till (online only): back to this point, the money from this till's desk. */
export async function POST(request: Request) {
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  const body = await readBody<PosReturnInput>(request);
  try {
    if (typeof body.id !== "string" || !UUID_PATTERN.test(body.id)) throw new ActionError("Неверные данные возврата.");
    if (typeof body.orderId !== "string" || !UUID_PATTERN.test(body.orderId)) throw new ActionError("Чек не найден.", 404);
    const result = await withTransaction(async (client) => {
      const seller = await readSeller(client, device.companyId, String(body.sellerId ?? ""));
      if (!seller) throw new ActionError("Войдите в кассу заново.", 403);
      if (!seller.rights.return) throw new ActionError("Оформлять возвраты вам не разрешено. Позовите администратора.", 403);
      return returnOrderGoods(client, device.companyId, {
        orderId: body.orderId!,
        items: Array.isArray(body.items) ? body.items : [],
        methodId: typeof body.methodId === "string" && UUID_PATTERN.test(body.methodId) ? body.methodId : null,
        reason: typeof body.reason === "string" ? body.reason : "",
        source: "pos",
        registerId: device.register.id,
        deviceReturnId: body.id!,
        actor: auditActor(device.companyId, seller),
        unit: device.unit,
        at: { warehouseId: device.register.warehouseId, pointName: device.register.pointName },
      });
    });
    return json(result);
  } catch (error) {
    const { message, status } = errorMessage("POS return error", error);
    return fail(message, status);
  }
}
