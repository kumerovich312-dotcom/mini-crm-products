import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { AiRequestError, isAiConfigured, requestAiJson, transcribeAudio } from "@/lib/ai/openai";
import { getPool } from "@/lib/db/pool";
import { todayInAppZone } from "@/lib/dates";
import { logAppError } from "@/lib/errors";
import { resolveMediaPath } from "@/lib/media";
import { currencyLabel, formatAmount } from "@/lib/money";
import { appUrl, html, type InlineButton } from "@/lib/telegram";
import { queueProductTexts } from "@/modules/catalog/ai-bulk-job";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { addProductMedia, saveProduct } from "@/modules/catalog/product-form.actions";
import { searchProductIds } from "@/modules/catalog/product-search";
import { setProductPrice } from "@/modules/catalog/products.actions";
import { getCompany, listCategories } from "@/modules/catalog/queries";
import { variantLabel, variantOptionsKey } from "@/modules/catalog/variant-helpers";
import { orderNumberText } from "@/modules/orders/sql";
import { setOrderStatus } from "@/modules/orders/orders.actions";
import { variantAxisOrder } from "@/modules/stock/documents";
import { createStockDocument, postStockDocument, saveStockDocument } from "@/modules/stock/documents.actions";
import { loadProductStock } from "@/modules/stock/stock.actions";
import { documentNumber } from "@/modules/stock/types";
import { draftProblems, draftText, draftTotal, readProductDraft, type ProductDraft } from "@/modules/telegram/draft";
import { abilitiesOf, chatPerson, linkChat, type ChatPerson, type TelegramChat } from "@/modules/telegram/links";
import { lowLineText, lowStockLines } from "@/modules/telegram/notices";
import { actAs } from "@/server/acting";
import { withTransaction, type ActionResult } from "@/server/action";
import { has } from "@/server/permissions";
import type { ProductKind } from "@/types/database";

// The staff bot's requests (apps/telegram-bot → /api/internal/telegram). The bot only carries the
// conversation: every rule runs here, with the rights of the employee of the chat (server/acting.ts),
// through the same actions as the panel. A reply is ready-made text and buttons for the bot to send.

export type BotReply = { text: string; buttons?: InlineButton[][]; photoUrl?: string | null };

/** What the chat waits for next; the bot keeps it and sends it back with the next message. */
export type BotState = {
  await: "price" | "new" | "draft" | null;
  productId?: string;
  /** Photos of the new product, data URLs (JPEG), up to three. */
  photos?: string[];
  draft?: ProductDraft;
} | null;

export type BotRequest = {
  op: "start" | "text" | "voice" | "photo" | "callback";
  updateId: number;
  chat: TelegramChat;
  state?: BotState;
  /** /start <code> */
  code?: string | null;
  /** A message, or the caption of a photo. */
  text?: string | null;
  /** A voice message, base64 of OGG. */
  audio?: string | null;
  /** A photo, base64 of JPEG. */
  image?: string | null;
  /** The button pressed. */
  data?: string | null;
};

/** state undefined — the chat keeps what it waits for; null — nothing. */
export type BotResponse = { replies: BotReply[]; state?: BotState };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PHOTOS = 3;
const SEARCH_LIMIT = 8;
const CARD_VARIANTS = 12;

const say = (text: string, buttons?: InlineButton[][]): BotReply => ({ text, ...(buttons?.length ? { buttons } : {}) });
const reply = (text: string, buttons?: InlineButton[][], state?: BotState): BotResponse => ({ replies: [say(text, buttons)], state });
const may = (person: ChatPerson, ability: string) => abilitiesOf(person).some((item) => item.key === ability && item.on);

function urlButton(text: string, path: string): InlineButton[] {
  const url = appUrl(path);
  return url ? [{ text, url }] : [];
}

function failed<T>(result: ActionResult<T>): result is { ok: false; error: string } {
  return !result.ok;
}

/**
 * Runs a change once per Telegram update: Telegram sends an update again when the answer was late,
 * and the second time gets the first answer instead of a second product or posting.
 */
