"use server";

import { AiRequestError, isAiConfigured, requestAiJson } from "@/lib/ai/openai";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  AI_ASK_MARK,
  AI_DESCRIPTION_PARTS,
  AI_HINT_LIMIT,
  AI_MAX_KEYWORDS,
  AI_TONES,
  type AiDescriptionDraft,
  type AiDescriptionInput,
  type AiDescriptionPart,
} from "@/modules/catalog/ai-description";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { listCategories } from "@/modules/catalog/queries";
import { MAX_DESCRIPTION_LENGTH, MAX_SHORT_DESCRIPTION_LENGTH } from "@/modules/catalog/rich-text";
import { runAction, type ActionResult } from "@/server/action";
import { ActionError, requirePermission } from "@/server/context";

// "Написать с ИИ" in the product card: a draft of the card's texts. Nothing is written here — the
// seller checks the draft, inserts it into the card and saves the card as usual (with its audit).
// The request goes to OpenAI right away, not through the queue: the seller waits for the answer.

const AI_REQUESTS_PER_HOUR = 60;
const PHOTO_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_PHOTO_CHARS = 400_000;
const SEO_TITLE_LIMIT = 120;
const SEO_DESCRIPTION_LIMIT = 300;

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    short_description: { type: ["string", "null"] },
    description: { type: ["string", "null"] },
    keywords: { type: ["array", "null"], items: { type: "string" } },
    seo_title: { type: ["string", "null"] },
    seo_description: { type: ["string", "null"] },
    seen_on_photo: { type: "array", items: { type: "string" } },
  },
  required: ["short_description", "description", "keywords", "seo_title", "seo_description", "seen_on_photo"],
};

type Answer = {
  short_description: string | null;
  description: string | null;
  keywords: string[] | null;
  seo_title: string | null;
  seo_description: string | null;
  seen_on_photo: string[];
};

function clip(value: unknown, limit: number) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, limit);
}

/** Cuts at the last full sentence that fits, or at the limit. */
function fitText(value: string | null | undefined, limit: number) {
  const text = String(value ?? "").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > limit / 2 ? cut.slice(0, end + 1) : cut.trimEnd();
}

function cleanInput(raw: AiDescriptionInput) {
  const parts = [...new Set(Array.isArray(raw?.parts) ? raw.parts : [])].filter((part): part is AiDescriptionPart =>
    AI_DESCRIPTION_PARTS.some((item) => item.key === part),
  );
  if (parts.length === 0) throw new ActionError("Отметьте, что написать.");
  const name = clip(raw.name, 200);
  if (!name) throw new ActionError("Сначала впишите название товара: по нему ИИ поймёт, что это.");
  const hint = clip(raw.hint, AI_HINT_LIMIT + 1);
  if (hint.length > AI_HINT_LIMIT) throw new ActionError(`Подсказка для ИИ — не длиннее ${AI_HINT_LIMIT} символов.`);
  const photo = raw.photo ? String(raw.photo) : null;
  if (photo && (photo.length > MAX_PHOTO_CHARS || !PHOTO_PATTERN.test(photo))) {
    throw new ActionError("Не удалось передать фото. Попробуйте ещё раз.");
  }
  const characteristics = (Array.isArray(raw.characteristics) ? raw.characteristics : [])
    .slice(0, 50)
    .map((item) => ({ name: clip(item?.name, 80), value: clip(item?.value, 300) }))
    .filter((item) => item.name && item.value);
  return {
    parts,
    name,
    hint,
    photo,
    characteristics,
    categoryId: clip(raw.categoryId, 36),
    tone: AI_TONES.find((tone) => tone.key === raw.tone) ?? AI_TONES[0],
    price: clip(raw.price, 40),
    compareAtPrice: clip(raw.compareAtPrice, 40),
    currentShort: clip(raw.currentShort, 400),
    currentDescription: clip(raw.currentDescription, 4000),
    currentKeywords: (Array.isArray(raw.currentKeywords) ? raw.currentKeywords : []).slice(0, 50).map((word) => clip(word, 60)),
    previous: clip(raw.previous, 4000),
  };
}

type CleanInput = ReturnType<typeof cleanInput>;

