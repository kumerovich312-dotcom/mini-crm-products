// Writing money: where an operation goes, the shift it belongs to, and the operation dialog.
// No "use server": the money, settings and supplier actions call these inside their transactions.

import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { isUuid, requireDesk, worksAtDesk, type MoneyAccess } from "@/modules/money/access";
import { placeLabel } from "@/modules/money/operations";
import { ensureDesk, placeAccount } from "@/modules/money/places";
import { listMethods, listMoneyCategories } from "@/modules/money/settings";
import { readOpenShift } from "@/modules/money/shifts";
import { listSuppliers } from "@/modules/money/suppliers";
import { PLACE_LABELS, type DebtSummary, type MoneyPlace, type OperationFormData, type PayOption, type PayRef, type PlaceOption } from "@/modules/money/types";
import { workingEmployeeNames } from "@/modules/staff/queries";
import { listWarehouses } from "@/modules/stock/warehouses";
import { ActionError } from "@/server/context";

// Where an operation goes
// ---------------------------------------------------------------------------

export type Place = {
  accountId: string;
  place: MoneyPlace;
  /** The point of a cash desk. */
  warehouseId: string | null;
  pointName: string | null;
  label: string;
  shiftsEnabled: boolean;
};

/** Locks the place: a shift cannot close while an operation is being written to it. */
export async function lockAccount(client: PoolClient, companyId: string, accountId: string) {
  await client.query("select id from money_accounts where company_id = $1 and id = $2 for update", [companyId, accountId]);
}

export async function deskPlace(client: PoolClient, companyId: string, access: MoneyAccess, warehouseId: string, incoming: boolean): Promise<Place> {
  const found = await client.query<{ name: string; archived: boolean }>(
    "select name, archived_at is not null as archived from warehouses where company_id = $1 and id = $2",
    [companyId, warehouseId],
  );
  const point = found.rows[0];
  if (!point) throw new ActionError("Точка не найдена.", 404);
  requireDesk(access, warehouseId, point.name);
  if (point.archived && incoming) throw new ActionError(`Точка «${point.name}» в архиве: в её кассу деньги не принимают.`);
  const desk = await ensureDesk(client, companyId, warehouseId);
  return {
    accountId: desk.id,
    place: "cash",
    warehouseId,
    pointName: point.name,
    label: placeLabel("cash", point.name),
    shiftsEnabled: desk.shiftsEnabled,
  };
}

/** «Откуда» / «Куда» of a transfer. */
export async function placeOf(client: PoolClient, companyId: string, access: MoneyAccess, ref: unknown, incoming: boolean): Promise<Place> {
  if (ref === "place:cashless" || ref === "place:bank") {
    const place = ref === "place:cashless" ? "cashless" : "bank";
    const account = await placeAccount(client, companyId, place);
    return { accountId: account.id, place, warehouseId: null, pointName: null, label: PLACE_LABELS[place], shiftsEnabled: false };
  }
  if (typeof ref === "string" && ref.startsWith("cash:") && isUuid(ref.slice(5))) {
    return deskPlace(client, companyId, access, ref.slice(5), incoming);
  }
  throw new ActionError(incoming ? "Выберите, куда переводите деньги." : "Выберите, откуда переводите деньги.");
}

/**
 * The open shift an operation belongs to. A cash desk that works by shifts takes money only in an open
 * shift — except from those who may make any operation (they correct the books after the fact).
 */
export async function shiftOf(
  client: PoolClient,
  companyId: string,
  access: MoneyAccess,
  desk: { accountId: string; shiftsEnabled: boolean; pointName: string | null },
): Promise<string | null> {
  const open = await readOpenShift(client, companyId, desk.accountId);
  if (!open && desk.shiftsEnabled && !access.manage) {
    throw new ActionError(`Касса «${desk.pointName ?? ""}» работает по сменам: сначала откройте смену.`);
  }
  return open?.id ?? null;
}

/** The shift of the point's cash desk, for card and MKassa taken at the point (they show in its shift). */
export async function pointShift(client: PoolClient, companyId: string, access: MoneyAccess, warehouseId: string | null): Promise<string | null> {
  if (!warehouseId) return null;
  const result = await client.query<{ id: string; shifts_enabled: boolean; name: string; shift_id: string | null }>(
    `select a.id, a.shifts_enabled, w.name, s.id as shift_id
     from money_accounts a
     join warehouses w on w.id = a.warehouse_id and w.company_id = a.company_id
     left join cash_shifts s on s.account_id = a.id and s.closed_at is null
     where a.company_id = $1 and a.kind = 'cash' and a.warehouse_id = $2`,
    [companyId, warehouseId],
  );
  const desk = result.rows[0];
  if (!desk) return null;
  if (!desk.shift_id && desk.shifts_enabled && !access.manage) {
    throw new ActionError(`Касса «${desk.name}» работает по сменам: сначала откройте смену.`);
  }
  return desk.shift_id;
}

