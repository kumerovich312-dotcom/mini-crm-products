"use server";

// «Поставщики»: the list with debts, the card, оплата поставщику and money the supplier gave back.

import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { currencyLabel } from "@/lib/money";
import { getCompany } from "@/modules/catalog/queries";
import {
  actorName,
  cleanDate,
  cleanLines,
  cleanText,
  isUuid,
  moneyAccess,
  parseAmount,
  parseCounted,
  requireUuid,
  sum,
} from "@/modules/money/access";
import { insertOperation, requireBalance } from "@/modules/money/operations";
import { placeAccount } from "@/modules/money/places";
import { buildForm, deskPlace, lockAccount, shiftOf, type Place } from "@/modules/money/posting";
import { cashMethodId, systemCategoryId } from "@/modules/money/settings";
import {
  getSupplier,
  listSuppliers,
  receiptPaymentState,
  supplierDebt,
  supplierDocuments,
  supplierEvents,
} from "@/modules/money/suppliers";
import {
  PLACE_LABELS,
  operationNumber,
  type MoneyPlace,
  type SupplierCardData,
  type SupplierDocumentRow,
  type SupplierInput,
  type SupplierPayForm,
  type SupplierPayInput,
  type SupplierRights,
  type SuppliersPageData,
} from "@/modules/money/types";
import { documentNumber } from "@/modules/stock/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";

const rightsOf = (context: CompanyContext): SupplierRights => ({
  manage: has(context, "suppliers.manage"),
  pay: has(context, "suppliers.pay"),
  seeMoney: has(context, "money.view"),
});

export async function loadSuppliersPage(): Promise<ActionResult<SuppliersPageData>> {
  return runAction("Suppliers page load error", async () => {
    const context = await requirePermission("suppliers.view");
    const today = todayInAppZone();
    const [company, rows] = await Promise.all([getCompany(context.companyId), listSuppliers(context.companyId, today)]);
    return { currency: company.currency, today, rights: rightsOf(context), rows };
  });
}

export async function loadSupplierCard(id: string): Promise<ActionResult<SupplierCardData>> {
  return runAction("Supplier card load error", async () => {
    const context = await requirePermission("suppliers.view");
    const supplierId = requireUuid(id, "Поставщик не найден.");
    const { companyId } = context;
    const today = todayInAppZone();
    const pool = getPool();
    const supplier = await getSupplier(pool, companyId, supplierId);
    if (!supplier) throw new ActionError("Поставщик не найден.", 404);
    const [company, state, history, documents] = await Promise.all([
      getCompany(companyId),
      supplierDebt(pool, companyId, supplierId, today),
      supplierEvents(companyId, supplierId, today),
      supplierDocuments(companyId, supplierId),
    ]);
    if (!state) throw new ActionError("Поставщик не найден.", 404);
    return {
      currency: company.currency,
      today,
      rights: rightsOf(context),
      supplier,
      summary: state.row,
      events: history.events,
      due: history.due,
      documents: documents as SupplierDocumentRow[],
    };
  });
}

// ---------------------------------------------------------------------------
// The supplier
// ---------------------------------------------------------------------------

function cleanSupplier(input: SupplierInput, today: string) {
  const name = cleanText(input?.name, "Название", 200);
  if (!name) throw new ActionError("Название: укажите, как называется поставщик.");
  const days = String(input.paymentDays ?? "").trim();
  let paymentDays: number | null = null;
  if (days) {
    if (!/^\d{1,3}$/.test(days) || Number(days) > 365) throw new ActionError("Отсрочка: число дней от 0 до 365, или пусто — платим сразу.");
    paymentDays = Number(days);
  }
  const debtText = String(input.openingDebt ?? "").trim();
  const openingDebt = debtText ? parseCounted(debtText) : 0;
  if (openingDebt === null) throw new ActionError("Начальный долг: укажите сумму или оставьте пустым.");
  let openingDebtOn: string | null = null;
  if (openingDebt > 0) {
    openingDebtOn = input.openingDebtOn ? cleanDate(input.openingDebtOn, "Дата начального долга") : today;
    if (openingDebtOn > today) throw new ActionError("Дата начального долга не может быть позже сегодняшней.");
  }
  return {
    name,
    phone: cleanText(input.phone, "Телефон", 40),
    contact: cleanText(input.contact, "Контактное лицо", 120),
    paymentDays,
    details: cleanLines(input.details, "Реквизиты", 1000),
    comment: cleanLines(input.comment, "Комментарий", 1000),
    openingDebt,
    openingDebtOn,
  };
}