async function once(request: BotRequest, person: ChatPerson, op: string, body: () => Promise<BotResponse>): Promise<BotResponse> {
  const claimed = await getPool().query(
    `insert into telegram_requests (update_id, op, company_id, result) values ($1, $2, $3, '{"pending": true}')
     on conflict (update_id, op) do nothing`,
    [request.updateId, op, person.companyId],
  );
  if (!claimed.rowCount) {
    const done = await getPool().query<{ result: BotResponse & { pending?: boolean } }>(
      "select result from telegram_requests where update_id = $1 and op = $2 and company_id = $3",
      [request.updateId, op, person.companyId],
    );
    const result = done.rows[0]?.result;
    if (!result || result.pending) return { replies: [say("Уже делаю — секунду.")] };
    return result;
  }
  try {
    const result = await body();
    await getPool().query("update telegram_requests set result = $3 where update_id = $1 and op = $2", [
      request.updateId,
      op,
      JSON.stringify(result),
    ]);
    return result;
  } catch (error) {
    await getPool().query("delete from telegram_requests where update_id = $1 and op = $2", [request.updateId, op]);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

function menu(person: ChatPerson, greeting = true): BotResponse {
  const lines = [
    greeting ? `Здравствуйте, ${html(person.employeeName)}! Вы — ${html(person.roleLabel.toLowerCase())} · ${html(person.companyName)}.` : null,
    "🔎 <b>Найти товар</b> — напишите название или артикул, скажите голосом или пришлите фото штрих-кода.",
    may(person, "new_product") ? "➕ <b>Новый товар</b> — фото и голосом: что это, цена, закупка, варианты, сколько пришло." : null,
    "Остаток бот сам не меняет: приход — только приёмкой.",
  ].filter(Boolean);
  const buttons: InlineButton[] = [{ text: "🔎 Найти товар", callback_data: "m:search" }];
  if (may(person, "new_product")) buttons.push({ text: "➕ Новый товар", callback_data: "m:new" });
  const second: InlineButton[] = [{ text: "⚠️ Мало товара", callback_data: "low" }];
  return reply(lines.join("\n"), [buttons, second], null);
}

// ---------------------------------------------------------------------------
// Finding goods
// ---------------------------------------------------------------------------

async function unitOf(companyId: string) {
  return currencyLabel((await getCompany(companyId)).currency);
}

async function search(person: ChatPerson, query: string, prefix = ""): Promise<BotResponse> {
  const text = query.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!text) return reply("Напишите название, артикул или пришлите фото штрих-кода.");
  const found = await searchProductIds(person.companyId, { query: text }, { limit: SEARCH_LIMIT, inStockFirst: true });
  if (found.ids.length === 0) return reply(`${prefix}Ничего не нашёл по «${html(text)}». Попробуйте короче или по артикулу.`);
  if (found.ids.length === 1) {
    const card = await productCard(person, found.ids[0]);
    if (prefix) card.replies[0].text = `${prefix}${card.replies[0].text}`;
    return card;
  }
  const [rows, unit] = await Promise.all([
    getPool().query<{ id: string; name: string; price: number; stock: number; kind: ProductKind }>(
      "select id, name, price, stock, kind from products where company_id = $1 and id = any($2::uuid[])",
      [person.companyId, found.ids],
    ),
    unitOf(person.companyId),
  ]);
  const byId = new Map(rows.rows.map((row) => [row.id, row]));
  // A service has no stock: «услуга», not «нет».
  const stockNote = (row: { stock: number; kind: ProductKind }) => (row.kind === "service" ? " · услуга" : Number(row.stock) > 0 ? "" : " · нет");
  const buttons = found.ids
    .map((id) => byId.get(id))
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => [{ text: `${row.name.slice(0, 40)} · ${formatAmount(Number(row.price))}${stockNote(row)}`, callback_data: `p:${row.id}` }]);
  const more = found.total > found.ids.length ? ` Показываю первые ${found.ids.length} — уточните запрос.` : "";
  return reply(`${prefix}Нашёл ${found.total} по «${html(text)}» (цены в ${html(unit)}):${more}`, buttons);
}

