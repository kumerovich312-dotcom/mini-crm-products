import { todayInAppZone, APP_TIME_ZONE } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { bindDevice, createRegister, listRegisters } from "@/modules/pos/devices";
import { errorMessage, fail, json, limited, readBody, verifyPerson } from "@/modules/pos/http";
import { withTransaction } from "@/server/action";
import { loadPermissions } from "@/server/rights";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type BindBody = {
  login: string;
  password: string;
  /** Bind to this till… */
  registerId: string;
  /** …or make a new till at this point and bind to it. */
  newRegister: { warehouseId: string; name?: string };
  label: string;
};

/**
 * First start of the till app on a computer: an owner or admin enters their phone and password.
 * Without a till chosen — the tills and points of the company; with one — the key of this computer.
 */
export async function POST(request: Request) {
  const blocked = limited(request, "pos-bind");
  if (blocked) return blocked;
  const body = await readBody<BindBody>(request);
  const person = await verifyPerson(body.login, body.password, null);
  if (person === "disabled") return fail("Доступ в систему закрыт. Обратитесь к руководителю.", 403);
  if (!person) return fail("Неверный телефон или пароль.", 401);
  const rights = await loadPermissions(person.companyId, person.role);
  if (!rights.includes("pos.registers")) return fail("Привязать кассу может владелец или администратор.", 403);
  const actor = { userId: person.userId, login: person.login, companyId: person.companyId, role: person.role, fullName: person.fullName };

  try {
    const registerId = typeof body.registerId === "string" && UUID_PATTERN.test(body.registerId) ? body.registerId : null;
    const newPoint =
      body.newRegister && typeof body.newRegister.warehouseId === "string" && UUID_PATTERN.test(body.newRegister.warehouseId)
        ? body.newRegister
        : null;
    if (!registerId && !newPoint) {
      const pool = getPool();
      const [registers, points, company] = await Promise.all([
        listRegisters(pool, person.companyId, todayInAppZone(), APP_TIME_ZONE),
        pool.query<{ id: string; name: string }>(
          "select id, name from warehouses where company_id = $1 and archived_at is null order by sort_order, name",
          [person.companyId],
        ),
        pool.query<{ name: string }>("select name from companies where id = $1", [person.companyId]),
      ]);
      return json({
        company: company.rows[0]?.name ?? "",
        registers: registers
          .filter((register) => !register.archived)
          .map((register) => ({
            id: register.id,
            code: register.code,
            name: register.name,
            pointName: register.pointName,
            bound: register.device !== null,
            lastSeenAt: register.device?.lastSeenAt ?? null,
          })),
        points: points.rows,
      });
    }
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 120) : null;
    const result = await withTransaction(async (client) => {
      const id = registerId ?? (await createRegister(client, actor, { warehouseId: newPoint!.warehouseId, name: newPoint!.name ?? null })).id;
      const bound = await bindDevice(client, actor, id, label);
      return { token: bound.token, registerId: id };
    });
    return json(result);
  } catch (error) {
    const { message, status } = errorMessage("POS bind error", error);
    return fail(message, status);
  }
}