export async function saveSupplier(input: SupplierInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Supplier save error", async () => {
    const context = await requirePermission("suppliers.manage");
    const { companyId } = context;
    const today = todayInAppZone();
    const data = cleanSupplier(input, today);
    const unit = currencyLabel((await getCompany(companyId)).currency);
    return withTransaction(async (client) => {
      if (input.id) {
        const id = requireUuid(input.id, "Поставщик не найден.");
        const before = await getSupplier(client, companyId, id, true);
        if (!before) throw new ActionError("Поставщик не найден.", 404);
        await client.query(
          `update suppliers
           set name = $3, phone = $4, contact = $5, payment_days = $6, details = $7, comment = $8, opening_debt = $9, opening_debt_on = $10
           where company_id = $1 and id = $2`,
          [companyId, id, data.name, data.phone, data.contact, data.paymentDays, data.details, data.comment, data.openingDebt, data.openingDebtOn],
        );
        const changes = diffFields(
          {
            name: before.name,
            phone: before.phone,
            contact: before.contact,
            paymentDays: before.paymentDays,
            details: before.details,
            comment: before.comment,
            openingDebt: before.openingDebt,
            openingDebtOn: before.openingDebtOn,
          },
          data,
        );
        if (Object.keys(changes).length > 0) {
          await recordAudit(
            context,
            {
              action: "supplier.update",
              entityType: "supplier",
              entityId: id,
              summary:
                `Изменён поставщик «${data.name}»` +
                (changes.openingDebt ? `: начальный долг ${sum(before.openingDebt)} → ${sum(data.openingDebt)} ${unit}` : ""),
              details: { changes },
            },
            client,
          );
        }
        return { id };
      }
      const created = await client.query<{ id: string }>(
        `insert into suppliers (company_id, name, phone, contact, payment_days, details, comment, opening_debt, opening_debt_on, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         returning id`,
        [companyId, data.name, data.phone, data.contact, data.paymentDays, data.details, data.comment, data.openingDebt, data.openingDebtOn, context.userId],
      );
      await recordAudit(
        context,
        {
          action: "supplier.create",
          entityType: "supplier",
          entityId: created.rows[0].id,
          summary: `Новый поставщик «${data.name}»` + (data.openingDebt > 0 ? `, начальный долг ${sum(data.openingDebt)} ${unit}` : ""),
          details: data,
        },
        client,
      );
      return created.rows[0];
    });
  });
}