function pointText(byWarehouse: Record<string, number>, points: Array<{ id: string; name: string }>) {
  const parts = points
    .filter((point) => (byWarehouse[point.id] ?? 0) > 0)
    .map((point) => `${html(point.name)} ${formatAmount(byWarehouse[point.id])}`);
  return parts.length > 0 ? parts.join(", ") : "нет";
}

async function productCard(person: ChatPerson, productId: string): Promise<BotResponse> {
  if (!UUID.test(productId)) return reply("Товар не найден.");
  const [found, stock, unit, categories, photo] = await Promise.all([
    getPool().query<{
      name: string;
      sku: string;
      price: number;
      category_id: string | null;
      status: string;
      ai_unchecked_at: string | null;
      kind: ProductKind;
      price_at_sale: boolean;
    }>(
      "select name, sku, price, category_id, status, ai_unchecked_at, kind, price_at_sale from products where company_id = $1 and id = $2",
      [person.companyId, productId],
    ),
    loadProductStock(productId),
    unitOf(person.companyId),
    listCategories(person.companyId),
    getPool().query<{ url: string | null }>(
      `select coalesce(processed_url, original_url) as url from product_media
       where company_id = $1 and product_id = $2 and media_type = 'photo' order by sort_order, created_at limit 1`,
      [person.companyId, productId],
    ),
  ]);
  const product = found.rows[0];
  if (!product) return reply("Товар не найден — возможно, его удалили.");
  if (failed(stock)) return reply(html(stock.error));
  const path = flattenCategoryTree(categories).find((row) => row.id === product.category_id)?.path.join(" › ");
  const data = stock.data;
  const isService = product.kind === "service";
  const variants = data.variants.filter((variant) => variant.isActive || variant.total > 0);
  const lines: Array<string | null> = [
    `<b>${html(product.name)}</b>`,
    `${html(product.sku)}${path ? ` · ${html(path)}` : ""}${product.status !== "active" ? " · не в продаже" : ""}`,
    `Цена ${formatAmount(Number(product.price))} ${html(unit)}${product.price_at_sale ? " · цену вводит кассир" : ""}${
      data.canSeeCost && data.avgCost !== null ? ` · закупка ${formatAmount(data.avgCost)}` : ""
    }`,
  ];
  if (isService) {
    // Nothing by point and nothing held: a service is not on the warehouse.
    lines.push("Услуга — остатка нет");
  } else if (variants.length === 1 && !variants[0].title) {
    lines.push(`Остаток: ${pointText(variants[0].byWarehouse, data.warehouses)}`);
  } else {
    for (const variant of variants.slice(0, CARD_VARIANTS)) {
      lines.push(`${html(variant.title || variant.sku)} — ${pointText(variant.byWarehouse, data.warehouses)}`);
    }
    if (variants.length > CARD_VARIANTS) lines.push(`…и ещё ${variants.length - CARD_VARIANTS} вариантов`);
  }
  const reserved = variants.filter((variant) => variant.reserved > 0);
  if (reserved.length > 0) {
    lines.push(`В резерве: ${reserved.map((variant) => `${html(variant.title || "товар")} — ${formatAmount(variant.reserved)} шт`).join(", ")}`);
  }
  if (product.ai_unchecked_at) lines.push("Описание от ИИ — ещё не проверено.");

  const first: InlineButton[] = [];
  if (has(person, "catalog.edit")) first.push({ text: "💰 Изменить цену", callback_data: `pr:${productId}` });
  // Services get no labels.
  if (!isService) first.push(...urlButton("🏷 Этикетка", `/print/labels?products=${productId}`));
  const buttons = [first, urlButton("🔗 Открыть в CRM", `/dashboard/products/${productId}/edit`)].filter((row) => row.length > 0);
  const photoUrl = photo.rows[0]?.url ? appUrl(photo.rows[0].url) : null;
  return {
    replies: [{ text: lines.filter(Boolean).join("\n"), ...(buttons.length ? { buttons } : {}), photoUrl: photoUrl?.startsWith("https://") ? photoUrl : null }],
    state: null,
  };
}

