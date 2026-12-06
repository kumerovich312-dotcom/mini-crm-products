"use server";

import type { PoolClient } from "pg";

import { todayInAppZone } from "@/lib/dates";
import { getPool } from "@/lib/db/pool";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { getCompany, listCategories } from "@/modules/catalog/queries";
import { searchProductIds } from "@/modules/catalog/product-search";
import { formatQuantity, parseMoney, parseQuantity, variantLabel } from "@/modules/catalog/variant-helpers";
import { namesList } from "@/modules/stock/catalog-stock";
import {
  DOCUMENTS_PAGE_SIZE,
  listDocuments,
  readDocument,
  variantAxisOrder,
  type DocumentListFilters,
} from "@/modules/stock/documents";
import {
  DOCUMENT_KINDS,
  DOCUMENT_STATUS_LABELS,
  documentHasPrice,
  documentNumber,
  isDocumentKind,
  type DocumentKind,
  type DocumentStatus,
  type StockDocument,
  type StockDocumentInput,
  type StockDocumentListItem,
  type StockVariantHit,
  type Warehouse,
} from "@/modules/stock/types";
import { getWarehouse, listWarehouses } from "@/modules/stock/warehouses";
import { ensureSupplierByName, findSupplierId, receiptPaymentState, supplierNames } from "@/modules/money/suppliers";
import { getOwnPoint } from "@/modules/staff/queries";
import type { OwnPoint } from "@/modules/staff/types";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission, type CompanyContext } from "@/server/context";
import { has } from "@/server/permissions";
import type { Category, VariantOptions } from "@/types/database";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 2000;
const STATUSES: DocumentStatus[] = ["draft", "posted", "cancelled"];

const actorName = (context: CompanyContext) => context.fullName?.trim() || context.login;

function requireUuid(value: unknown, message: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError(message, 404);
  return value;
}

function cleanText(value: unknown, label: string, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`${label}: некорректное значение.`);
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return null;
  if (text.length > max) throw new ActionError(`${label}: не больше ${max} символов.`);
  return text;
}

function cleanDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ActionError("Укажите дату документа.");
  }
  return value;
}

/** The user's own point (see «Сотрудники»): new documents open there; with `only` the user works only there. */
function ownPointOf(context: CompanyContext, client?: PoolClient): Promise<OwnPoint | null> {
  return getOwnPoint(context.companyId, context.userId, client);
}

/** With «Только своя точка» documents are made, changed, posted and cancelled only at the own point. */
function requireOwnPoint(own: OwnPoint | null, warehouseId: string) {
  if (own?.only && warehouseId !== own.warehouseId) {
    throw new ActionError(`Вы работаете только со своей точкой «${own.warehouseName}». Этот документ — другой точки.`, 403);
  }
}

/** Whether a user who works only at the own point may open the document: it is from or to that point. */
function seesDocument(own: OwnPoint | null, doc: { warehouseId: string; toWarehouseId: string | null }) {
  return !own?.only || doc.warehouseId === own.warehouseId || doc.toWarehouseId === own.warehouseId;
}