/** A supplier we no longer work with leaves the lists; the history stays. */
export async function setSupplierArchived(id: string, archived: boolean): Promise<ActionResult<null>> {
  return runAction("Supplier archive error", async () => {
    const context = await requirePermission("suppliers.manage");
    const { companyId } = context;
    const supplierId = requireUuid(id, "Поставщик не найден.");
    const unit = currencyLabel((await getCompany(companyId)).currency);
    return withTransaction(async (client) => {
      const supplier = await getSupplier(client, companyId, supplierId, true);
      if (!supplier) throw new ActionError("Поставщик не найден.", 404);
      if (supplier.archived === Boolean(archived)) return null;
      if (archived) {
        const state = await supplierDebt(client, companyId, supplierId, todayInAppZone());
        const debt = state?.debt ?? 0;
        if (debt > 0) throw new ActionError(`Поставщику ещё должны ${sum(debt)} ${unit}. В архив — после расчёта.`);
        if (debt < 0) throw new ActionError(`Поставщик должен вам ${sum(-debt)} ${unit}. В архив — после расчёта.`);
      }
      await client.query(
        "update suppliers set archived_at = case when $3 then now() else null end where company_id = $1 and id = $2",
        [companyId, supplierId, Boolean(archived)],
      );
      await recordAudit(
        context,
        {
          action: archived ? "supplier.archive" : "supplier.restore",
          entityType: "supplier",
          entityId: supplierId,
          summary: `Поставщик «${supplier.name}» ${archived ? "убран в архив" : "возвращён из архива"}`,
        },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Paying
// ---------------------------------------------------------------------------

export async function loadSupplierPayForm(supplierId: string, documentId?: string | null): Promise<ActionResult<SupplierPayForm>> {
  return runAction("Supplier pay form load error", async () => {
    const context = await requirePermission("suppliers.pay");
    const { companyId } = context;
    const id = requireUuid(supplierId, "Поставщик не найден.");
    const today = todayInAppZone();
    const pool = getPool();
    const supplier = await getSupplier(pool, companyId, id);
    if (!supplier) throw new ActionError("Поставщик не найден.", 404);
    const access = await moneyAccess(context);
    // Paying a supplier is its own right: from any place, by any method, the balances shown.
    const [state, form, receipt] = await Promise.all([
      supplierDebt(pool, companyId, id, today),
      buildForm(companyId, { ...access, manage: true, full: true }, today),
      isUuid(documentId) ? receiptPaymentState(companyId, documentId, today) : Promise.resolve(null),
    ]);
    return {
      supplierId: id,
      supplierName: supplier.name,
      debt: state?.debt ?? 0,
      due: state?.due ?? [],
      payOptions: form.payOptions.filter((option) => !option.incomeOnly),
      refundOptions: form.payOptions,
      today,
      document:
        receipt && receipt.supplierId === id && isUuid(documentId) ? { id: documentId, label: receipt.label, unpaid: receipt.unpaid } : null,
    };
  });
}

export async function paySupplier(input: SupplierPayInput): Promise<ActionResult<{ id: string; number: number }>> {
  return runAction("Supplier pay error", async () => {
    const context = await requirePermission("suppliers.pay");
    const { companyId } = context;
    const supplierId = requireUuid(input?.supplierId, "Поставщик не найден.");
    const mode = input.mode;
    if (mode !== "pay" && mode !== "refund") throw new ActionError("Выберите: оплата поставщику или возврат денег от него.");
    const amount = parseAmount(input.amount);
    if (amount === null) throw new ActionError("Сумма: укажите число больше нуля, копейки — не больше двух знаков.");
    const opDate = cleanDate(input.opDate);
    if (opDate > todayInAppZone()) throw new ActionError("Дата не может быть позже сегодняшней.");
    const comment = cleanText(input.comment, "Комментарий", 500);
    const documentId = input.documentId ? requireUuid(input.documentId, "Приёмка не найдена.") : null;
    const unit = currencyLabel((await getCompany(companyId)).currency);
    const refund = mode === "refund";

    return withTransaction(async (client) => {
      const access = await moneyAccess(context, client);
      const supplier = await getSupplier(client, companyId, supplierId, true);
      if (!supplier) throw new ActionError("Поставщик не найден.", 404);

      let documentLabel: string | null = null;
      if (documentId) {
        const found = await client.query<{ kind: string; number: number; status: string; supplier_id: string | null }>(
          "select kind, number, status, supplier_id from stock_documents where company_id = $1 and id = $2",
          [companyId, documentId],
        );
        const doc = found.rows[0];
        if (!doc || doc.kind !== "receipt" || doc.supplier_id !== supplierId) throw new ActionError("Это не приёмка этого поставщика.");
        if (doc.status !== "posted") throw new ActionError("Оплатить можно проведённую приёмку.");
        documentLabel = documentNumber("receipt", doc.number);
      }

      const pay = input.pay;
      let place: Place;
      let methodId: string;
      let methodName: string;
      let shiftId: string | null = null;
      if (typeof pay === "string" && pay.startsWith("cash:") && isUuid(pay.slice(5))) {
        place = await deskPlace(client, companyId, access, pay.slice(5), refund);
        await lockAccount(client, companyId, place.accountId);
        methodId = await cashMethodId(client, companyId);
        methodName = "Наличные";
        shiftId = await shiftOf(client, companyId, { ...access, manage: true }, place);
      } else if (typeof pay === "string" && pay.startsWith("method:") && isUuid(pay.slice(7))) {
        const found = await client.query<{ id: string; name: string; place: MoneyPlace; income_only: boolean; hidden: boolean }>(
          "select id, name, place, income_only, hidden_at is not null as hidden from payment_methods where company_id = $1 and id = $2",
          [companyId, pay.slice(7)],
        );
        const method = found.rows[0];
        if (!method || method.hidden || method.place === "cash") throw new ActionError("Способ оплаты не найден или скрыт. Выберите другой.");
        if (!refund && method.income_only) throw new ActionError(`«${method.name}» — только для прихода.`);
        const account = await placeAccount(client, companyId, method.place === "bank" ? "bank" : "cashless");
        await lockAccount(client, companyId, account.id);
        place = { accountId: account.id, place: method.place, warehouseId: null, pointName: null, label: PLACE_LABELS[method.place], shiftsEnabled: false };
        methodId = method.id;
        methodName = method.name;
      } else {
        throw new ActionError(refund ? "Выберите, куда пришли деньги." : "Выберите, чем платите.");
      }

      if (!refund) await requireBalance(client, companyId, place.accountId, amount, place.label, unit);
      const created = await insertOperation(client, companyId, {
        kind: refund ? "in" : "out",
        amount,
        opDate,
        accountId: place.accountId,
        methodId,
        categoryId: await systemCategoryId(client, companyId, refund ? "supplier_refund" : "supplier_payment"),
        warehouseId: place.warehouseId,
        shiftId,
        supplierId,
        documentId,
        comment,
        createdBy: context.userId,
        createdByName: actorName(context),
      });
      const where = place.place === "cash" ? place.label : `${methodName} (${PLACE_LABELS[place.place].toLowerCase()})`;
      await recordAudit(
        context,
        {
          action: refund ? "supplier.refund" : "supplier.pay",
          entityType: "supplier",
          entityId: supplierId,
          summary:
            `${refund ? "Поставщик вернул деньги" : "Оплата поставщику"} «${supplier.name}» № ${operationNumber(created.number)}: ` +
            `${sum(amount)} ${unit}, ${where}${documentLabel ? `, за ${documentLabel}` : ""}`,
          details: { operation: created.number, amount, opDate, place: place.label, method: methodName, document: documentLabel, comment },
        },
        client,
      );
      return created;
    });
  });
}
