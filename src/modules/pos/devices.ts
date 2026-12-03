// Tills and the computers they work on. No "use server": the /api/pos/* routes and the registers actions call
// these. A computer gets its key once, when an owner or admin binds it to a till; only the key's hash is kept.

import { createHash, randomBytes } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import type { TillContext } from "@/modules/orders/sales";
import { recordAudit, type AuditActor } from "@/server/audit";
import { ActionError } from "@/server/context";

type Runner = Pool | PoolClient;

/** A till that was unbound may still send the receipts it made before, for this long. */
const REVOKED_GRACE_MS = 3 * 24 * 3600_000;

export const hashDeviceToken = (token: string) => createHash("sha256").update(token).digest("hex");

export type DeviceContext = TillContext & {
  deviceId: string;
  /** Unbound (or its till archived): only the receipts made before go through. */
  revoked: boolean;
  companyName: string;
  currency: string;
};

function tokenOf(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header.trim());
  return match ? match[1] : null;
}

/** The till the request comes from, by the key in `Authorization: Bearer …`. */
export async function authenticateDevice(request: Request, options: { allowRevoked?: boolean } = {}): Promise<DeviceContext | null> {
  const token = tokenOf(request);
  if (!token) return null;
  const result = await getPool().query<{
    device_id: string;
    company_id: string;
    revoked_at: string | null;
    last_seen_at: string | null;
    register_id: string;
    code: string;
    register_name: string;
    register_archived: string | null;
    warehouse_id: string;
    point_name: string;
    company_name: string;
    currency: string;
  }>(
    `select d.id as device_id, d.company_id, d.revoked_at, d.last_seen_at, r.id as register_id, r.code, r.name as register_name,
            r.archived_at as register_archived, r.warehouse_id, w.name as point_name, c.name as company_name, c.currency
     from pos_devices d
     join pos_registers r on r.id = d.register_id and r.company_id = d.company_id
     join warehouses w on w.id = r.warehouse_id and w.company_id = r.company_id
     join companies c on c.id = d.company_id
     where d.token_hash = $1`,
    [hashDeviceToken(token)],
  );
  const row = result.rows[0];
  if (!row) return null;
  const revokedAt = row.revoked_at ?? row.register_archived;
  const revoked = revokedAt !== null;
  if (revoked && (!options.allowRevoked || Date.now() - Date.parse(revokedAt) > REVOKED_GRACE_MS)) return null;
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 30_000) {
    await getPool().query("update pos_devices set last_seen_at = now() where id = $1", [row.device_id]);
  }
  return {
    companyId: row.company_id,
    deviceId: row.device_id,
    revoked,
    register: { id: row.register_id, code: row.code, name: row.register_name, warehouseId: row.warehouse_id, pointName: row.point_name },
    unit: currencyLabel(row.currency),
    companyName: row.company_name,
    currency: row.currency,
  };
}

// ---------------------------------------------------------------------------
// Tills
// ---------------------------------------------------------------------------

export type RegisterRow = {
  id: string;
  code: string;
  name: string;
  warehouseId: string;
  pointName: string;
  lastNumber: number;
  archived: boolean;
  device: { id: string; label: string | null; boundByName: string; createdAt: string; lastSeenAt: string | null } | null;
  salesToday: number;
};

export async function listRegisters(runner: Runner, companyId: string, today: string, timeZone: string): Promise<RegisterRow[]> {
  const result = await runner.query<{
    id: string;
    code: string;
    name: string;
    warehouse_id: string;
    point_name: string;
    last_number: number;
    archived: boolean;
    device_id: string | null;
    label: string | null;
    bound_by_name: string | null;
    bound_at: string | null;
    last_seen_at: string | null;
    sales_today: string;
  }>(
    `select r.id, r.code, r.name, r.warehouse_id, w.name as point_name, r.last_number, r.archived_at is not null as archived,
            d.id as device_id, d.label, d.bound_by_name, d.created_at as bound_at, d.last_seen_at,
            (select coalesce(sum(o.total), 0) from orders o
             where o.company_id = r.company_id and o.register_id = r.id and (o.created_at at time zone $3)::date = $2::date) as sales_today
     from pos_registers r
     join warehouses w on w.id = r.warehouse_id and w.company_id = r.company_id
     left join pos_devices d on d.register_id = r.id and d.company_id = r.company_id and d.revoked_at is null
     where r.company_id = $1
     order by r.archived_at nulls first, w.sort_order, length(r.code), r.code`,
    [companyId, today, timeZone],
  );
  return result.rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    warehouseId: row.warehouse_id,
    pointName: row.point_name,
    lastNumber: row.last_number,
    archived: row.archived,
    device: row.device_id
      ? { id: row.device_id, label: row.label, boundByName: row.bound_by_name ?? "", createdAt: row.bound_at ?? "", lastSeenAt: row.last_seen_at }
      : null,
    salesToday: Number(row.sales_today),
  }));
}

