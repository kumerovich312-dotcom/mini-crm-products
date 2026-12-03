"use server";

import { AiRequestError, isAiConfigured } from "@/lib/ai/openai";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  AI_DESCRIPTION_PARTS,
  AI_HINT_LIMIT,
  AI_TONES,
  type AiDescriptionDraft,
  type AiDescriptionInput,
  type AiDescriptionPart,
} from "@/modules/catalog/ai-description";
import { clip, writeProductTexts } from "@/modules/catalog/ai-texts";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { listCategories } from "@/modules/catalog/queries";
import { runAction, type ActionResult } from "@/server/action";
import { ActionError, requirePermission } from "@/server/context";

// "Написать с ИИ" in the product card: a draft of the card's texts. Nothing is written here — the
// seller checks the draft, inserts it into the card and saves the card as usual (with its audit).
// The request goes to OpenAI right away, not through the queue: the seller waits for the answer.

const AI_REQUESTS_PER_HOUR = 60;
const PHOTO_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_PHOTO_CHARS = 400_000;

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

    let draft: AiDescriptionDraft;
    try {
      draft = await writeProductTexts(input, categoryPath, "ask");
    } catch (error) {
      if (error instanceof AiRequestError) throw new ActionError(error.message);
      throw error;
    }

    const wanted = new Set(input.parts);
    const empty =
      (wanted.has("short") && !draft.shortDescription) ||
      (wanted.has("description") && !draft.description) ||
      (wanted.has("seo") && !draft.seoTitle && !draft.seoDescription);
    if (empty) throw new ActionError("ИИ вернул пустой текст. Попробуйте ещё раз.");
    return draft;
  });
}