async function byBarcode(person: ChatPerson, image: string): Promise<BotResponse> {
  let code = "";
  try {
    const answer = await requestAiJson<{ barcode: string }>({
      system:
        "На фото — штрих-код товара или этикетка. Прочитай цифры штрих-кода (EAN-13, EAN-8, UPC, Code-128) — только цифры, без пробелов. Если штрих-кода нет или цифры не разобрать — пустая строка.",
      text: "Какие цифры у штрих-кода?",
      image,
      imageDetail: "high",
      schemaName: "barcode",
      schema: { type: "object", additionalProperties: false, required: ["barcode"], properties: { barcode: { type: "string" } } },
      timeoutMs: 45_000,
    });
    code = answer.barcode.replace(/\D/g, "").slice(0, 64);
  } catch (error) {
    if (!(error instanceof AiRequestError)) throw error;
    return reply(html(error.message));
  }
  const offer: InlineButton[][] = may(person, "new_product") ? [[{ text: "➕ Новый товар по этому фото", callback_data: "np" }]] : [];
  const keep: BotState = { await: null, photos: [image] };
  if (code.length < 6) return reply("Штрих-код на фото не нашёл. Если это новый товар — заведу его по фото.", offer, keep);
  const found = await getPool().query<{
    product_id: string;
    name: string;
    kind: ProductKind;
    options: Record<string, string>;
    byWarehouse: Record<string, number>;
  }>(
    `select v.product_id, p.name, p.kind, v.options,
            coalesce((select jsonb_object_agg(b.warehouse_id, b.quantity) from stock_balances b
                      where b.company_id = v.company_id and b.variant_id = v.id), '{}'::jsonb) as "byWarehouse"
     from product_variants v join products p on p.id = v.product_id and p.company_id = v.company_id
     where v.company_id = $1 and v.barcode = $2
     order by v.is_active desc
     limit 1`,
    [person.companyId, code],
  );
  const hit = found.rows[0];
  if (!hit) return reply(`Штрих-код ${code} — такого товара нет. Если он новый — заведу по фото.`, offer, keep);
  if (hit.kind === "service") {
    return reply(`Штрих-код ${code} → <b>${html(hit.name)}</b>. Услуга — остатка нет.`, [[{ text: "📦 Карточка", callback_data: `p:${hit.product_id}` }]], null);
  }
  const [points, axes] = await Promise.all([
    getPool().query<{ id: string; name: string }>(
      "select id, name from warehouses where company_id = $1 order by archived_at is not null, sort_order, name",
      [person.companyId],
    ),
    variantAxisOrder(person.companyId),
  ]);
  const stock = Object.fromEntries(Object.entries(hit.byWarehouse).map(([id, quantity]) => [id, Number(quantity)]));
  const options = variantLabel(hit.options ?? {}, axes);
  return reply(
    `Штрих-код ${code} → <b>${html(hit.name)}</b>${options ? `, ${html(options)}` : ""}. Остаток: ${pointText(stock, points.rows)}.`,
    [[{ text: "📦 Весь товар", callback_data: `p:${hit.product_id}` }]],
    null,
  );
}

async function lowList(person: ChatPerson): Promise<BotResponse> {
  if (!has(person, "stock.view")) return reply("Остатки вам не открыты.");
  const low = await lowStockLines(person.companyId, person.warehouseId, 40);
  if (low.total === 0) return reply("Сейчас ничего не заканчивается. 👍");
  const lines = [`⚠️ <b>Мало товара${person.warehouseId ? " на вашей точке" : ""}</b> — ${low.total}:`, ...low.lines.map(lowLineText)];
  if (low.total > low.lines.length) lines.push(`…и ещё ${low.total - low.lines.length} — полный список в CRM.`);
  return reply(lines.join("\n"), [urlButton("🔗 Открыть в CRM", "/dashboard/stock?stock=low")].filter((row) => row.length > 0));
}

// ---------------------------------------------------------------------------
// New product
// ---------------------------------------------------------------------------

