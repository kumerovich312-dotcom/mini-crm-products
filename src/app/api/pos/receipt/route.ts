import { findReceipt } from "@/modules/pos/bootstrap";
import { authenticateDevice } from "@/modules/pos/devices";
import { errorMessage, fail, json } from "@/modules/pos/http";

/** A receipt to make a return from: «Т1-0015» (any till of the company) or a bare number of this till. */
export async function GET(request: Request) {
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  try {
    const number = (new URL(request.url).searchParams.get("number") ?? "").slice(0, 20);
    const receipt = await findReceipt(device, number);
    if (!receipt) return fail("Чек с таким номером не найден. Если он продан без интернета — дождитесь, пока касса его отправит.", 404);
    return json({ receipt });
  } catch (error) {
    const { message, status } = errorMessage("POS receipt error", error);
    return fail(message, status);
  }
}
