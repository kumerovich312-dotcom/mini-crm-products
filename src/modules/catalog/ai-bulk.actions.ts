"use server";

import { isAiConfigured } from "@/lib/ai/openai";
import { AI_TONES } from "@/modules/catalog/ai-description";
import {
  AI_BULK_PARTS,
  MAX_AI_BULK_PRODUCTS,
  type AiBulkOptions,
  type AiBulkPart,
  type AiRunView,
  type AiStartResult,
} from "@/modules/catalog/ai-bulk";
import { AI_DESCRIPTION_JOB, currentRunView, partsToWrite } from "@/modules/catalog/ai-bulk-job";
import type { BulkSelection } from "@/modules/catalog/bulk";
import { resolveSelection } from "@/modules/catalog/bulk-selection";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import { cancelJobGroup, enqueueJobs } from "@/server/jobs";
import { has } from "@/server/permissions";

// «Описания с ИИ» in the products list: start a run for the chosen products, follow it, stop it;
// «Проверено» on a product whose texts the AI wrote. The texts themselves are written by the job
// queue (ai-bulk-job.ts), one product after another.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXAMPLES = 3;
const RUNNING_ERROR = "Описания с ИИ уже пишутся для других товаров. Дождитесь конца или остановите их.";

function cleanOptions(raw: AiBulkOptions) {
  const parts = [...new Set(Array.isArray(raw?.parts) ? raw.parts : [])].filter((part): part is AiBulkPart =>
    AI_BULK_PARTS.some((item) => item.key === part),
  );
  if (parts.length === 0) throw new ActionError("Отметьте, что написать.");
  // Same order as on screen, whatever order the ticks came in.
  parts.sort((a, b) => AI_BULK_PARTS.findIndex((item) => item.key === a) - AI_BULK_PARTS.findIndex((item) => item.key === b));
  const tone = AI_TONES.find((item) => item.key === raw?.tone) ?? AI_TONES[0];
  return { parts, onlyEmpty: raw?.onlyEmpty !== false, tone };
}

function group(reason: string, names: string[]) {
  return names.length > 0 ? [{ reason, count: names.length, examples: names.slice(0, EXAMPLES) }] : [];
}

/** Queues the chosen products; those that have the texts already or give the AI nothing to go on are left out. */
export async function startAiDescriptions(selection: BulkSelection, rawOptions: AiBulkOptions): Promise<ActionResult<AiStartResult>> {
  return runAction("AI bulk start error", async () => {
    const context = await requirePermission("catalog.ai_bulk");
    if (!isAiConfigured()) throw new ActionError("ИИ не подключён: на сервере не задан ключ OpenAI (OPENAI_API_KEY).");
    const options = cleanOptions(rawOptions);

    return withTransaction(async (client) => {
      const ids = await resolveSelection(client, context.companyId, selection);
      if (ids.length > MAX_AI_BULK_PRODUCTS) {
        throw new ActionError(
          `За раз — не больше ${MAX_AI_BULK_PRODUCTS} товаров: ИИ пишет по одному, около 10 секунд на товар. ` +
            "Выберите часть списка.",
        );
      }
      // One run at a time: the lock waits for a start made at the same moment.
      await client.query("select pg_advisory_xact_lock(hashtext('ai_description_runs'), hashtext($1))", [context.companyId]);
      const running = await client.query("select 1 from ai_description_runs where company_id = $1 and status = 'running'", [
        context.companyId,
      ]);
      if (running.rowCount) throw new ActionError(RUNNING_ERROR, 409);

      const found = await client.query<{
        id: string;
        name: string;
        short_description: string | null;
        description: string | null;
        keywords: string[];
        has_facts: boolean;
      }>(
        `select p.id, p.name, p.short_description, p.description, p.keywords,
                exists (select 1 from product_media m
                        where m.company_id = $1 and m.product_id = p.id and m.media_type = 'photo')
                or exists (select 1 from product_custom_values cv
                           where cv.company_id = $1 and cv.product_id = p.id
                             and (coalesce(btrim(cv.value_text), '') <> '' or cv.value_number is not null
                                  or cv.value_boolean is not null or cv.value_date is not null))
                or exists (select 1 from product_variants v
                           where v.company_id = $1 and v.product_id = p.id and v.options <> '{}'::jsonb) as has_facts
         from products p
         where p.company_id = $1 and p.id = any($2::uuid[])`,
        [context.companyId, ids],
      );
      const byId = new Map(found.rows.map((row) => [row.id, row]));
      const queued: string[] = [];
      const haveTexts: string[] = [];
      const noFacts: string[] = [];
      for (const id of ids) {
        const product = byId.get(id);
        if (!product) continue;
        if (partsToWrite({ parts: options.parts, only_empty: options.onlyEmpty }, product).length === 0) haveTexts.push(product.name);
        else if (!product.has_facts) noFacts.push(product.name);
        else queued.push(product.id);
      }
      const skipped = [...group("описание уже есть", haveTexts), ...group("нет ни фото, ни характеристик", noFacts)];
      if (queued.length === 0) return { queued: 0, skipped };

      const run = await client.query<{ id: string }>(
        `insert into ai_description_runs (company_id, started_by, started_by_name, parts, only_empty, tone, total, skipped)
         values ($1, $2, $3, $4::text[], $5, $6, $7, $8)
         returning id`,
        [
          context.companyId,
          context.userId,
          (context.fullName?.trim() || context.login).slice(0, 200),
          options.parts,
          options.onlyEmpty,
          options.tone.key,
          queued.length,
          JSON.stringify(skipped),
        ],
      );
      const runId = run.rows[0].id;
      await enqueueJobs(
        { companyId: context.companyId, kind: AI_DESCRIPTION_JOB, groupId: runId, maxAttempts: 3, payloads: queued.map((productId) => ({ productId })) },
        client,
      );
      const partNames = options.parts.map((part) => AI_BULK_PARTS.find((item) => item.key === part)?.short ?? part);
      await recordAudit(
        context,
        {
          action: "ai_description_run.start",
          entityType: "ai_description_run",
          entityId: runId,
          summary:
            `Запущены описания с ИИ для ${queued.length} товаров: ${partNames.join(", ")}` +
            `${options.onlyEmpty ? ", только пустые поля" : ""}, тон «${options.tone.label}»`,
          details: { parts: options.parts, only_empty: options.onlyEmpty, tone: options.tone.key, queued: queued.length, skipped },
        },
        client,
      );
      return { queued: queued.length, skipped };
    });
  });
}