const ASK_STORY = "Расскажите голосом или напишите: что это, цена, закупка, варианты (размер, цвет, объём) и сколько пришло.";

async function receiptPoint(person: ChatPerson): Promise<{ id: string; name: string } | null> {
  const result = await getPool().query<{ id: string; name: string }>(
    `select id, name from warehouses where company_id = $1 and archived_at is null
     order by id = $2 desc, is_main desc, sort_order, name limit 1`,
    [person.companyId, person.warehouseId],
  );
  return result.rows[0] ?? null;
}

function draftButtons(draft: ProductDraft): InlineButton[][] {
  const first: InlineButton[] = draftProblems(draft).length === 0 ? [{ text: "✅ Создать", callback_data: "d:ok" }] : [];
  first.push({ text: "✏️ Исправить", callback_data: "d:fix" });
  return [first, [{ text: "❌ Отмена", callback_data: "d:no" }]];
}

async function makeDraft(person: ChatPerson, state: BotState, said: string, heardPrefix = ""): Promise<BotResponse> {
  const photos = state?.photos ?? [];
  let draft: ProductDraft;
  try {
    draft = await readProductDraft(person, { said, photo: photos[0] ?? null, previous: state?.draft ?? null });
  } catch (error) {
    if (!(error instanceof AiRequestError)) throw error;
    return reply(html(error.message));
  }
  const [unit, point] = await Promise.all([unitOf(person.companyId), receiptPoint(person)]);
  return {
    replies: [say(`${heardPrefix}${draftText(draft, unit, has(person, "stock.draft") ? (point?.name ?? null) : null)}`, draftButtons(draft))],
    state: { await: "draft", photos, draft },
  };
}

function startNew(person: ChatPerson, photos: string[]): BotResponse {
  if (!may(person, "new_product")) return reply("Заводить товары вам не разрешено — это делает кладовщик или менеджер.", undefined, null);
  return reply(
    photos.length > 0 ? `Фото есть. ${ASK_STORY}` : `Пришлите фото товара и ${ASK_STORY.charAt(0).toLowerCase()}${ASK_STORY.slice(1)}`,
    [[{ text: "❌ Отмена", callback_data: "d:no" }]],
    { await: "new", photos },
  );
}

async function savePhoto(person: ChatPerson, productId: string, dataUrl: string, index: number) {
  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  const path = `${person.companyId}/${productId}/telegram-${Date.now()}-${index + 1}.jpg`;
  const target = resolveMediaPath(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, Buffer.from(base64, "base64"), { flag: "wx" });
  return addProductMedia({ productId, path, mediaType: "photo" });
}

