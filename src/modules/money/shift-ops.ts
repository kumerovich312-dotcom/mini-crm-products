// Opening and closing a cash desk shift: the money pages and the till app both use these. No "use server".
// The difference between what was counted and what the books say is written as «Излишек» / «Недостача».

import type { PoolClient } from "pg";

import { APP_TIME_ZONE, todayInAppZone } from "@/lib/dates";
import { sum } from "@/modules/money/access";
import { insertOperation } from "@/modules/money/operations";
import { cashMethodId, systemCategoryId } from "@/modules/money/settings";
import { readOpenShift } from "@/modules/money/shifts";
import { noticeCashShortage } from "@/modules/telegram/notices";
import { recordAudit, type AuditActor } from "@/server/audit";
import { ActionError } from "@/server/context";

export type ShiftDesk = { accountId: string; warehouseId: string | null; pointName: string | null };

const actorLabel = (actor: AuditActor) => actor.fullName?.trim() || actor.login;

async function recordDifference(
  client: PoolClient,
  actor: AuditActor,
  desk: ShiftDesk,
  difference: number,
  opDate: string,
  shiftId: string | null,
  comment: string,
) {
  const kind = difference > 0 ? "in" : "out";
  return insertOperation(client, actor.companyId, {
    kind,
    amount: Math.round(Math.abs(difference) * 100) / 100,
    opDate,
    accountId: desk.accountId,
    methodId: await cashMethodId(client, actor.companyId),
    categoryId: await systemCategoryId(client, actor.companyId, kind === "in" ? "cash_surplus" : "cash_shortage"),
    warehouseId: desk.warehouseId,
    shiftId,
    comment,
    createdBy: actor.userId,
    createdByName: actorLabel(actor),
  });
}

export async function openDeskShift(
  client: PoolClient,
  actor: AuditActor,
  desk: ShiftDesk,
  counted: number,
  comment: string | null,
  unit: string,
): Promise<{ shiftId: string; difference: number }> {
  const { companyId } = actor;
  const locked = await client.query<{ balance: string }>("select balance from money_accounts where company_id = $1 and id = $2 for update", [
    companyId,
    desk.accountId,
  ]);
  if (await readOpenShift(client, companyId, desk.accountId)) throw new ActionError(`Смена на кассе «${desk.pointName}» уже открыта.`);
  const expected = Number(locked.rows[0].balance);
  const difference = Math.round((counted - expected) * 100) / 100;
  const name = actorLabel(actor);
  if (difference !== 0) {
    await recordDifference(client, actor, desk, difference, todayInAppZone(), null, comment ?? `Пересчёт при открытии смены · ${name}`);
  }
  const shift = await client.query<{ id: string }>(
    `insert into cash_shifts (company_id, account_id, opened_by, opened_by_name, opening_expected, opening_counted)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [companyId, desk.accountId, actor.userId, name, expected, counted],
  );
  await recordAudit(
    actor,
    {
      action: "cash_shift.open",
      entityType: "cash_shift",
      entityId: shift.rows[0].id,
      summary:
        `Открыта смена на кассе «${desk.pointName}»: в кассе ${sum(counted)} ${unit}` +
        (difference !== 0 ? `, ${difference > 0 ? "излишек" : "недостача"} ${sum(Math.abs(difference))} ${unit}` : ""),
      details: { point: desk.pointName, expected, counted, difference, comment },
    },
    client,
  );
  return { shiftId: shift.rows[0].id, difference };
}

export async function closeDeskShift(
  client: PoolClient,
  actor: AuditActor,
  desk: ShiftDesk,
  counted: number,
  comment: string | null,
  unit: string,
): Promise<{ difference: number }> {
  const { companyId } = actor;
  const locked = await client.query<{ balance: string }>("select balance from money_accounts where company_id = $1 and id = $2 for update", [
    companyId,
    desk.accountId,
  ]);
  const shift = await readOpenShift(client, companyId, desk.accountId, true);
  if (!shift) throw new ActionError(`Смена на кассе «${desk.pointName}» уже закрыта.`);
  const expected = Number(locked.rows[0].balance);
  const difference = Math.round((counted - expected) * 100) / 100;
  const name = actorLabel(actor);
  if (difference !== 0) {
    const opened = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: APP_TIME_ZONE }).format(new Date(shift.openedAt));
    await recordDifference(
      client,
      actor,
      desk,
      difference,
      todayInAppZone(),
      shift.id,
      [`Смена ${opened} · ${shift.openedByName}`, comment].filter(Boolean).join(" · ").slice(0, 500),
    );
  }
  await client.query(
    `update cash_shifts
     set closed_at = now(), closed_by = $3, closed_by_name = $4, closing_expected = $5, closing_counted = $6, comment = $7
     where company_id = $1 and id = $2`,
    [companyId, shift.id, actor.userId, name, expected, counted, comment],
  );
  await recordAudit(
    actor,
    {
      action: "cash_shift.close",
      entityType: "cash_shift",
      entityId: shift.id,
      summary:
        `Закрыта смена на кассе «${desk.pointName}»: в кассе ${sum(counted)} ${unit}` +
        (difference !== 0 ? `, ${difference > 0 ? "излишек" : "недостача"} ${sum(Math.abs(difference))} ${unit}` : ", без расхождений"),
      details: { point: desk.pointName, openedBy: shift.openedByName, expected, counted, difference, comment },
    },
    client,
  );
  if (difference < 0) {
    await noticeCashShortage(client, {
      companyId,
      shiftId: shift.id,
      warehouseId: desk.warehouseId,
      pointName: desk.pointName,
      shortage: -difference,
      unit,
      closedBy: name,
      actorUserId: actor.userId,
    });
  }
  return { difference };
}
