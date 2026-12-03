import { authenticateDevice } from "@/modules/pos/devices";
import { fail, json, limited, readBody, verifyPerson } from "@/modules/pos/http";
import type { PosCashier } from "@/modules/pos/types";
import { loadPermissions } from "@/server/rights";

/**
 * A seller logs in at the till with their phone and password (checked here, by the server). After that the
 * till can let them in without internet: it keeps its own check of the password, never the password itself.
 */
export async function POST(request: Request) {
  const blocked = limited(request, "pos-login", 20);
  if (blocked) return blocked;
  const device = await authenticateDevice(request);
  if (!device) return fail("Касса не привязана к системе. Привяжите её заново.", 401);
  const body = await readBody<{ login: string; password: string }>(request);
  const person = await verifyPerson(body.login, body.password, device.companyId);
  if (person === "disabled") return fail("Доступ закрыт. Обратитесь к руководителю.", 403);
  if (!person) return fail("Неверный телефон или пароль.", 401);
  const rights = await loadPermissions(device.companyId, person.role);
  const cashier: PosCashier = {
    userId: person.userId,
    name: person.name,
    login: person.login,
    rights: { sell: rights.includes("pos.sell"), return: rights.includes("pos.return"), discount: rights.includes("pos.discount") },
  };
  if (!cashier.rights.sell) return fail("Продавать в кассе вам не разрешено. Обратитесь к руководителю.", 403);
  return json({ cashier });
}