async function createFromDraft(person: ChatPerson, state: BotState): Promise<BotResponse> {
  const draft = state?.draft;
  if (!draft) return reply("Черновика уже нет: начните заново — «➕ Новый товар».", undefined, null);
  const problems = draftProblems(draft);
  if (problems.length > 0) return reply(`Не хватает: ${problems.join(", ")}. Скажите или напишите — допишу.`);

  const saved = await saveProduct({
    name: draft.name,
    sku: "",
    categoryId: draft.categoryId!,
    price: draft.price!,
    stock: 0,
    status: "active",
    description: "",
    keywords: [],
    // The customers' bots see it after someone checks the card in the CRM.
    showInApi: false,
    showOnSite: false,
    customValues: {},
    variants:
      draft.axes.length > 0
        ? {
            axes: draft.axes.map((axis) => axis.fieldId),
            rows: draft.lines.map((line) => ({ options: line.options, sku: "", price: null, stock: 0, isActive: true })),
          }
        : null,
  });
  if (failed(saved)) return reply(`Товар не создан: ${html(saved.error)}`);
  const productId = saved.data.id;
  const notes: string[] = [];

  for (const [index, photo] of (state?.photos ?? []).slice(0, MAX_PHOTOS).entries()) {
    const added = await savePhoto(person, productId, photo, index).catch((error: unknown) => {
      logAppError("Telegram product photo error", error);
      return null;
    });
    if (!added || failed(added)) notes.push("Фото не сохранилось — добавьте его в CRM.");
  }

  const variants = await getPool().query<{ id: string; options: Record<string, string> }>(
    "select id, options from product_variants where company_id = $1 and product_id = $2 order by sort_order",
    [person.companyId, productId],
  );
  const total = draftTotal(draft);
  let receipt: { id: string; label: string; point: string } | null = null;
  if (total > 0 && has(person, "stock.draft")) {
    const point = await receiptPoint(person);
    const created = await createStockDocument({ kind: "receipt", warehouseId: point?.id ?? null });
    if (failed(created)) {
      notes.push(`Приёмку не создал: ${created.error}`);
    } else {
      const doc = await getPool().query<{ number: number; warehouse_id: string; name: string }>(
        `select d.number, d.warehouse_id, w.name from stock_documents d join warehouses w on w.id = d.warehouse_id and w.company_id = d.company_id
         where d.company_id = $1 and d.id = $2`,
        [person.companyId, created.data.id],
      );
      const byKey = new Map(variants.rows.map((row) => [variantOptionsKey(row.options ?? {}), row.id]));
      const lines =
        draft.axes.length > 0
          ? draft.lines
              .filter((line) => line.quantity > 0)
              .map((line) => ({ variantId: byKey.get(variantOptionsKey(line.options)) ?? "", quantity: line.quantity }))
          : [{ variantId: variants.rows[0]?.id ?? "", quantity: draft.quantity ?? 0 }];
      const filled = await saveStockDocument(created.data.id, {
        docDate: todayInAppZone(),
        warehouseId: doc.rows[0].warehouse_id,
        comment: "Из Telegram-бота: новый товар",
        lines: lines
          .filter((line) => line.variantId)
          .map((line) => ({ variantId: line.variantId, expected: line.quantity, quantity: line.quantity, price: draft.cost })),
      });
      if (failed(filled)) notes.push(`Приёмку ${documentNumber("receipt", doc.rows[0].number)} не заполнил: ${filled.error}`);
      receipt = { id: created.data.id, label: documentNumber("receipt", doc.rows[0].number), point: doc.rows[0].name };
    }
  }

  if (isAiConfigured() && has(person, "catalog.ai")) {
    await queueProductTexts(getPool(), { companyId: person.companyId, productId, actor: person.actor });
  }

  const count = variants.rows.length;
  const lines = [
    `Товар создан: <b>${html(saved.data.sku)}</b>${draft.axes.length > 0 ? `, ${count} ${count === 1 ? "вариант" : count < 5 ? "варианта" : "вариантов"}` : ""}.`,
    "Остаток бот сам не меняет.",
    receipt
      ? `Приёмка ${receipt.label} на «${html(receipt.point)}» — ${formatAmount(total)} шт${draft.cost !== null ? ` по ${formatAmount(draft.cost)}` : ""} — создана черновиком.`
      : total > 0
        ? "Приёмку сделает кладовщик."
        : null,
    "Для ботов клиентов товар скрыт, пока его не проверят в CRM.",
    ...notes.map((note) => `⚠️ ${html(note)}`),
  ].filter(Boolean);
  const buttons: InlineButton[][] = [];
  if (receipt && has(person, "stock.post")) buttons.push([{ text: "📦 Провести приёмку", callback_data: `rp:${receipt.id}` }]);
  const open = urlButton("🔗 Открыть в CRM", `/dashboard/products/${productId}/edit`);
  if (open.length) buttons.push(open);
  return reply(lines.join("\n"), buttons, null);
}

async function postReceipt(person: ChatPerson, documentId: string): Promise<BotResponse> {
  if (!UUID.test(documentId)) return reply("Документ не найден.");
  const before = await getPool().query<{ status: string; name: string; quantity: number | null }>(
    `select d.status, w.name, (select sum(quantity) from stock_document_lines l where l.company_id = d.company_id and l.document_id = d.id) as quantity
     from stock_documents d join warehouses w on w.id = d.warehouse_id and w.company_id = d.company_id
     where d.company_id = $1 and d.id = $2`,
    [person.companyId, documentId],
  );
  const doc = before.rows[0];
  if (!doc) return reply("Документ не найден — возможно, его удалили.");
  const posted = await postStockDocument(documentId);
  if (failed(posted)) return reply(`Не провёл: ${html(posted.error)}`);
  return reply(`Приёмка ${html(posted.data.number)} проведена: +${formatAmount(Number(doc.quantity ?? 0))} шт на «${html(doc.name)}».`, undefined, null);
}

