import type { Pool, PoolClient } from "pg";
import sharp from "sharp";

import { AiRequestError } from "@/lib/ai/openai";
import { getPool } from "@/lib/db/pool";
import { resolveMediaPath } from "@/lib/media";
import { AI_TONES, type AiTone } from "@/modules/catalog/ai-description";
import { AI_BULK_PARTS, type AiBulkPart, type AiRunStatus, type AiRunView } from "@/modules/catalog/ai-bulk";
import { writeProductTexts } from "@/modules/catalog/ai-texts";
import type { BulkResult } from "@/modules/catalog/bulk";
import { flattenCategoryTree } from "@/modules/catalog/category-tree";
import { listCategories } from "@/modules/catalog/queries";
import { withTransaction } from "@/server/action";
import { recordAudit, type AuditActor } from "@/server/audit";
import { cancelJobGroup, enqueueJob, PermanentJobError, type Job, type JobHandler } from "@/server/jobs";
import { isRole } from "@/server/permissions";

// «Описания с ИИ» in the queue: one job per product ("catalog.ai_description", group = the run; a product
// made in the staff Telegram bot gets a job of its own, without a run, see queueProductTexts()).
// The job asks the AI for the run's parts and saves them at once with the «ИИ · проверить» mark and
// a log row in the name of whoever started the run. What the AI does not know it leaves out.
// No "use server": the worker and ai-bulk.actions.ts call it.

type Runner = Pool | PoolClient;

export const AI_DESCRIPTION_JOB = "catalog.ai_description";

/** Keywords a product may have after the AI adds its own. */
const MAX_PRODUCT_KEYWORDS = 30;
const PHOTO_SIDE = 512;
const EXAMPLES = 3;

type RunRow = {
  id: string;
  company_id: string;
  started_by: string | null;
  started_by_name: string;
  parts: AiBulkPart[];
  only_empty: boolean;
  tone: AiTone;
  total: number;
  skipped: BulkResult["skipped"];
  status: AiRunStatus;
  stop_reason: string | null;
  created_at: string;
  finished_at: string | null;
};

type ProductTexts = {
  id: string;
  name: string;
  sku: string;
  category_id: string | null;
  short_description: string | null;
  description: string | null;
  keywords: string[];
};

const filled = (text: string | null) => Boolean(text?.trim());

/** The parts of the run this product still needs. */
export function partsToWrite(run: { parts: AiBulkPart[]; only_empty: boolean }, product: Omit<ProductTexts, "id" | "name" | "sku" | "category_id">) {
  if (!run.only_empty) return run.parts;
  return run.parts.filter((part) =>
    part === "short" ? !filled(product.short_description) : part === "description" ? !filled(product.description) : product.keywords.length === 0,
  );
}

/** What a job needs of its run; id null — a job of one product without a run. */
type JobRun = Pick<RunRow, "company_id" | "started_by" | "started_by_name" | "parts" | "only_empty" | "tone"> & { id: string | null };

async function loadRun(runner: Runner, companyId: string, runId: string, lock = false) {
  const result = await runner.query<RunRow>(
    `select id, company_id, started_by, started_by_name, parts, only_empty, tone, total, skipped, status, stop_reason,
            created_at, finished_at
     from ai_description_runs where company_id = $1 and id = $2${lock ? " for update" : ""}`,
    [companyId, runId],
  );
  return result.rows[0] ?? null;
}

/** The person who started the run, as the action log shows them. */
async function runActor(runner: Runner, run: JobRun): Promise<AuditActor | null> {
  if (!run.started_by) return null;
  const result = await runner.query<{ role: string; full_name: string | null; login: string }>(
    `select pr.role, pr.full_name, coalesce(u.email, u.phone, pr.email, '') as login
     from profiles pr join users u on u.id = pr.user_id
     where pr.company_id = $1 and pr.user_id = $2`,
    [run.company_id, run.started_by],
  );
  const row = result.rows[0];
  if (!row || !isRole(row.role)) return null;
  return { userId: run.started_by, companyId: run.company_id, role: row.role, fullName: row.full_name, login: row.login || run.started_by_name };
}