// ---------------------------------------------------------------------------
// The operation dialog
// ---------------------------------------------------------------------------

export async function buildForm(companyId: string, access: MoneyAccess, today: string): Promise<OperationFormData> {
  const pool = getPool();
  const [warehouses, desks, methods, categories, people, cashless, bank] = await Promise.all([
    listWarehouses(companyId, { includeArchived: true }),
    pool.query<{ warehouse_id: string; balance: string; shifts_enabled: boolean; open: boolean }>(
      `select a.warehouse_id, a.balance, a.shifts_enabled,
              exists (select 1 from cash_shifts s where s.account_id = a.id and s.closed_at is null) as open
       from money_accounts a
       where a.company_id = $1 and a.kind = 'cash'`,
      [companyId],
    ),
    listMethods(companyId),
    listMoneyCategories(companyId),
    workingEmployeeNames(companyId),
    placeAccount(pool, companyId, "cashless"),
    placeAccount(pool, companyId, "bank"),
  ]);
  const deskOf = new Map(desks.rows.map((row) => [row.warehouse_id, row]));
  const balances: Record<Exclude<MoneyPlace, "cash">, number> = { cashless: cashless.balance, bank: bank.balance };

  const visible = warehouses.filter((point) => worksAtDesk(access, point.id));
  const payOptions: PayOption[] = visible
    .filter((point) => !point.archivedAt)
    .map((point) => {
      const desk = deskOf.get(point.id);
      return {
        value: `cash:${point.id}` as PayRef,
        label: point.name,
        place: "cash" as const,
        balance: Number(desk?.balance ?? 0),
        incomeOnly: false,
        needsShift: Boolean(desk?.shifts_enabled && !desk.open && !access.manage),
      };
    });
  for (const method of methods) {
    if (method.hidden || method.place === "cash") continue;
    // At a cash desk one takes card and MKassa payments, but pays only from the desk.
    if (!access.manage && method.place !== "cashless") continue;
    payOptions.push({
      value: `method:${method.id}`,
      label: method.name,
      place: method.place,
      balance: access.full ? balances[method.place] : null,
      incomeOnly: method.incomeOnly || !access.manage,
      needsShift: false,
    });
  }

  const placeOptions: PlaceOption[] = access.manage
    ? [
        ...visible
          .filter((point) => !point.archivedAt || Number(deskOf.get(point.id)?.balance ?? 0) > 0)
          .map((point) => ({
            value: `cash:${point.id}` as const,
            label: placeLabel("cash", point.name),
            place: "cash" as const,
            balance: Number(deskOf.get(point.id)?.balance ?? 0),
          })),
        { value: "place:cashless", label: PLACE_LABELS.cashless, place: "cashless", balance: balances.cashless },
        { value: "place:bank", label: PLACE_LABELS.bank, place: "bank", balance: balances.bank },
      ]
    : [];

  const own = access.ownPoint && payOptions.find((option) => option.value === `cash:${access.ownPoint!.warehouseId}`);
  const firstDesk = payOptions.find((option) => option.place === "cash");
  return {
    today,
    payOptions,
    placeOptions,
    categories: categories
      .filter((category) => !category.hidden && (!category.systemKey || category.systemKey === "sale"))
      .map((category) => ({ id: category.id, name: category.name, direction: category.direction })),
    canTransfer: access.manage,
    people,
    defaultPay: (own || firstDesk)?.value ?? null,
  };
}

export async function debtSummary(companyId: string, today: string): Promise<DebtSummary> {
  const rows = (await listSuppliers(companyId, today)).filter((row) => row.debt > 0);
  const worst = rows.filter((row) => row.overdue > 0).sort((a, b) => b.overdue - a.overdue)[0];
  return {
    total: rows.reduce((total, row) => total + row.debt, 0),
    overdue: rows.reduce((total, row) => total + row.overdue, 0),
    overdueName: worst?.name ?? null,
    suppliers: rows.length,
  };
}