const CODE_PATTERN = /^[А-ЯЁA-Z][А-ЯЁA-Z0-9]{0,3}$/;

/** The next free code: Т1, Т2… */
async function nextCode(client: PoolClient, companyId: string): Promise<string> {
  const taken = await client.query<{ code: string }>("select code from pos_registers where company_id = $1", [companyId]);
  const codes = new Set(taken.rows.map((row) => row.code));
  for (let index = 1; index < 1000; index += 1) {
    if (!codes.has(`Т${index}`)) return `Т${index}`;
  }
  throw new ActionError("Слишком много касс.");
}

export async function createRegister(
  client: PoolClient,
  actor: AuditActor,
  input: { warehouseId: string; name?: string | null; code?: string | null },
): Promise<{ id: string; code: string; name: string }> {
  const point = await client.query<{ name: string; archived: boolean }>(
    "select name, archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
    [actor.companyId, input.warehouseId],
  );
  if (!point.rows[0]) throw new ActionError("Точка не найдена.");
  if (point.rows[0].archived) throw new ActionError(`Точка «${point.rows[0].name}» в архиве.`);
  await client.query("select pg_advisory_xact_lock(hashtext('pos_registers:' || $1))", [actor.companyId]);
  const code = input.code?.trim().toUpperCase() || (await nextCode(client, actor.companyId));
  if (!CODE_PATTERN.test(code)) throw new ActionError("Код кассы: буква и до трёх букв или цифр, например Т1.");
  const count = await client.query<{ count: number }>(
    "select count(*)::int as count from pos_registers where company_id = $1 and warehouse_id = $2",
    [actor.companyId, input.warehouseId],
  );
  const name = (input.name?.trim().replace(/\s+/g, " ") || `Касса ${count.rows[0].count + 1}`).slice(0, 60);
  const created = await client.query<{ id: string }>(
    "insert into pos_registers (company_id, warehouse_id, code, name) values ($1, $2, $3, $4) returning id",
    [actor.companyId, input.warehouseId, code, name],
  );
  await recordAudit(
    actor,
    {
      action: "pos_register.create",
      entityType: "pos_register",
      entityId: created.rows[0].id,
      summary: `Новая касса «${name}» (чеки ${code}) на точке «${point.rows[0].name}»`,
      details: { code, name, point: point.rows[0].name },
    },
    client,
  );
  return { id: created.rows[0].id, code, name };
}

/** Binds this computer to the till: the old computer of the till (if any) is unbound. Returns the key. */
export async function bindDevice(
  client: PoolClient,
  actor: AuditActor,
  registerId: string,
  label: string | null,
): Promise<{ token: string; deviceId: string }> {
  const register = await client.query<{ code: string; name: string; point_name: string; archived: boolean }>(
    `select r.code, r.name, w.name as point_name, r.archived_at is not null as archived
     from pos_registers r
     join warehouses w on w.id = r.warehouse_id and w.company_id = r.company_id
     where r.company_id = $1 and r.id = $2
     for update of r`,
    [actor.companyId, registerId],
  );
  const row = register.rows[0];
  if (!row) throw new ActionError("Касса не найдена.");
  if (row.archived) throw new ActionError(`Касса «${row.name}» в архиве.`);
  const old = await client.query<{ id: string }>(
    "update pos_devices set revoked_at = now() where company_id = $1 and register_id = $2 and revoked_at is null returning id",
    [actor.companyId, registerId],
  );
  const token = randomBytes(32).toString("base64url");
  const name = actor.fullName?.trim() || actor.login;
  const created = await client.query<{ id: string }>(
    `insert into pos_devices (company_id, register_id, token_hash, label, bound_by, bound_by_name, last_seen_at)
     values ($1, $2, $3, $4, $5, $6, now()) returning id`,
    [actor.companyId, registerId, hashDeviceToken(token), label?.slice(0, 120) || null, actor.userId, name.slice(0, 200)],
  );
  await recordAudit(
    actor,
    {
      action: "pos_device.bind",
      entityType: "pos_register",
      entityId: registerId,
      summary: `Компьютер привязан к кассе «${row.name}» (${row.point_name})${old.rows.length > 0 ? ", прежний отвязан" : ""}`,
      details: { register: row.name, code: row.code, label, replaced: old.rows.length > 0 },
    },
    client,
  );
  return { token, deviceId: created.rows[0].id };
}