/** The main photo, small, for the AI to see what the product looks like; null without one. */
async function smallPhoto(url: string | null) {
  if (!url?.startsWith("/media/")) return null;
  try {
    const relative = url
      .slice("/media/".length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
    const buffer = await sharp(resolveMediaPath(relative))
      .rotate()
      .resize(PHOTO_SIDE, PHOTO_SIDE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82 })
      .toBuffer();
    return `data:image/jpeg;base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
}

function numberText(value: number) {
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
}

/** What the AI is told about the product: its characteristics and the sizes and colours of its variants. */
async function productFacts(companyId: string, product: ProductTexts) {
  const pool = getPool();
  const [values, axes, photo, categories] = await Promise.all([
    pool.query<{
      name: string;
      unit: string | null;
      value_text: string | null;
      value_number: number | null;
      value_boolean: boolean | null;
      value_date: string | null;
    }>(
      `select f.name, f.unit, cv.value_text, cv.value_number, cv.value_boolean, cv.value_date
       from product_custom_values cv
       join custom_fields f on f.id = cv.custom_field_id and f.company_id = cv.company_id
       where cv.company_id = $1 and cv.product_id = $2
         and cv.custom_field_id in (select catalog_category_field_ids($1, $3::uuid))
       order by f.sort_order, f.name`,
      [companyId, product.id, product.category_id],
    ),
    pool.query<{ name: string; values: string[] }>(
      `select f.name, array_agg(distinct o.value order by o.value) as values
       from product_variants v
       cross join lateral jsonb_each_text(v.options) as o(field_id, value)
       join custom_fields f on f.id = o.field_id::uuid and f.company_id = v.company_id
       where v.company_id = $1 and v.product_id = $2 and v.is_active
       group by f.id, f.name, f.sort_order
       order by f.sort_order, f.name`,
      [companyId, product.id],
    ),
    pool.query<{ url: string | null }>(
      `select coalesce(processed_url, original_url) as url
       from product_media
       where company_id = $1 and product_id = $2 and media_type = 'photo'
       order by sort_order, created_at
       limit 1`,
      [companyId, product.id],
    ),
    product.category_id ? listCategories(companyId) : Promise.resolve([]),
  ]);

  const characteristics: Array<{ name: string; value: string }> = [];
  for (const row of values.rows) {
    const value =
      row.value_text?.trim() ||
      (row.value_number !== null ? `${numberText(row.value_number)}${row.unit ? ` ${row.unit}` : ""}` : "") ||
      (row.value_boolean !== null ? (row.value_boolean ? "да" : "нет") : "") ||
      (row.value_date ?? "");
    if (value) characteristics.push({ name: row.name.slice(0, 80), value: value.slice(0, 300) });
  }
  for (const row of axes.rows) characteristics.push({ name: row.name.slice(0, 80), value: row.values.join(", ").slice(0, 300) });

  const categoryPath =
    flattenCategoryTree(categories)
      .find((row) => row.id === product.category_id)
      ?.path.join(" › ") ?? "";
  return { characteristics: characteristics.slice(0, 50), categoryPath, photo: await smallPhoto(photo.rows[0]?.url ?? null) };
}

/** Stops the run by itself, e.g. the OpenAI key does not work: the rest would fail the same way. */
async function stopRun(companyId: string, runId: string, reason: string) {
  await withTransaction(async (client) => {
    const run = await loadRun(client, companyId, runId, true);
    if (!run || run.status !== "running") return;
    await cancelJobGroup(client, companyId, runId);
    await client.query(
      `update ai_description_runs set status = 'stopped', stop_reason = $3, finished_at = now()
       where company_id = $1 and id = $2`,
      [companyId, runId, reason.slice(0, 300)],
    );
  });
}

/** The run is over when none of its products waits or is being written. */
async function finishRunIfDone(companyId: string, runId: string) {
  await getPool().query(
    `update ai_description_runs set status = 'finished', finished_at = now()
     where company_id = $1 and id = $2 and status = 'running'
       and not exists (select 1 from jobs where company_id = $1 and group_id = $2 and status in ('queued', 'running'))`,
    [companyId, runId],
  );
}

const skipped = (reason: string) => ({ outcome: "skipped", reason });

/** The run of the job, or what the job itself carries when it has none; null — the run was stopped. */
async function jobRun(job: Job): Promise<JobRun | null> {
  if (job.groupId) {
    const run = await loadRun(getPool(), job.companyId, job.groupId);
    return run && run.status === "running" ? run : null;
  }
  const payload = job.payload;
  const parts = (Array.isArray(payload.parts) ? payload.parts : []).filter((part): part is AiBulkPart =>
    AI_BULK_PARTS.some((item) => item.key === part),
  );
  return {
    id: null,
    company_id: job.companyId,
    started_by: typeof payload.startedBy === "string" ? payload.startedBy : null,
    started_by_name: String(payload.startedByName ?? ""),
    parts: parts.length > 0 ? parts : AI_BULK_PARTS.map((item) => item.key),
    only_empty: payload.onlyEmpty !== false,
    tone: AI_TONES.find((tone) => tone.key === payload.tone)?.key ?? AI_TONES[0].key,
  };
}

/** Texts for one new product, e.g. made in the staff Telegram bot: short, description, keywords, where empty. */
export async function queueProductTexts(runner: Runner, input: { companyId: string; productId: string; actor: AuditActor }) {
  return enqueueJob(
    {
      companyId: input.companyId,
      kind: AI_DESCRIPTION_JOB,
      payload: {
        productId: input.productId,
        startedBy: input.actor.userId,
        startedByName: input.actor.fullName?.trim() || input.actor.login,
        parts: AI_BULK_PARTS.map((item) => item.key),
        onlyEmpty: true,
        tone: AI_TONES[0].key,
      },
      dedupeKey: `product:${input.productId}`,
      maxAttempts: 3,
    },
    runner,
  );
}

async function runJob(job: Job) {
  const productId = String(job.payload.productId ?? "");
  const run = await jobRun(job);
  if (!run) return skipped("описания остановили");

  const found = await getPool().query<ProductTexts>(
    `select id, name, sku, category_id, short_description, description, keywords
     from products where company_id = $1 and id = $2`,
    [job.companyId, productId],
  );
  const product = found.rows[0];
  if (!product) return skipped("товар удалён");
  const parts = partsToWrite(run, product);
  if (parts.length === 0) return skipped("описание заполнили, пока ждали очереди");

  const facts = await productFacts(job.companyId, product);
  let draft;
  try {
    draft = await writeProductTexts(
      {
        parts,
        name: product.name,
        hint: "",
        photo: facts.photo,
        characteristics: facts.characteristics,
        tone: AI_TONES.find((tone) => tone.key === run.tone) ?? AI_TONES[0],
        price: "",
        compareAtPrice: "",
        currentShort: product.short_description?.trim().slice(0, 400) ?? "",
        currentDescription: product.description?.trim().slice(0, 4000) ?? "",
        currentKeywords: product.keywords.slice(0, 50),
        previous: "",
      },
      facts.categoryPath,
      "skip",
    );
  } catch (error) {
    if (error instanceof AiRequestError) {
      if (error.failure === "config") {
        if (run.id) await stopRun(job.companyId, run.id, error.message);
        throw new PermanentJobError(error.message);
      }
      if (error.failure === "content") throw new PermanentJobError(error.message);
    }
    throw error;
  }

  return withTransaction(async (client) => {
    const locked = await client.query<ProductTexts>(
      `select id, name, sku, category_id, short_description, description, keywords
       from products where company_id = $1 and id = $2 for update`,
      [job.companyId, productId],
    );
    const current = locked.rows[0];
    if (!current) return skipped("товар удалён");
    // Someone may have written a part while the AI was busy: theirs stays.
    const still = new Set(partsToWrite({ parts, only_empty: run.only_empty }, current));
    const short = still.has("short") && draft.shortDescription ? draft.shortDescription : null;
    const description = still.has("description") && draft.description ? draft.description : null;
    const newWords = still.has("keywords") ? (draft.keywords ?? []).filter((word) => !current.keywords.includes(word)) : [];
    const keywords = newWords.length > 0 ? [...current.keywords, ...newWords].slice(0, MAX_PRODUCT_KEYWORDS) : null;
    if (!short && !description && !keywords) {
      if (still.size === 0) return skipped("описание заполнили, пока ИИ писал");
      throw new PermanentJobError("ИИ вернул пустой текст.");
    }

    const actor = await runActor(client, run);
    if (!actor) {
      if (run.id) await stopRun(job.companyId, run.id, "Сотрудника, который запустил описания, больше нет в компании.");
      throw new PermanentJobError("Нет сотрудника, который запустил описания.");
    }

    await client.query(
      `update products
       set short_description = coalesce($3, short_description),
           description = coalesce($4, description),
           keywords = coalesce($5::text[], keywords),
           ai_unchecked_at = now(),
           updated_at = now()
       where company_id = $1 and id = $2`,
      [job.companyId, productId, short, description, keywords],
    );
    const written: AiBulkPart[] = [short ? "short" : null, description ? "description" : null, keywords ? "keywords" : null].filter(
      (part): part is AiBulkPart => part !== null,
    );
    const changes: Record<string, unknown> = {};
    if (short) changes.short_description = "изменено";
    if (description) changes.description = "изменено";
    if (keywords) changes.keywords = { from: current.keywords, to: keywords };
    const names = written.map((part) => AI_BULK_PARTS.find((item) => item.key === part)?.short ?? part);
    await recordAudit(
      actor,
      {
        action: "product.update",
        entityType: "product",
        entityId: productId,
        summary: `ИИ написал для товара «${current.name}» (${current.sku}): ${names.join(", ")} — нужно проверить`,
        details: run.id ? { changes, ai_run: run.id } : { changes },
      },
      client,
    );
    return { outcome: "written", parts: written };
  });
}

export const aiDescriptionJob: JobHandler = {
  lane: "ai",
  leaseSeconds: 300,
  run: runJob,
  retryDelay: (attempt) => 60 * attempt,
  settled: async (job) => {
    if (job.groupId) await finishRunIfDone(job.companyId, job.groupId);
  },
};

// ---------------------------------------------------------------------------
// The run as the products list shows it
// ---------------------------------------------------------------------------

/** The company's run to show: the one going on, or the last one, finished within a day. */
export async function currentRunView(companyId: string, canManage: boolean): Promise<AiRunView | null> {
  const pool = getPool();
  const latest = await pool.query<RunRow>(
    `select id, company_id, started_by, started_by_name, parts, only_empty, tone, total, skipped, status, stop_reason,
            created_at, finished_at
     from ai_description_runs
     where company_id = $1 and (status = 'running' or finished_at > now() - interval '1 day')
     order by (status = 'running') desc, created_at desc
     limit 1`,
    [companyId],
  );
  const run = latest.rows[0];
  if (!run) return null;

  const [counts, waiting, late] = await Promise.all([
    pool.query<{ done: number; written: number; failed: number; cancelled: number; elapsed: number | null }>(
      `select count(*) filter (where j.status in ('done', 'failed'))::int as done,
              count(*) filter (where j.status = 'done' and j.result ->> 'outcome' = 'written')::int as written,
              count(*) filter (where j.status = 'failed')::int as failed,
              count(*) filter (where j.status = 'cancelled')::int as cancelled,
              extract(epoch from now() - $3::timestamptz)::float8 as elapsed
       from jobs j
       where j.company_id = $1 and j.group_id = $2`,
      [companyId, run.id, run.created_at],
    ),
    pool.query<{ status: string; product_id: string }>(
      `select status, payload ->> 'productId' as product_id
       from jobs where company_id = $1 and group_id = $2 and status in ('queued', 'running')`,
      [companyId, run.id],
    ),
    pool.query<{ reason: string; count: number; examples: string[] }>(
      `select j.result ->> 'reason' as reason, count(*)::int as count,
              (array_agg(coalesce(p.name, '—') order by j.finished_at))[1:${EXAMPLES}] as examples
       from jobs j
       left join products p on p.company_id = j.company_id and p.id = (j.payload ->> 'productId')::uuid
       where j.company_id = $1 and j.group_id = $2 and j.status = 'done' and j.result ->> 'outcome' = 'skipped'
       group by 1`,
      [companyId, run.id],
    ),
  ]);
  const count = counts.rows[0];
  const remaining = waiting.rows.length;
  const secondsLeft =
    run.status === "running" && count.done > 0 && count.elapsed ? Math.round((count.elapsed / count.done) * remaining) : null;
  return {
    id: run.id,
    status: run.status,
    stopReason: run.stop_reason,
    parts: run.parts,
    onlyEmpty: run.only_empty,
    tone: run.tone,
    startedByName: run.started_by_name,
    createdAt: run.created_at,
    finishedAt: run.finished_at,
    total: run.total,
    done: count.done,
    written: count.written,
    failed: count.failed,
    cancelled: count.cancelled,
    skipped: [...(Array.isArray(run.skipped) ? run.skipped : []), ...late.rows.map((row) => ({ ...row, reason: row.reason || "пропущено" }))],
    queuedIds: waiting.rows.filter((row) => row.status === "queued").map((row) => row.product_id),
    writingIds: waiting.rows.filter((row) => row.status === "running").map((row) => row.product_id),
    secondsLeft,
    canManage,
  };
}