function buildPrompt(input: CleanInput, categoryPath: string) {
  const wanted = new Set(input.parts);
  const facts = [
    `Название: ${input.name}`,
    `Категория: ${categoryPath || "не указана"}`,
    input.characteristics.length > 0
      ? `Характеристики:\n${input.characteristics.map((item) => `- ${item.name}: ${item.value}`).join("\n")}`
      : "Характеристики: не указаны",
    input.price ? `Цена: ${input.price}${input.compareAtPrice ? `, старая цена ${input.compareAtPrice}` : ""}` : "",
    input.currentShort ? `Сейчас краткое описание: ${input.currentShort}` : "",
    input.currentDescription ? `Сейчас полное описание:\n${input.currentDescription}` : "",
    input.currentKeywords.length > 0 ? `Ключевые слова уже есть: ${input.currentKeywords.join(", ")}` : "",
    input.hint ? `Продавец просит учесть: ${input.hint}` : "",
    input.photo ? "Фото товара — во вложении." : "Фото нет.",
  ].filter(Boolean);

  const tasks = [
    wanted.has("short")
      ? "short_description — 1–2 предложения до 250 символов: что это и чем хорош. Без цены и эмодзи."
      : "",
    wanted.has("description")
      ? "description — полное описание до 1500 символов в разметке: строки «## Заголовок», списки «- пункт», " +
        "**жирный** — для одного-двух важных слов. Разделы: «## О товаре» (2–3 предложения), «## Особенности» " +
        "(3–6 пунктов), «## Характеристики» (факты списком). Без цены, скидок, доставки и HTML."
      : "",
    wanted.has("keywords")
      ? `keywords — 5–${AI_MAX_KEYWORDS} слов и фраз в нижнем регистре, как покупатели ищут такой товар: синонимы, ` +
        "разговорные названия, назначение. Не повторяй те, что уже есть."
      : "",
    wanted.has("seo")
      ? "seo_title — до 70 символов: название и главное свойство. seo_description — до 160 символов для " +
        "поисковиков, можно с ценой."
      : "",
  ].filter(Boolean);

  return [
    "Напиши тексты карточки товара для небольшого магазина.",
    "",
    "Данные товара:",
    ...facts,
    "",
    "Что написать:",
    ...tasks.map((task) => `- ${task}`),
    "",
    "Правила:",
    `- Пиши по-русски. Тон: ${input.tone.prompt}.`,
    "- Не выдумывай факты: только данные выше, просьба продавца и то, что явно видно на фото.",
    `- Чего не знаешь, но покупателю важно (материал, состав, вес, размеры, страна) — в разделе «Характеристики» ` +
      `напиши строку с «${AI_ASK_MARK}», например «- Материал: ${AI_ASK_MARK}». Не больше трёх таких строк; ` +
      `в других частях «${AI_ASK_MARK}» не пиши.`,
    "- seen_on_photo — 2–5 коротких пунктов о том, что видно на фото и вошло в текст; без фото — пустой список.",
    "- Части, которые не просили, верни как null.",
    input.previous ? `- Это повторный запрос. Напиши заметно иначе, чем прошлый вариант:\n${input.previous}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function cleanKeywords(words: string[] | null, current: string[]) {
  const seen = new Set(current.map((word) => word.toLowerCase()));
  const result: string[] = [];
  for (const raw of words ?? []) {
    const word = String(raw ?? "")
      .replace(/["«»#]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!word || word.length > 60 || seen.has(word)) continue;
    seen.add(word);
    result.push(word);
    if (result.length >= AI_MAX_KEYWORDS) break;
  }
  return result;
}

/** A draft of the card's texts; the card shows it and inserts what the seller keeps. */
export async function writeProductDescription(raw: AiDescriptionInput): Promise<ActionResult<AiDescriptionDraft>> {
  return runAction("AI description error", async () => {
    const { companyId } = await requirePermission("catalog.ai");
    if (!isAiConfigured()) throw new ActionError("ИИ не подключён: на сервере не задан ключ OpenAI (OPENAI_API_KEY).");
    const input = cleanInput(raw);

    const limit = checkRateLimit({ key: `ai-description:${companyId}`, limit: AI_REQUESTS_PER_HOUR, windowMs: 3_600_000 });
    if (!limit.allowed) {
      throw new ActionError(`Слишком много запросов к ИИ за час. Попробуйте через ${Math.ceil(limit.retryAfterSec / 60)} мин.`);
    }

    const categories = input.categoryId ? await listCategories(companyId) : [];
    const categoryPath = flattenCategoryTree(categories).find((row) => row.id === input.categoryId)?.path.join(" › ") ?? "";

    let answer: Answer;
    try {
      answer = await requestAiJson<Answer>({
        system: "Ты пишешь тексты карточек товаров для интернет-магазина. Отвечай только JSON по заданной схеме.",
        text: buildPrompt(input, categoryPath),
        image: input.photo,
        schemaName: "product_texts",
        schema: ANSWER_SCHEMA,
      });
    } catch (error) {
      if (error instanceof AiRequestError) throw new ActionError(error.message);
      throw error;
    }

    const wanted = new Set(input.parts);
    const draft: AiDescriptionDraft = {
      shortDescription: wanted.has("short") ? fitText(answer.short_description, MAX_SHORT_DESCRIPTION_LENGTH) : null,
      description: wanted.has("description") ? clip(answer.description, MAX_DESCRIPTION_LENGTH) : null,
      keywords: wanted.has("keywords") ? cleanKeywords(answer.keywords, input.currentKeywords) : null,
      seoTitle: wanted.has("seo") ? fitText(answer.seo_title, SEO_TITLE_LIMIT) : null,
      seoDescription: wanted.has("seo") ? fitText(answer.seo_description, SEO_DESCRIPTION_LIMIT) : null,
      seenOnPhoto: input.photo
        ? (Array.isArray(answer.seen_on_photo) ? answer.seen_on_photo : [])
            .map((item) => clip(item, 60))
            .filter(Boolean)
            .slice(0, 5)
        : [],
    };
    const empty =
      (wanted.has("short") && !draft.shortDescription) ||
      (wanted.has("description") && !draft.description) ||
      (wanted.has("seo") && !draft.seoTitle && !draft.seoDescription);
    if (empty) throw new ActionError("ИИ вернул пустой текст. Попробуйте ещё раз.");
    return draft;
  });
}
