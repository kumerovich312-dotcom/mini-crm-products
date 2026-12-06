"use server";

import { randomUUID } from "node:crypto";

import { getPool } from "@/lib/db/pool";
import { normalizeSearchText, searchProductIds } from "@/modules/catalog/product-search";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission } from "@/server/context";
import type { ProductKind, ProductStatus } from "@/types/database";

// The shop's search synonyms (search_synonym_words, migration 0009): words of one group are
// searched as one in the dashboard, the public API and the staff bot.

export type SynonymGroup = {
  id: string;
  /** In the order they were typed. */
  words: string[];
};

export type SearchCheckResult = {
  total: number;
  partial: boolean;
  products: Array<{ id: string; name: string; sku: string; stock: number; status: ProductStatus; kind: ProductKind }>;
};

const MAX_GROUPS = 500;
const MAX_WORDS_IN_GROUP = 20;
const MAX_WORD_LENGTH = 60;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Найк, nike; найки" → ["найк", "nike", "найки"]. */
function parseWords(raw: unknown): string[] {
  const words = [
    ...new Set(
      String(raw ?? "")
        .split(/[,;\n]+/)
        .map(normalizeSearchText)
        .filter(Boolean),
    ),
  ];
  for (const word of words) {
    if (/[^\p{L}\p{N}]/u.test(word)) {
      throw new ActionError(`«${word}» — не одно слово. Синоним — одно слово без пробелов и знаков; слова разделяйте запятой.`);
    }
    if (word.length > MAX_WORD_LENGTH) {
      throw new ActionError(`Слово «${word.slice(0, 20)}…» длиннее ${MAX_WORD_LENGTH} знаков.`);
    }
  }
  if (words.length < 2) throw new ActionError("Нужно хотя бы два слова, например: найк, nike.");
  if (words.length > MAX_WORDS_IN_GROUP) throw new ActionError(`В группе может быть не больше ${MAX_WORDS_IN_GROUP} слов.`);
  return words;
}

function cleanGroupId(value: unknown) {
  const id = String(value ?? "").trim();
  if (!UUID_PATTERN.test(id)) throw new ActionError("Группа синонимов не найдена.", 404);
  return id;
}

/** All synonym groups of the company, oldest first. */
export async function loadSynonymGroups(): Promise<ActionResult<SynonymGroup[]>> {
  return runAction("Synonyms load error", async () => {
    const { companyId } = await requirePermission("catalog.structure");
    const result = await getPool().query<{ id: string; words: string[] }>(
      `select group_id as id, array_agg(word order by created_at, word) as words
       from search_synonym_words
       where company_id = $1
       group by group_id
       order by min(created_at), group_id`,
      [companyId],
    );
    return result.rows;
  });
}