async function confirmOrder(person: ChatPerson, orderId: string): Promise<BotResponse> {
  if (!UUID.test(orderId)) return reply("Заказ не найден.");
  if (!has(person, "orders.manage")) return reply("Подтверждать заказы вам не разрешено.");
  const found = await getPool().query<{ number: number; code: string | null; status: string }>(
    `select o.number, r.code, o.status from orders o left join pos_registers r on r.id = o.register_id and r.company_id = o.company_id
     where o.company_id = $1 and o.id = $2`,
    [person.companyId, orderId],
  );
  const order = found.rows[0];
  if (!order) return reply("Заказ не найден.");
  const number = orderNumberText(order.number, order.code);
  if (order.status !== "new") return reply(`Заказ № ${number} уже не новый — его взяли в работу.`);
  const result = await setOrderStatus(orderId, "confirmed");
  if (failed(result)) return reply(`Не подтвердил: ${html(result.error)}`);
  return reply(`✅ Заказ № ${number} подтверждён.`, [urlButton("🔗 Открыть", `/dashboard/orders/${orderId}`)].filter((row) => row.length > 0));
}

function askPrice(person: ChatPerson, productId: string): Promise<BotResponse> | BotResponse {
  if (!has(person, "catalog.edit")) return reply("Менять цены вам не разрешено.");
  if (!UUID.test(productId)) return reply("Товар не найден.");
  return getPool()
    .query<{ name: string; price: number }>("select name, price from products where company_id = $1 and id = $2", [person.companyId, productId])
    .then(async (found) => {
      const product = found.rows[0];
      if (!product) return reply("Товар не найден.");
      const unit = await unitOf(person.companyId);
      return reply(
        `Новая цена для «${html(product.name)}» (сейчас ${formatAmount(Number(product.price))} ${html(unit)})? Напишите число.`,
        [[{ text: "❌ Отмена", callback_data: "d:no" }]],
        { await: "price", productId },
      );
    });
}

