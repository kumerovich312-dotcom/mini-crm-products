import { postShopSale } from "@/modules/orders/sales";
import { registerLastNumber } from "@/modules/pos/bootstrap";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json, readBody } from "@/modules/pos/http";
import type { PosSale, PosSyncResult } from "@/modules/pos/types";
import { withTransaction } from "@/server/action";

const MAX_SALES = 50;

/**
 * Receipts the till made (maybe offline). Each is written in its own transaction and only once: a receipt
 * sent again answers «duplicate». A sale is not refused for what it did in the shop — only for data that
 * cannot be written; such a receipt stays on the till with the message.
 */
export async function POST(request: Request) {
  // A till unbound a moment ago still delivers the receipts it made before.
  const device = await authenticateDevice(request, { allowRevoked: true });
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  const body = await readBody<{ sales: PosSale[] }>(request);
  const sales = Array.isArray(body.sales) ? body.sales.slice(0, MAX_SALES) : [];
  const results: PosSyncResult["results"] = [];
  for (const sale of sales) {
    const id = typeof sale?.id === "string" ? sale.id : "";
    try {
      const written = await withTransaction((client) => postShopSale(client, device, sale));
      results.push({ id, status: written.status, number: written.number });
    } catch (error) {
      const { message } = errorMessage("POS sale sync error", error);
      results.push({ id, status: "error", error: message });
    }
  }
  const response: PosSyncResult = { results, lastNumber: await registerLastNumber(device.register.id) };
  return json(response);
}
