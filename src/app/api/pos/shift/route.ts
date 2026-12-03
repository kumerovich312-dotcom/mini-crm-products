import { ensureDesk } from "@/modules/money/places";
import { closeDeskShift, openDeskShift } from "@/modules/money/shift-ops";
import { auditActor, readSeller } from "@/modules/orders/sales";
import { tillShift } from "@/modules/pos/bootstrap";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json, readBody } from "@/modules/pos/http";
import { withTransaction } from "@/server/action";
import { ActionError } from "@/server/context";

function counted(value: unknown): number | null {
  const text = String(value ?? "").replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number < 1e12 ? number : null;
}

/** Opens or closes the shift of the till's point desk (needs internet: the cash is counted against the books). */
export async function POST(request: Request) {
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  const body = await readBody<{ action: string; sellerId: string; counted: string | number; comment: string }>(request);
  try {
    const amount = counted(body.counted);
    if (amount === null) throw new ActionError("Сколько в кассе: укажите сумму, можно 0.");
    const comment = typeof body.comment === "string" ? body.comment.trim().slice(0, 500) || null : null;
    const result = await withTransaction(async (client) => {
      const seller = await readSeller(client, device.companyId, String(body.sellerId ?? ""));
      if (!seller || !seller.rights.sell) throw new ActionError("Войдите в кассу заново.", 403);
      const desk = await ensureDesk(client, device.companyId, device.register.warehouseId);
      const place = { accountId: desk.id, warehouseId: device.register.warehouseId, pointName: device.register.pointName };
      const actor = auditActor(device.companyId, seller);
      if (body.action === "open") return openDeskShift(client, actor, place, amount, comment, device.unit);
      if (body.action === "close") return closeDeskShift(client, actor, place, amount, comment, device.unit);
      throw new ActionError("Неизвестное действие.");
    });
    return json({ difference: result.difference, shift: await tillShift(device.companyId, device.register.warehouseId) });
  } catch (error) {
    const { message, status } = errorMessage("POS shift error", error);
    return fail(message, status);
  }
}