/** The run to show over the list: the one going on, or the last one, finished within a day. */
export async function loadAiDescriptionRun(): Promise<ActionResult<AiRunView | null>> {
  return runAction("AI bulk status error", async () => {
    const context = await requireCompany();
    return currentRunView(context.companyId, has(context, "catalog.ai_bulk"));
  });
}

/** «Остановить»: the products not started are taken off the queue; the one being written is finished. */
export async function stopAiDescriptions(runId: string): Promise<ActionResult<AiRunView | null>> {
  return runAction("AI bulk stop error", async () => {
    const context = await requirePermission("catalog.ai_bulk");
    const id = String(runId ?? "");
    if (!UUID_PATTERN.test(id)) throw new ActionError("Запуск не найден. Обновите страницу.", 404);
    await withTransaction(async (client) => {
      const run = await client.query<{ status: string; total: number }>(
        "select status, total from ai_description_runs where company_id = $1 and id = $2 for update",
        [context.companyId, id],
      );
      if (!run.rows[0]) throw new ActionError("Запуск не найден. Обновите страницу.", 404);
      if (run.rows[0].status !== "running") return;
      const cancelled = await cancelJobGroup(client, context.companyId, id);
      await client.query(
        "update ai_description_runs set status = 'stopped', finished_at = now() where company_id = $1 and id = $2",
        [context.companyId, id],
      );
      await recordAudit(
        context,
        {
          action: "ai_description_run.stop",
          entityType: "ai_description_run",
          entityId: id,
          summary: `Остановлены описания с ИИ: не написано ${cancelled} из ${run.rows[0].total} товаров`,
          details: { cancelled, total: run.rows[0].total },
        },
        client,
      );
    });
    return currentRunView(context.companyId, true);
  });
}

/** «Проверено»: the seller has read the texts the AI wrote; the mark goes away. */
export async function markAiTextsChecked(productId: string): Promise<ActionResult<null>> {
  return runAction("AI texts checked error", async () => {
    const context = await requirePermission("catalog.edit");
    const id = String(productId ?? "");
    if (!UUID_PATTERN.test(id)) throw new ActionError("Товар не найден.", 404);
    await withTransaction(async (client) => {
      const product = await client.query<{ name: string; sku: string; ai_unchecked_at: string | null }>(
        "select name, sku, ai_unchecked_at from products where company_id = $1 and id = $2 for update",
        [context.companyId, id],
      );
      const row = product.rows[0];
      if (!row) throw new ActionError("Товар не найден.", 404);
      if (!row.ai_unchecked_at) return;
      await client.query("update products set ai_unchecked_at = null where company_id = $1 and id = $2", [context.companyId, id]);
      await recordAudit(
        context,
        {
          action: "product.update",
          entityType: "product",
          entityId: id,
          summary: `Тексты ИИ проверены: «${row.name}» (${row.sku})`,
          details: { changes: { ai_unchecked_at: { from: row.ai_unchecked_at, to: null } } },
        },
        client,
      );
    });
    return null;
  });
}