/** Creates a group (without groupId) or replaces the words of one. */
export async function saveSynonymGroup(input: { groupId?: string | null; words: string }): Promise<ActionResult<SynonymGroup>> {
  return runAction("Synonyms save error", async () => {
    const context = await requirePermission("catalog.structure");
    const words = parseWords(input?.words);
    const groupId = input?.groupId ? cleanGroupId(input.groupId) : randomUUID();
    const isNew = !input?.groupId;

    return withTransaction(async (client) => {
      // One change of the company's synonyms at a time: the checks below stay true until commit.
      await client.query("select pg_advisory_xact_lock(hashtext('search_synonyms:' || $1::text))", [context.companyId]);

      const before = await client.query<{ word: string }>(
        "select word from search_synonym_words where company_id = $1 and group_id = $2 order by created_at, word",
        [context.companyId, groupId],
      );
      if (!isNew && before.rowCount === 0) throw new ActionError("Группа синонимов не найдена.", 404);
      if (isNew) {
        const count = await client.query<{ count: number }>(
          "select count(distinct group_id)::int as count from search_synonym_words where company_id = $1",
          [context.companyId],
        );
        if ((count.rows[0]?.count ?? 0) >= MAX_GROUPS) {
          throw new ActionError(`Групп синонимов может быть не больше ${MAX_GROUPS}.`);
        }
      }

      // A word belongs to one group: otherwise two groups would silently become one.
      const taken = await client.query<{ word: string; words: string[] }>(
        `select w.word, array(
           select o.word from search_synonym_words o
           where o.company_id = w.company_id and o.group_id = w.group_id
           order by o.created_at, o.word
         ) as words
         from search_synonym_words w
         where w.company_id = $1 and w.word = any($2::text[]) and w.group_id <> $3
         order by w.word
         limit 1`,
        [context.companyId, words, groupId],
      );
      if (taken.rows[0]) {
        throw new ActionError(
          `Слово «${taken.rows[0].word}» уже есть в группе «${taken.rows[0].words.join(", ")}». ` +
            "Добавьте новые слова в ту группу или уберите слово оттуда.",
        );
      }

      await client.query("delete from search_synonym_words where company_id = $1 and group_id = $2", [
        context.companyId,
        groupId,
      ]);
      // Microseconds apart, so that the words keep the order they were typed in.
      await client.query(
        `insert into search_synonym_words (company_id, group_id, word, created_at)
         select $1, $2, w.word, now() + (w.n * interval '1 microsecond')
         from unnest($3::text[]) with ordinality as w(word, n)`,
        [context.companyId, groupId, words],
      );

      const previous = before.rows.map((row) => row.word);
      await recordAudit(
        context,
        {
          action: isNew ? "synonyms.create" : "synonyms.update",
          entityType: "synonym_group",
          entityId: groupId,
          summary: `${isNew ? "Добавлены синонимы" : "Изменены синонимы"}: ${words.join(", ")}`,
          details: { changes: { words: { from: isNew ? null : previous.join(", "), to: words.join(", ") } } },
        },
        client,
      );
      return { id: groupId, words };
    });
  });
}

export async function deleteSynonymGroup(groupId: string): Promise<ActionResult<null>> {
  return runAction("Synonyms delete error", async () => {
    const context = await requirePermission("catalog.structure");
    const id = cleanGroupId(groupId);

    await withTransaction(async (client) => {
      const deleted = await client.query<{ word: string }>(
        "delete from search_synonym_words where company_id = $1 and group_id = $2 returning word, created_at",
        [context.companyId, id],
      );
      if (deleted.rowCount === 0) throw new ActionError("Группа синонимов не найдена.", 404);
      const words = deleted.rows.map((row) => row.word);
      await recordAudit(
        context,
        {
          action: "synonyms.delete",
          entityType: "synonym_group",
          entityId: id,
          summary: `Удалены синонимы: ${words.join(", ")}`,
          details: { changes: { words: { from: words.join(", "), to: null } } },
        },
        client,
      );
    });
    return null;
  });
}

/** What the search finds for this text, the way the products list and the bot would: for checking. */
export async function checkProductSearch(query: string): Promise<ActionResult<SearchCheckResult>> {
  return runAction("Search check error", async () => {
    const { companyId } = await requireCompany();
    const text = String(query ?? "").trim().slice(0, 200);
    if (!text) return { total: 0, partial: false, products: [] };

    const found = await searchProductIds(companyId, { query: text }, { limit: 10 });
    if (found.ids.length === 0) return { total: 0, partial: false, products: [] };
    const result = await getPool().query<SearchCheckResult["products"][number]>(
      "select id, name, sku, stock, status, kind from products where company_id = $1 and id = any($2::uuid[])",
      [companyId, found.ids],
    );
    const byId = new Map(result.rows.map((row) => [row.id, row]));
    return {
      total: found.total,
      partial: found.partial,
      products: found.ids.map((id) => byId.get(id)).filter((row): row is SearchCheckResult["products"][number] => Boolean(row)),
    };
  });
}