async function changePrice(person: ChatPerson, productId: string, text: string): Promise<BotResponse> {
  const value = Number(text.replace(/\s+/g, "").replace(",", ".").replace(/(сом|с|₸|руб|р)\.?$/i, ""));
  if (!Number.isFinite(value) || value < 0) return reply("Нужно число, например 3900. Или «❌ Отмена».", [[{ text: "❌ Отмена", callback_data: "d:no" }]]);
  const result = await setProductPrice(productId, value);
  if (failed(result)) return reply(html(result.error), undefined, null);
  const unit = await unitOf(person.companyId);
  return reply(
    `💰 Цена «${html(result.data.name)}»: ${formatAmount(result.data.from)} → <b>${formatAmount(result.data.to)} ${html(unit)}</b>.`,
    [[{ text: "📦 Карточка товара", callback_data: `p:${productId}` }]],
    null,
  );
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

function dataUrl(base64: string | null | undefined) {
  if (!base64) return null;
  return base64.startsWith("data:") ? base64 : `data:image/jpeg;base64,${base64}`;
}

async function onCallback(request: BotRequest, person: ChatPerson): Promise<BotResponse> {
  const data = String(request.data ?? "");
  const state = request.state ?? null;
  const [key, value = ""] = data.split(":");
  switch (key) {
    case "m":
      if (value === "new") return startNew(person, []);
      return reply("Напишите название или артикул, скажите голосом или пришлите фото штрих-кода.", undefined, null);
    case "np":
      return startNew(person, state?.photos ?? []);
    case "p":
      return productCard(person, value);
    case "pr":
      return askPrice(person, value);
    case "low":
      return lowList(person);
    case "d":
      if (value === "no") return reply("Отменил.", undefined, null);
      if (value === "fix") {
        if (!state?.draft) return reply("Черновика уже нет: начните заново — «➕ Новый товар».", undefined, null);
        return reply("Что исправить? Скажите голосом или напишите, например: «цена 7000, пришло 4 штуки».", undefined, state);
      }
      if (value === "ok") return once(request, person, "create", () => createFromDraft(person, state));
      break;
    case "rp":
      return once(request, person, "post", () => postReceipt(person, value));
    case "oc":
      return once(request, person, "confirm", () => confirmOrder(person, value));
  }
  return reply("Эта кнопка устарела. Откройте меню — /start.");
}

async function onWords(request: BotRequest, person: ChatPerson, words: string, heard: string): Promise<BotResponse> {
  const state = request.state ?? null;
  const command = words.trim().toLowerCase();
  if (command === "/start" || command === "/menu" || command === "меню") return menu(person, command === "/start");
  if (command === "/cancel" || command === "отмена") return reply("Отменил.", undefined, null);
  if (command === "/new") return startNew(person, []);
  if (command === "/low") return lowList(person);
  if (state?.await === "price" && state.productId) {
    const productId = state.productId;
    return once(request, person, "price", () => changePrice(person, productId, words));
  }
  if (state?.await === "new" || state?.await === "draft") return makeDraft(person, state, words, heard);
  return search(person, words, heard);
}

async function handle(request: BotRequest, person: ChatPerson): Promise<BotResponse> {
  const state = request.state ?? null;
  switch (request.op) {
    case "start":
      return menu(person);
    case "callback":
      return onCallback(request, person);
    case "text":
      return onWords(request, person, String(request.text ?? "").slice(0, 2000), "");
    case "voice": {
      if (!request.audio) return reply("Голосовое не дошло — отправьте ещё раз.");
      let words: string;
      try {
        words = await transcribeAudio(Buffer.from(request.audio, "base64"));
      } catch (error) {
        if (!(error instanceof AiRequestError)) throw error;
        return reply(html(error.message));
      }
      if (!words) return reply("Не расслышал. Скажите ещё раз или напишите.");
      return onWords(request, person, words, `🎤 «${html(words.slice(0, 300))}»\n\n`);
    }
    case "photo": {
      const image = dataUrl(request.image);
      if (!image) return reply("Фото не дошло — отправьте ещё раз.");
      if (state?.await === "new" || state?.await === "draft") {
        const photos = [...(state.photos ?? []), image].slice(0, MAX_PHOTOS);
        const next: BotState = { ...state, photos };
        const caption = String(request.text ?? "").trim();
        if (caption) return makeDraft(person, next, caption);
        if (state.await === "draft") return reply(`Фото добавлено к черновику (${photos.length}).`, undefined, next);
        return reply(`Фото есть (${photos.length}). ${ASK_STORY}`, [[{ text: "❌ Отмена", callback_data: "d:no" }]], next);
      }
      if (!has(person, "stock.view")) return reply("Остатки вам не открыты.");
      return byBarcode(person, image);
    }
  }
  return reply("Не понял. Откройте меню — /start.");
}

/** One message or button of a staff chat. */
export async function handleBotRequest(request: BotRequest): Promise<BotResponse> {
  if (request.op === "start" && request.code) {
    const linked = await withTransaction((client) => linkChat(client, String(request.code).slice(0, 64), request.chat));
    if ("problem" in linked) return reply(html(linked.problem), undefined, null);
    const greeting = menu(linked);
    greeting.replies[0].text = `✅ Telegram подключён.\n${greeting.replies[0].text}`;
    return greeting;
  }
  const person = await chatPerson(request.chat.id);
  if ("problem" in person) {
    if (person.problem === "not_linked") {
      return reply(
        "Этот чат не подключён. Попросите руководителя открыть вашу карточку в CRM («Сотрудники») и нажать «Подключить Telegram», затем откройте ссылку на этом телефоне.",
        undefined,
        null,
      );
    }
    return reply(html(person.problem), undefined, null);
  }
  return actAs(person.actor, () => handle(request, person));
}
