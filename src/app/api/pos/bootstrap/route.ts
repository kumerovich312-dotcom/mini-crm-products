import { buildBootstrap, registerLastNumber, tillShift } from "@/modules/pos/bootstrap";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json } from "@/modules/pos/http";

/** Everything the till needs to sell offline; `?version=` — what it has: unchanged data is not sent again. */
export async function GET(request: Request) {
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  try {
    const known = new URL(request.url).searchParams.get("version") ?? "";
    const data = await buildBootstrap(device);
    if (known && known === data.version) {
      return json({ unchanged: true, version: data.version, serverTime: data.serverTime, shift: data.shift, lastNumber: data.register.lastNumber });
    }
    return json(data);
  } catch (error) {
    const { message, status } = errorMessage("POS bootstrap error", error);
    // The till keeps selling with what it has; it only needs the shift state.
    if (status === 500) {
      const shift = await tillShift(device.companyId, device.register.warehouseId).catch(() => null);
      const lastNumber = await registerLastNumber(device.register.id).catch(() => null);
      return json({ error: message, shift, lastNumber }, 500);
    }
    return fail(message, status);
  }
}