/** A point of the company that is not archived. */
async function requireActiveWarehouse(client: PoolClient, companyId: string, id: unknown, label = "Точка") {
  const point = await getWarehouse(companyId, requireUuid(id, `${label} не найдена.`), client);
  if (!point) throw new ActionError(`${label} не найдена.`, 404);
  if (point.archivedAt) throw new ActionError(`Точка «${point.name}» в архиве. Выберите другую.`);
  return point;
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export type DocumentsPageInput = DocumentListFilters & { page?: number };

export type DocumentsPageData = {
  items: StockDocumentListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
  warehouses: Warehouse[];
  categories: Category[];
  canDraft: boolean;
  canSeeCost: boolean;
  currency: string;
  /** The product the list is narrowed to (?product=…). */
  product: { id: string; name: string; sku: string } | null;
  ownPoint: OwnPoint | null;
};

export async function loadDocumentsPage(input: DocumentsPageInput): Promise<ActionResult<DocumentsPageData>> {
  return runAction("Stock documents load error", async () => {
    const context = await requirePermission("stock.view");
    const filters: DocumentListFilters = {
      kind: input.kind === "returns" || isDocumentKind(input.kind) ? input.kind : null,
      status: STATUSES.includes(input.status as DocumentStatus) ? input.status : null,
      warehouseId: typeof input.warehouseId === "string" && UUID_PATTERN.test(input.warehouseId) ? input.warehouseId : null,
      month: typeof input.month === "string" && /^\d{4}-\d{2}$/.test(input.month) ? input.month : null,
      query: typeof input.query === "string" ? input.query.trim().slice(0, 100) : null,
      productId: typeof input.productId === "string" && UUID_PATTERN.test(input.productId) ? input.productId : null,
    };
    const page = Number.isInteger(input.page) && input.page! > 0 ? input.page! : 1;
    const canSeeCost = has(context, "stock.cost");
    const ownPoint = await ownPointOf(context);
    if (ownPoint?.only) filters.ownPointId = ownPoint.warehouseId;
    const [list, warehouses, categories, company, product] = await Promise.all([
      listDocuments(context.companyId, filters, page, canSeeCost),
      listWarehouses(context.companyId, { includeArchived: true }),
      listCategories(context.companyId),
      getCompany(context.companyId),
      filters.productId
        ? getPool()
            .query<{ id: string; name: string; sku: string }>("select id, name, sku from products where company_id = $1 and id = $2", [
              context.companyId,
              filters.productId,
            ])
            .then((result) => result.rows[0] ?? null)
        : Promise.resolve(null),
    ]);
    return {
      ...list,
      page,
      pageSize: DOCUMENTS_PAGE_SIZE,
      warehouses,
      categories,
      canDraft: has(context, "stock.draft"),
      canSeeCost,
      currency: company.currency,
      product,
      ownPoint,
    };
  });
}

// ---------------------------------------------------------------------------
// One document
// ---------------------------------------------------------------------------

export type StockDocumentPageData = {
  document: StockDocument;
  warehouses: Warehouse[];
  canEdit: boolean;
  canPost: boolean;
  canCancel: boolean;
  canSeeCost: boolean;
  currency: string;
  ownPoint: OwnPoint | null;
  /** Names for «Поставщик» of a receipt or a supplier return. */
  suppliers: string[];
  /** The supplier card opens for those who see suppliers. */
  canSeeSuppliers: boolean;
  canPay: boolean;
  /** A posted receipt: what of it is still unpaid and when it is due (for those who see suppliers). */
  payment: { unpaid: number; amount: number; dueOn: string | null; overdue: boolean } | null;
};

export async function loadStockDocument(id: string): Promise<ActionResult<StockDocumentPageData>> {
  return runAction("Stock document load error", async () => {
    const context = await requirePermission("stock.view");
    const documentId = requireUuid(id, "Документ не найден.");
    const canSeeCost = has(context, "stock.cost");
    const [document, warehouses, company, ownPoint] = await Promise.all([
      readDocument(context.companyId, documentId, { withCost: canSeeCost }),
      listWarehouses(context.companyId, { includeArchived: true }),
      getCompany(context.companyId),
      ownPointOf(context),
    ]);
    if (!document) throw new ActionError("Документ не найден.", 404);
    if (!seesDocument(ownPoint, document)) {
      throw new ActionError(`Документ другой точки. Вы работаете только со своей точкой «${ownPoint?.warehouseName}».`, 403);
    }
    const draft = document.status === "draft";
    // A transfer to the own point from another one is visible but belongs to the sending point.
    const mine = !ownPoint?.only || document.warehouseId === ownPoint.warehouseId;
    const withSupplier = document.kind === "receipt" || document.kind === "supplier_return";
    const canSeeSuppliers = has(context, "suppliers.view");
    const [suppliers, state] = await Promise.all([
      withSupplier && draft ? supplierNames(context.companyId) : Promise.resolve([]),
      canSeeSuppliers && document.kind === "receipt" && document.status === "posted"
        ? receiptPaymentState(context.companyId, document.id, todayInAppZone())
        : Promise.resolve(null),
    ]);
    return {
      document,
      warehouses,
      canEdit: mine && draft && has(context, "stock.draft"),
      canPost: mine && draft && has(context, "stock.post"),
      canCancel: mine && document.status === "posted" && !fromSale(document.source) && has(context, "stock.cancel"),
      canSeeCost,
      currency: company.currency,
      ownPoint,
      suppliers,
      canSeeSuppliers,
      canPay: has(context, "suppliers.pay"),
      payment: state ? { unpaid: state.unpaid, amount: state.amount, dueOn: state.dueOn, overdue: state.overdue } : null,
    };
  });
}

export type NewDocumentInput = {
  kind: DocumentKind;
  warehouseId?: string | null;
  toWarehouseId?: string | null;
  /** Count: fill the lines with what the point has (all, or one category with subcategories). */
  countScope?: { mode: "all" | "category" | "empty"; categoryId?: string | null } | null;
};

/** A new draft at the main point (or the given one); a count can start with the point's goods. */
export async function createStockDocument(input: NewDocumentInput): Promise<ActionResult<{ id: string }>> {
  return runAction("Stock document create error", async () => {
    const context = await requirePermission("stock.draft");
    if (!isDocumentKind(input?.kind)) throw new ActionError("Выберите вид документа.");
    const kind = input.kind;

    return withTransaction(async (client) => {
      const points = await listWarehouses(context.companyId, {}, client);
      if (points.length === 0) throw new ActionError("Сначала добавьте склад или магазин в «Склады и точки».");
      const main = points.find((point) => point.isMain) ?? points[0];
      const own = await ownPointOf(context, client);
      const from = input.warehouseId
        ? await requireActiveWarehouse(client, context.companyId, input.warehouseId)
        : (points.find((point) => point.id === own?.warehouseId) ?? main);
      requireOwnPoint(own, from.id);
      let to: Warehouse | null = null;
      if (kind === "transfer") {
        if (input.toWarehouseId) to = await requireActiveWarehouse(client, context.companyId, input.toWarehouseId, "Точка назначения");
        else to = points.find((point) => point.id !== from.id) ?? null;
        if (!to) throw new ActionError("Для перемещения нужны две точки. Добавьте ещё одну в «Склады и точки».");
        if (to.id === from.id) throw new ActionError("Откуда и куда — разные точки.");
      }

      const created = await client.query<{ id: string; number: number }>(
        `insert into stock_documents (company_id, kind, warehouse_id, to_warehouse_id, created_by, created_by_name, count_started_at, doc_date)
         values ($1, $2, $3, $4, $5, $6, case when $2 = 'count' then now() end, $7)
         returning id, number`,
        [context.companyId, kind, from.id, to?.id ?? null, context.userId, actorName(context), todayInAppZone()],
      );
      const doc = created.rows[0];

      let lines = 0;
      if (kind === "count" && input.countScope && input.countScope.mode !== "empty") {
        const categoryId =
          input.countScope.mode === "category" ? requireUuid(input.countScope.categoryId, "Категория не найдена.") : null;
        lines = await addCountLines(client, context.companyId, doc.id, from.id, categoryId);
      }

      await recordAudit(
        context,
        {
          action: "stock_document.create",
          entityType: "stock_document",
          entityId: doc.id,
          summary: `Создан черновик: ${DOCUMENT_KINDS[kind].label} ${documentNumber(kind, doc.number)} · ${from.name}${
            to ? ` → ${to.name}` : ""
          }${lines ? ` · строк: ${lines}` : ""}`,
          details: { kind, number: doc.number, warehouse: from.name, toWarehouse: to?.name ?? null },
        },
        client,
      );
      return { id: doc.id };
    });
  });
}

/** Count lines for what the point has: every variant with stock there (and of a category, if given). */
async function addCountLines(
  client: PoolClient,
  companyId: string,
  documentId: string,
  warehouseId: string,
  categoryId: string | null,
): Promise<number> {
  const params: unknown[] = [companyId, documentId, warehouseId];
  let categoryFilter = "";
  if (categoryId) {
    params.push(categoryId);
    categoryFilter = "and p.category_id in (select catalog_category_subtree($1, array[$4::uuid]))";
  }
  const result = await client.query(
    `insert into stock_document_lines (company_id, document_id, variant_id, expected, quantity, sort_order)
     select $1, $2, b.variant_id, b.quantity, null,
            (select coalesce(max(sort_order), 0) from stock_document_lines where document_id = $2)
              + row_number() over (order by p.name, v.sort_order, v.sku)
     from stock_balances b
     join product_variants v on v.id = b.variant_id and v.company_id = b.company_id
     join products p on p.id = v.product_id and p.company_id = v.company_id
     where b.company_id = $1 and b.warehouse_id = $3 and b.quantity > 0 ${categoryFilter}
       and not exists (select 1 from stock_document_lines x where x.document_id = $2 and x.variant_id = b.variant_id)`,
    params,
  );
  return result.rowCount ?? 0;
}

/** Adds the point's goods (all or one category) to a count draft. */
export async function addCountScope(
  id: string,
  scope: { categoryId?: string | null },
): Promise<ActionResult<{ added: number }>> {
  return runAction("Stock count scope error", async () => {
    const context = await requirePermission("stock.draft");
    const documentId = requireUuid(id, "Документ не найден.");
    return withTransaction(async (client) => {
      const doc = await client.query<{ kind: DocumentKind; status: DocumentStatus; warehouse_id: string }>(
        "select kind, status, warehouse_id from stock_documents where company_id = $1 and id = $2 for update",
        [context.companyId, documentId],
      );
      const row = doc.rows[0];
      if (!row) throw new ActionError("Документ не найден.", 404);
      if (row.status !== "draft") throw new ActionError("Документ уже проведён или отменён.");
      if (row.kind !== "count") throw new ActionError("Добавить товары точки можно только в инвентаризацию.");
      requireOwnPoint(await ownPointOf(context, client), row.warehouse_id);
      const categoryId = scope?.categoryId ? requireUuid(scope.categoryId, "Категория не найдена.") : null;
      return { added: await addCountLines(client, context.companyId, documentId, row.warehouse_id, categoryId) };
    });
  });
}

/** Saves a draft: header fields and all lines (they replace the old ones). */
export async function saveStockDocument(id: string, input: StockDocumentInput): Promise<ActionResult<{ lines: number }>> {
  return runAction("Stock document save error", async () => {
    const context = await requirePermission("stock.draft");
    const documentId = requireUuid(id, "Документ не найден.");
    return withTransaction(async (client) => saveDraft(client, context, documentId, input));
  });
}

async function saveDraft(client: PoolClient, context: CompanyContext, documentId: string, input: StockDocumentInput) {
  const current = await client.query<{ kind: DocumentKind; status: DocumentStatus; warehouse_id: string }>(
    "select kind, status, warehouse_id from stock_documents where company_id = $1 and id = $2 for update",
    [context.companyId, documentId],
  );
  const doc = current.rows[0];
  if (!doc) throw new ActionError("Документ не найден.", 404);
  if (doc.status !== "draft") throw new ActionError("Документ уже проведён или отменён — его нельзя менять.");
  const kind = doc.kind;
  const own = await ownPointOf(context, client);
  requireOwnPoint(own, doc.warehouse_id);

  const docDate = cleanDate(input?.docDate);
  const warehouse =
    input.warehouseId === doc.warehouse_id
      ? await getWarehouse(context.companyId, doc.warehouse_id, client)
      : await requireActiveWarehouse(client, context.companyId, input.warehouseId);
  if (!warehouse) throw new ActionError("Точка не найдена.", 404);
  requireOwnPoint(own, warehouse.id);
  let toWarehouseId: string | null = null;
  if (kind === "transfer") {
    const to = await requireActiveWarehouse(client, context.companyId, input.toWarehouseId, "Точка назначения");
    if (to.id === warehouse.id) throw new ActionError("Откуда и куда — разные точки.");
    toWarehouseId = to.id;
  }
  const supplier = kind === "receipt" || kind === "supplier_return" ? cleanText(input.supplier, "Поставщик", 200) : null;
  const supplierDoc = kind === "receipt" ? cleanText(input.supplierDoc, "Накладная", 100) : null;
  const reason =
    kind === "writeoff" || kind === "customer_return" || kind === "supplier_return"
      ? cleanText(input.reason, kind === "writeoff" ? "Причина" : "Основание", 200)
      : null;
  const comment = cleanText(input.comment, "Комментарий", 1000);

  if (!Array.isArray(input.lines)) throw new ActionError("Некорректные строки документа.");
  if (input.lines.length > MAX_LINES) throw new ActionError(`В одном документе — не больше ${MAX_LINES} строк.`);

  type CleanLine = { variantId: string; expected: number | null; quantity: number | null; defect: number; price: number | null };
  const lines: CleanLine[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of input.lines.entries()) {
    const row = `Строка ${index + 1}`;
    const variantId = requireUuid(raw?.variantId, `${row}: товар не найден.`);
    if (seen.has(variantId)) throw new ActionError(`${row}: этот товар уже есть в документе выше.`);
    seen.add(variantId);

    const blank = (value: unknown) => value === null || value === undefined || String(value).trim() === "";
    let quantity: number | null;
    if (kind === "count" && blank(raw.quantity)) quantity = null;
    else {
      quantity = parseQuantity(raw.quantity ?? 0);
      if (quantity === null) throw new ActionError(`${row}: количество — число 0 или больше, до 3 знаков после запятой.`);
    }
    let expected: number | null = null;
    if (kind === "receipt" && !blank(raw.expected)) {
      expected = parseQuantity(raw.expected);
      if (expected === null) throw new ActionError(`${row}: «По накладной» — число 0 или больше.`);
    }
    let defect = 0;
    if (kind === "receipt" && !blank(raw.defect)) {
      const parsed = parseQuantity(raw.defect);
      if (parsed === null) throw new ActionError(`${row}: брак — число 0 или больше.`);
      if (parsed > (quantity ?? 0)) throw new ActionError(`${row}: брака не может быть больше, чем принято.`);
      defect = parsed;
    }
    let price: number | null = null;
    if (documentHasPrice(kind) && !blank(raw.price)) {
      price = parseMoney(raw.price);
      if (price === null) throw new ActionError(`${row}: цена — число 0 или больше, до 2 знаков после запятой.`);
    }
    lines.push({ variantId, expected, quantity, defect, price });
  }

  if (lines.length > 0) {
    const known = await client.query<{ id: string; service: string | null }>(
      `select v.id, case when p.kind = 'service' then p.name end as service
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and v.id = any($2::uuid[])`,
      [context.companyId, lines.map((line) => line.variantId)],
    );
    if ((known.rowCount ?? 0) !== lines.length) throw new ActionError("Часть товаров не найдена: обновите страницу.", 409);
    // The database refuses such a line too (stock_service_line); here the service is named.
    const services = known.rows.flatMap((row) => (row.service === null ? [] : [row.service]));
    if (services.length > 0) {
      throw new ActionError(
        `${namesList(services)} — ${services.length === 1 ? "услуга" : "услуги"}. У услуги нет остатка: её не приходуют и не списывают. Уберите ${
          services.length === 1 ? "эту строку" : "эти строки"
        } из документа.`,
      );
    }
  }

  // Without the cost right the prices are hidden on the screen: keep the ones already in the lines.
  if (documentHasPrice(kind) && !has(context, "stock.cost")) {
    const old = await client.query<{ variant_id: string; price: string | null }>(
      "select variant_id, price from stock_document_lines where document_id = $1 and company_id = $2",
      [documentId, context.companyId],
    );
    const prices = new Map(old.rows.map((row) => [row.variant_id, row.price === null ? null : Number(row.price)]));
    for (const line of lines) line.price = prices.get(line.variantId) ?? null;
  }

  // A count keeps the book quantity taken when a line was added; a new line or a new point takes it now.
  let bookQuantities = new Map<string, number | null>();
  if (kind === "count") {
    if (warehouse.id === doc.warehouse_id) {
      const old = await client.query<{ variant_id: string; expected: string | null }>(
        "select variant_id, expected from stock_document_lines where document_id = $1",
        [documentId],
      );
      bookQuantities = new Map(old.rows.map((row) => [row.variant_id, row.expected === null ? null : Number(row.expected)]));
    }
    const missing = lines.filter((line) => !bookQuantities.has(line.variantId)).map((line) => line.variantId);
    if (missing.length > 0) {
      const balances = await client.query<{ variant_id: string; quantity: string }>(
        "select variant_id, quantity from stock_balances where company_id = $1 and warehouse_id = $2 and variant_id = any($3::uuid[])",
        [context.companyId, warehouse.id, missing],
      );
      const found = new Map(balances.rows.map((row) => [row.variant_id, Number(row.quantity)]));
      for (const variantId of missing) bookQuantities.set(variantId, found.get(variantId) ?? 0);
    }
    for (const line of lines) line.expected = bookQuantities.get(line.variantId) ?? 0;
  }

  await client.query(
    `update stock_documents
     set doc_date = $3, warehouse_id = $4, to_warehouse_id = $5, supplier = $6, supplier_doc = $7, reason = $8, comment = $9,
         supplier_id = $10,
         count_started_at = case when kind = 'count' and warehouse_id <> $4 then now() else count_started_at end
     where company_id = $1 and id = $2`,
    [
      context.companyId,
      documentId,
      docDate,
      warehouse.id,
      toWarehouseId,
      supplier,
      supplierDoc,
      reason,
      comment,
      await findSupplierId(client, context.companyId, supplier),
    ],
  );
  await client.query("delete from stock_document_lines where document_id = $1 and company_id = $2", [
    documentId,
    context.companyId,
  ]);
  if (lines.length > 0) {
    await client.query(
      `insert into stock_document_lines (company_id, document_id, variant_id, expected, quantity, defect, price, sort_order)
       select $1, $2, l.variant_id, l.expected, l.quantity, l.defect, l.price, l.position
       from unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[])
            with ordinality as l(variant_id, expected, quantity, defect, price, position)`,
      [
        context.companyId,
        documentId,
        lines.map((line) => line.variantId),
        lines.map((line) => line.expected),
        lines.map((line) => line.quantity),
        lines.map((line) => line.defect),
        lines.map((line) => line.price),
      ],
    );
  }
  return { lines: lines.length };
}

// ---------------------------------------------------------------------------
// Posting, cancelling, deleting
// ---------------------------------------------------------------------------

type ProblemRow = { product_name: string; options: VariantOptions; need: string; have: string };

async function describeProblems(companyId: string, rows: ProblemRow[], client: PoolClient, verb: string) {
  const axes = await variantAxisOrder(companyId, client);
  const list = rows.slice(0, 3).map((row) => {
    const title = variantLabel(row.options ?? {}, axes);
    return `${row.product_name}${title ? ` · ${title}` : ""} — ${verb} ${formatQuantity(Number(row.need))}, на точке ${formatQuantity(Number(row.have))}`;
  });
  return `${list.join("; ")}${rows.length > 3 ? ` и ещё ${rows.length - 3}` : ""}`;
}

function auditLines(document: StockDocument) {
  return document.lines.slice(0, 100).map((line) => ({
    sku: line.sku,
    product: `${line.productName}${line.variantTitle ? ` · ${line.variantTitle}` : ""}`,
    quantity: line.quantity,
    ...(document.kind === "receipt" ? { expected: line.expected, defect: line.defect } : {}),
    ...(document.kind === "count" ? { book: line.expected } : {}),
    ...(line.price !== null ? { price: line.price } : {}),
  }));
}

export type PostOptions = {
  /** Count: lines nobody counted — leave the stock as it is, or count them as zero. */
  uncounted?: "keep" | "zero";
  /** Save these fields and lines first (the editor sends what is on the screen). */
  input?: StockDocumentInput | null;
};

export async function postStockDocument(id: string, options: PostOptions = {}): Promise<ActionResult<{ number: string }>> {
  return runAction("Stock document post error", async () => {
    const context = await requirePermission("stock.post");
    const documentId = requireUuid(id, "Документ не найден.");
    if (options.input && !has(context, "stock.draft")) {
      throw new ActionError("Недостаточно прав, чтобы менять документ. Проведите его без изменений.", 403);
    }
    return withTransaction(async (client) => {
      if (options.input) await saveDraft(client, context, documentId, options.input);
      const doc = await readDocument(context.companyId, documentId, { runner: client, lock: true, withCost: true });
      if (!doc) throw new ActionError("Документ не найден.", 404);
      if (doc.status !== "draft") throw new ActionError("Документ уже проведён или отменён.");
      requireOwnPoint(await ownPointOf(context, client), doc.warehouseId);
      const label = `${DOCUMENT_KINDS[doc.kind].label} ${documentNumber(doc.kind, doc.number)}`;
      const warehouse = await getWarehouse(context.companyId, doc.warehouseId, client);
      if (!warehouse) throw new ActionError("Точка не найдена.", 404);
      if (warehouse.archivedAt) throw new ActionError(`Точка «${warehouse.name}» в архиве. Выберите другую точку.`);
      const toWarehouse = doc.toWarehouseId ? await getWarehouse(context.companyId, doc.toWarehouseId, client) : null;
      if (toWarehouse?.archivedAt) throw new ActionError(`Точка «${toWarehouse.name}» в архиве. Выберите другую точку.`);
      if (doc.kind === "writeoff" && !doc.reason) throw new ActionError("Укажите причину списания.");

      if (doc.kind === "count") {
        const counted = doc.lines.filter((line) => line.quantity !== null).length;
        if (options.uncounted === "zero") {
          await client.query(
            "update stock_document_lines set quantity = 0 where document_id = $1 and company_id = $2 and quantity is null",
            [documentId, context.companyId],
          );
        } else if (counted === 0) {
          throw new ActionError("Ничего не посчитано: впишите факт хотя бы в одной строке.");
        }
      } else if (!doc.lines.some((line) => (line.quantity ?? 0) > 0)) {
        throw new ActionError("В документе нет ни одной строки с количеством.");
      }

      if (doc.kind === "writeoff" || doc.kind === "supplier_return" || doc.kind === "transfer") {
        const short = await client.query<ProblemRow>(
          `select p.name as product_name, v.options, l.quantity::text as need, coalesce(b.quantity, 0)::text as have
           from stock_document_lines l
           join product_variants v on v.id = l.variant_id and v.company_id = l.company_id
           join products p on p.id = v.product_id and p.company_id = v.company_id
           left join stock_balances b on b.warehouse_id = $3 and b.variant_id = l.variant_id
           where l.document_id = $1 and l.company_id = $2 and l.quantity > coalesce(b.quantity, 0)
           order by l.sort_order`,
          [documentId, context.companyId, doc.warehouseId],
        );
        if (short.rows.length > 0) {
          throw new ActionError(
            `Не хватает товара на «${warehouse.name}»: ${await describeProblems(context.companyId, short.rows, client, "нужно")}.`,
          );
        }
      }

      // A supplier named for the first time becomes a supplier card when the goods actually come.
      if ((doc.kind === "receipt" || doc.kind === "supplier_return") && doc.supplier && !doc.supplierId) {
        const supplier = await ensureSupplierByName(client, context, doc.supplier, `из документа ${label}`);
        await client.query("update stock_documents set supplier_id = $3 where company_id = $1 and id = $2", [
          context.companyId,
          documentId,
          supplier.id,
        ]);
      }

      await client.query("select stock_post_document($1, $2, $3, $4)", [
        context.companyId,
        documentId,
        context.userId,
        actorName(context),
      ]);

      const posted = await readDocument(context.companyId, documentId, { runner: client, withCost: true });
      const moved = await client.query<{ quantity: string | null; amount: string | null }>(
        `select sum(quantity) as quantity, sum(quantity * unit_cost) as amount
         from stock_movements where document_id = $1 and company_id = $2 and warehouse_id = $3 and not is_reversal`,
        [documentId, context.companyId, doc.warehouseId],
      );
      const net = Number(moved.rows[0]?.quantity ?? 0);
      const amount = moved.rows[0]?.amount === null ? null : Math.round(Number(moved.rows[0]?.amount ?? 0) * 100) / 100;
      const where = toWarehouse ? `${warehouse.name} → ${toWarehouse.name}` : warehouse.name;
      const change =
        doc.kind === "count" ? `${net > 0 ? "+" : ""}${formatQuantity(net)} шт` : `${formatQuantity(Math.abs(net))} шт`;
      await recordAudit(
        context,
        {
          action: "stock_document.post",
          entityType: "stock_document",
          entityId: documentId,
          summary: `Проведён документ ${label} · ${where} · ${change}`.slice(0, 500),
          details: {
            kind: doc.kind,
            number: doc.number,
            warehouse: warehouse.name,
            toWarehouse: toWarehouse?.name ?? null,
            supplier: doc.supplier,
            reason: doc.reason,
            quantity: net,
            amount,
            uncounted: doc.kind === "count" ? (options.uncounted ?? "keep") : undefined,
            lines: posted ? auditLines(posted) : [],
          },
        },
        client,
      );
      return { number: documentNumber(doc.kind, doc.number) };
    });
  });
}

/** Written by a till receipt or an online order: the order stays as it is, so the document stays too (migration 0021). */
function fromSale(source: string): boolean {
  return source === "pos" || source === "order";
}

const SALE_DOCUMENT_STAYS =
  "Документ создан продажей — его не отменить: заказ остаётся выданным и оплаченным. Товар возвращают возвратом в заказе или чеке, остаток поправляют инвентаризацией.";

export async function cancelStockDocument(id: string): Promise<ActionResult<null>> {
  return runAction("Stock document cancel error", async () => {
    const context = await requirePermission("stock.cancel");
    const documentId = requireUuid(id, "Документ не найден.");
    return withTransaction(async (client) => {
      const doc = await readDocument(context.companyId, documentId, { runner: client, lock: true });
      if (!doc) throw new ActionError("Документ не найден.", 404);
      if (doc.status !== "posted") throw new ActionError("Отменить можно только проведённый документ.");
      if (fromSale(doc.source)) throw new ActionError(SALE_DOCUMENT_STAYS);
      requireOwnPoint(await ownPointOf(context, client), doc.warehouseId);
      const label = `${DOCUMENT_KINDS[doc.kind].label} ${documentNumber(doc.kind, doc.number)}`;

      // Goods that came in must still be there to be taken back out.
      const short = await client.query<ProblemRow & { warehouse_name: string }>(
        `select p.name as product_name, v.options, m.net::text as need, coalesce(b.quantity, 0)::text as have, w.name as warehouse_name
         from (
           select warehouse_id, variant_id, sum(quantity) as net
           from stock_movements
           where document_id = $1 and company_id = $2 and not is_reversal
           group by warehouse_id, variant_id
         ) m
         join product_variants v on v.id = m.variant_id and v.company_id = $2
         join products p on p.id = v.product_id and p.company_id = $2
         join warehouses w on w.id = m.warehouse_id and w.company_id = $2
         left join stock_balances b on b.warehouse_id = m.warehouse_id and b.variant_id = m.variant_id
         where m.net > 0 and m.net > coalesce(b.quantity, 0)`,
        [documentId, context.companyId],
      );
      if (short.rows.length > 0) {
        throw new ActionError(
          `Нельзя отменить: часть товара уже продана или перемещена (${short.rows[0].warehouse_name}): ${await describeProblems(
            context.companyId,
            short.rows,
            client,
            "пришло",
          )}.`,
        );
      }

      await client.query("select stock_cancel_document($1, $2, $3, $4)", [
        context.companyId,
        documentId,
        context.userId,
        actorName(context),
      ]);
      await recordAudit(
        context,
        {
          action: "stock_document.cancel",
          entityType: "stock_document",
          entityId: documentId,
          summary: `Отменён документ ${label}: остатки возвращены как были до проведения`,
          details: { kind: doc.kind, number: doc.number, lines: auditLines(doc) },
        },
        client,
      );
      return null;
    });
  });
}

/** Deletes a draft (posted documents are only cancelled). */
export async function deleteStockDocument(id: string): Promise<ActionResult<null>> {
  return runAction("Stock document delete error", async () => {
    const context = await requirePermission("stock.draft");
    const documentId = requireUuid(id, "Документ не найден.");
    return withTransaction(async (client) => {
      const doc = await readDocument(context.companyId, documentId, { runner: client, lock: true });
      if (!doc) throw new ActionError("Документ не найден.", 404);
      if (doc.status !== "draft") {
        throw new ActionError(`Документ ${DOCUMENT_STATUS_LABELS[doc.status].toLowerCase()} — его можно только отменить.`);
      }
      requireOwnPoint(await ownPointOf(context, client), doc.warehouseId);
      await client.query("delete from stock_documents where company_id = $1 and id = $2", [context.companyId, documentId]);
      await recordAudit(
        context,
        {
          action: "stock_document.delete",
          entityType: "stock_document",
          entityId: documentId,
          summary: `Удалён черновик: ${DOCUMENT_KINDS[doc.kind].label} ${documentNumber(doc.kind, doc.number)} (строк: ${doc.lines.length})`,
          details: { kind: doc.kind, number: doc.number, lines: auditLines(doc) },
        },
        client,
      );
      return null;
    });
  });
}

// ---------------------------------------------------------------------------
// Printed forms: the count sheet and the receipt act for the supplier
// ---------------------------------------------------------------------------

export type DocumentPrintData = {
  document: StockDocument;
  companyName: string;
  warehouseName: string;
  /** Product id → its category: "Обувь / Кроссовки" and the place in the category tree (no category — last). */
  categories: Record<string, { path: string; order: number }>;
  canSeeCost: boolean;
  currency: string;
};

export async function loadDocumentPrint(id: string): Promise<ActionResult<DocumentPrintData>> {
  return runAction("Stock document print load error", async () => {
    const context = await requirePermission("stock.view");
    const documentId = requireUuid(id, "Документ не найден.");
    const canSeeCost = has(context, "stock.cost");
    const document = await readDocument(context.companyId, documentId, { withCost: canSeeCost });
    if (!document) throw new ActionError("Документ не найден.", 404);
    if (!seesDocument(await ownPointOf(context), document)) throw new ActionError("Документ другой точки.", 403);
    const productIds = [...new Set(document.lines.map((line) => line.productId))];
    const [company, point, categoryList, productRows] = await Promise.all([
      getCompany(context.companyId),
      getWarehouse(context.companyId, document.warehouseId),
      listCategories(context.companyId),
      getPool().query<{ id: string; category_id: string | null }>(
        "select id, category_id from products where company_id = $1 and id = any($2::uuid[])",
        [context.companyId, productIds],
      ),
    ]);
    const tree = new Map(flattenCategoryTree(categoryList).map((row, index) => [row.id, { path: row.path.join(" / "), order: index }]));
    const categories: DocumentPrintData["categories"] = {};
    for (const row of productRows.rows) {
      categories[row.id] = (row.category_id ? tree.get(row.category_id) : undefined) ?? { path: "", order: Number.MAX_SAFE_INTEGER };
    }
    return {
      document,
      companyName: company.name,
      warehouseName: point?.name ?? "—",
      categories,
      canSeeCost,
      currency: company.currency,
    };
  });
}

// ---------------------------------------------------------------------------
// Rows from a supplier's file: each SKU or barcode → the variant it names
// ---------------------------------------------------------------------------

export type StockCodeHit = StockVariantHit & { code: string; byBarcode: boolean };

/** Up to this many different codes in one request (a file of 2000 rows with SKU and barcode columns). */
const MAX_CODES = 5000;

export async function matchStockCodes(codes: string[], warehouseId: string): Promise<ActionResult<StockCodeHit[]>> {
  return runAction("Stock code match error", async () => {
    const context = await requirePermission("stock.draft");
    const point = requireUuid(warehouseId, "Точка не найдена.");
    if (!Array.isArray(codes)) throw new ActionError("Нет строк для поиска.");
    const list = [
      ...new Set(codes.filter((code): code is string => typeof code === "string").map((code) => code.trim()).filter((code) => code && code.length <= 100)),
    ];
    if (list.length === 0) return [];
    if (list.length > MAX_CODES) throw new ActionError(`Слишком много строк за раз: не больше ${MAX_CODES} артикулов и штрих-кодов.`);
    const canSeeCost = has(context, "stock.cost");
    const pool = getPool();
    const [rows, axes] = await Promise.all([
      pool.query<{
        code: string;
        id: string;
        product_id: string;
        product_name: string;
        options: VariantOptions;
        sku: string;
        barcode: string | null;
        on_hand: string | null;
        avg_cost: string | null;
        price: string;
        by_barcode: boolean;
      }>(
        // A barcode match wins over a SKU match when one code names two variants.
        // A service's code is not found: services are not lines of these documents.
        `select distinct on (c.code) c.code, v.id, v.product_id, p.name as product_name, v.options, v.sku, v.barcode,
                b.quantity as on_hand, b.avg_cost, coalesce(v.price, p.price) as price,
                coalesce(v.barcode = c.code, false) as by_barcode
         from unnest($2::text[]) as c(code)
         join product_variants v on v.company_id = $1 and (v.barcode = c.code or upper(v.sku) = upper(c.code))
         join products p on p.id = v.product_id and p.company_id = v.company_id and p.kind = 'goods'
         left join stock_balances b on b.company_id = v.company_id and b.warehouse_id = $3 and b.variant_id = v.id
         order by c.code, coalesce(v.barcode = c.code, false) desc, v.sort_order, v.sku`,
        [context.companyId, list, point],
      ),
      variantAxisOrder(context.companyId),
    ]);
    return rows.rows.map((row) => ({
      code: row.code,
      byBarcode: row.by_barcode,
      variantId: row.id,
      productId: row.product_id,
      productName: row.product_name,
      variantTitle: variantLabel(row.options ?? {}, axes),
      sku: row.sku,
      barcode: row.barcode,
      onHand: Number(row.on_hand ?? 0),
      avgCost: canSeeCost && row.avg_cost !== null ? Number(row.avg_cost) : null,
      price: Number(row.price),
    }));
  });
}

// ---------------------------------------------------------------------------
// Finding goods for lines: a scanned barcode, a SKU or words of the name
// ---------------------------------------------------------------------------

export async function findStockVariants(query: string, warehouseId: string): Promise<ActionResult<StockVariantHit[]>> {
  return runAction("Stock variant search error", async () => {
    const context = await requirePermission("stock.view");
    const text = typeof query === "string" ? query.trim().slice(0, 100) : "";
    if (!text) return [];
    const point = requireUuid(warehouseId, "Точка не найдена.");
    const canSeeCost = has(context, "stock.cost");
    const pool = getPool();

    // A scanner or an exact SKU: that one variant.
    const exact = await pool.query<{ id: string; service: string | null }>(
      `select v.id, case when p.kind = 'service' then p.name end as service
       from product_variants v
       join products p on p.id = v.product_id and p.company_id = v.company_id
       where v.company_id = $1 and (v.barcode = $2 or upper(v.sku) = upper($2))
       limit 5`,
      [context.companyId, text],
    );
    // Services have no stock and are not offered; a code that names only a service says why nothing came.
    let variantIds = exact.rows.filter((row) => row.service === null).map((row) => row.id);
    if (variantIds.length === 0 && exact.rows.length > 0) {
      throw new ActionError(`«${exact.rows[0].service}» — услуга. У услуги нет остатка: её не приходуют и не списывают.`);
    }
    if (variantIds.length === 0) {
      const found = await searchProductIds(context.companyId, { query: text, kind: "goods" }, { limit: 8, order: "name" });
      if (found.ids.length > 0) {
        const variants = await pool.query<{ id: string }>(
          `select v.id from product_variants v
           where v.company_id = $1 and v.product_id = any($2::uuid[])
           order by array_position($2::uuid[], v.product_id), v.sort_order, v.sku
           limit 40`,
          [context.companyId, found.ids],
        );
        variantIds = variants.rows.map((row) => row.id);
      }
    }
    if (variantIds.length === 0) return [];

    const [rows, axes] = await Promise.all([
      pool.query<{
        id: string;
        product_id: string;
        product_name: string;
        options: VariantOptions;
        sku: string;
        barcode: string | null;
        on_hand: string | null;
        avg_cost: string | null;
        price: string;
      }>(
        `select v.id, v.product_id, p.name as product_name, v.options, v.sku, v.barcode,
                b.quantity as on_hand, b.avg_cost, coalesce(v.price, p.price) as price
         from product_variants v
         join products p on p.id = v.product_id and p.company_id = v.company_id
         left join stock_balances b on b.warehouse_id = $3 and b.variant_id = v.id and b.company_id = v.company_id
         where v.company_id = $1 and v.id = any($2::uuid[])
         order by array_position($2::uuid[], v.id)`,
        [context.companyId, variantIds, point],
      ),
      variantAxisOrder(context.companyId),
    ]);
    return rows.rows.map((row) => ({
      variantId: row.id,
      productId: row.product_id,
      productName: row.product_name,
      variantTitle: variantLabel(row.options ?? {}, axes),
      sku: row.sku,
      barcode: row.barcode,
      onHand: Number(row.on_hand ?? 0),
      avgCost: canSeeCost && row.avg_cost !== null ? Number(row.avg_cost) : null,
      price: Number(row.price),
    }));
  });
}
