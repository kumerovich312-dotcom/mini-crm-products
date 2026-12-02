"use server";

import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { mediaPublicUrl } from "@/lib/media-client";
import {
  MAX_CATEGORY_DEPTH,
  SLUG_PATTERN,
  branchHeight,
  categoryDepth,
  categoryWithDescendants,
  flattenCategoryTree,
  categoryPathLabel,
  nextFreeCategoryCode,
  normalizeCategorySearchWords,
  slugify,
} from "@/modules/catalog/category-tree";
import { IMPORT_CATEGORY_PATHS_PER_REQUEST, normalizeHeader } from "@/modules/catalog/import-columns";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { diffFields, recordAudit } from "@/server/audit";
import { ActionError, requireCompany, requirePermission, type CompanyContext } from "@/server/context";
import { assertStoredImage } from "@/server/stored-image";
import type { Category } from "@/types/database";

export type CategoryItem = Category & { productsCount: number; imageUrl: string | null };

export type CategoryInput = {
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
  parentId: string | null;
  /** Empty: made from the name. */
  slug: string;
  description: string;
  imagePath: string | null;
  seoTitle: string;
  seoDescription: string;
  /** "Как ещё ищут". Left out: the words stay as they are. */
  searchWords?: string[];
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
// Same key as the tree trigger in migration 0004: one structure change per company at a time.
const TREE_LOCK = 7310002;

type TreeRow = Pick<Category, "id" | "parent_id" | "name" | "code" | "slug" | "sort_order" | "image_path">;

function optionalText(value: unknown, max: number, label: string) {
  const text = String(value ?? "").trim();
  if (text.length > max) throw new ActionError(`${label}: не длиннее ${max} символов.`);
  return text || null;
}

function cleanInput(input: CategoryInput) {
  const name = String(input.name ?? "").trim();
  const code = String(input.code ?? "").trim();
  const sortOrder = Number(input.sortOrder);
  if (!name) throw new ActionError("Название не должно быть пустым.");
  if (name.length > 120) throw new ActionError("Название: не длиннее 120 символов.");
  if (!/^\d{3}$/.test(code)) throw new ActionError("Код должен быть в формате 001, 002, 003.");
  if (!Number.isInteger(sortOrder)) throw new ActionError("Порядок должен быть целым числом.");

  const parentId = input.parentId ? String(input.parentId) : null;
  if (parentId && !UUID_PATTERN.test(parentId)) throw new ActionError("Родительская категория не найдена.", 404);

  const slug = String(input.slug ?? "").trim().toLowerCase() || null;
  if (slug && (slug.length > 100 || !SLUG_PATTERN.test(slug))) {
    throw new ActionError("Адрес страницы: латинские буквы, цифры и дефис, например zhenskaya-obuv.");
  }

  return {
    name,
    code,
    sortOrder,
    isActive: Boolean(input.isActive),
    parentId,
    slug,
    description: optionalText(input.description, 5000, "Описание"),
    imagePath: input.imagePath ? String(input.imagePath) : null,
    seoTitle: optionalText(input.seoTitle, 120, "SEO-заголовок"),
    seoDescription: optionalText(input.seoDescription, 300, "SEO-описание"),
    searchWords: input.searchWords === undefined ? null : cleanSearchWords(input.searchWords),
  };
}

function cleanSearchWords(raw: unknown): string[] {
  const { words, error } = normalizeCategorySearchWords(Array.isArray(raw) ? raw : []);
  if (error) throw new ActionError(error);
  return words;
}

type CleanInput = ReturnType<typeof cleanInput>;

async function lockTree(client: PoolClient, companyId: string): Promise<TreeRow[]> {
  await client.query("select pg_advisory_xact_lock($1, hashtext($2::text))", [TREE_LOCK, companyId]);
  const result = await client.query<TreeRow>(
    "select id, parent_id, name, code, slug, sort_order, image_path from categories where company_id = $1",
    [companyId],
  );
  return result.rows;
}

/**
 * Checks where the category goes and what it is called against the rest of the tree.
 * `id` is null for a new category. Returns the page address to save.
 */
function checkPlacement(tree: TreeRow[], id: string | null, value: CleanInput): string {
  if (value.parentId) {
    const parent = tree.find((category) => category.id === value.parentId);
    if (!parent) throw new ActionError("Родительская категория не найдена.", 404);
    if (id && categoryWithDescendants(tree, id).has(parent.id)) {
      throw new ActionError("Категорию нельзя вложить в неё саму или в её подкатегорию.");
    }
    const height = id ? branchHeight(tree, id) : 1;
    if (categoryDepth(tree, parent.id) + height > MAX_CATEGORY_DEPTH) {
      throw new ActionError(
        height > 1
          ? "Не больше трёх уровней: вместе с подкатегориями эта ветка сюда не поместится."
          : "Не больше трёх уровней категорий.",
      );
    }
  }

  const others = tree.filter((category) => category.id !== id);
  const sameCode = others.find((category) => category.code === value.code);
  if (sameCode) throw new ActionError(`Код ${value.code} уже у категории «${sameCode.name}».`);

  const sameName = others.find((category) => (category.parent_id ?? null) === value.parentId && category.name === value.name);
  if (sameName) {
    throw new ActionError(
      value.parentId ? "В этой категории уже есть подкатегория с таким названием." : "Категория с таким названием уже есть.",
    );
  }

  if (value.slug) {
    const taken = others.find((category) => category.slug === value.slug);
    if (taken) throw new ActionError(`Адрес страницы «${value.slug}» уже у категории «${taken.name}».`);
    return value.slug;
  }
  const base = slugify(value.name) || `category-${value.code}`;
  return others.some((category) => category.slug === base) ? `${base}-${value.code}` : base;
}

/** "Обувь › Женская" for a parent id, null for the top level. */
function parentLabel(tree: TreeRow[], parentId: string | null) {
  if (!parentId) return null;
  const parent = flattenCategoryTree(tree).find((row) => row.id === parentId);
  return parent ? categoryPathLabel(parent) : null;
}

function pathOf(tree: TreeRow[], parentId: string | null, name: string) {
  const parent = parentLabel(tree, parentId);
  return parent ? `${parent} › ${name}` : name;
}

/** Long texts and file paths go to the log as "изменено", not in full. */
function shortenChanges(changes: Record<string, unknown>) {
  for (const key of ["description", "seo_description", "image_path"]) {
    if (changes[key]) changes[key] = { changed: true };
  }
  return changes;
}

async function checkImage(companyId: string, imagePath: string | null, currentPath: string | null) {
  if (!imagePath || imagePath === currentPath) return imagePath;
  return assertStoredImage(companyId, imagePath, {
    folder: "categories",
    maxBytes: MAX_IMAGE_BYTES,
    label: "Картинка категории",
  });
}

export async function listCategoriesWithCounts(): Promise<
  ActionResult<{ companyId: string; categories: CategoryItem[] }>
> {
  return runAction("Categories list error", async () => {
    const { companyId } = await requireCompany();
    const result = await getPool().query<Category & { productsCount: number }>(
      `select c.*, count(p.id)::int as "productsCount"
       from categories c
       left join products p on p.category_id = c.id and p.company_id = c.company_id
       where c.company_id = $1
       group by c.id
       order by c.sort_order asc, c.name asc`,
      [companyId],
    );
    const categories = result.rows.map((row) => ({
      ...row,
      imageUrl: row.image_path ? mediaPublicUrl(row.image_path) : null,
    }));
    return { companyId, categories };
  });
}

/** Saves a new category: the tree is already locked and `tree` read under that lock. */
async function insertCategory(
  client: PoolClient,
  context: CompanyContext,
  tree: TreeRow[],
  value: CleanInput,
  imagePath: string | null,
): Promise<Category> {
  const slug = checkPlacement(tree, null, value);
  const result = await client.query<Category>(
    `insert into categories
       (company_id, parent_id, name, code, slug, sort_order, is_active,
        description, image_path, seo_title, seo_description, search_words)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, coalesce($12::text[], '{}'))
     returning *`,
    [
      context.companyId,
      value.parentId,
      value.name,
      value.code,
      slug,
      value.sortOrder,
      value.isActive,
      value.description,
      imagePath,
      value.seoTitle,
      value.seoDescription,
      value.searchWords,
    ],
  );
  const category = result.rows[0];
  await recordAudit(
    context,
    {
      action: "category.create",
      entityType: "category",
      entityId: category.id,
      summary: `Создана категория «${pathOf(tree, category.parent_id, category.name)}»`,
    },
    client,
  );
  return category;
}

export async function createCategory(input: CategoryInput): Promise<ActionResult<Category>> {
  return runAction("Category create error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    const imagePath = await checkImage(context.companyId, value.imagePath, null);
    return withTransaction(async (client) => {
      const tree = await lockTree(client, context.companyId);
      return insertCategory(client, context, tree, value, imagePath);
    });
  });
}

/**
 * A category made on the spot (products list, product card): only a name and a place.
 * The code, page address and position (last among its neighbours) are chosen here, under the tree lock.
 */
export async function createCategoryQuick(input: { name: string; parentId: string | null }): Promise<ActionResult<Category>> {
  return runAction("Category quick create error", async () => {
    const context = await requirePermission("catalog.structure");
    return withTransaction(async (client) => {
      const tree = await lockTree(client, context.companyId);
      const code = nextFreeCategoryCode(tree.map((category) => category.code));
      if (!code) throw new ActionError("Свободных кодов категорий не осталось (001–999).");
      const parentId = input?.parentId ? String(input.parentId) : null;
      const siblings = tree.filter((category) => (category.parent_id ?? null) === parentId);
      const value = cleanInput({
        name: String(input?.name ?? ""),
        code,
        sortOrder: Math.max(0, ...siblings.map((category) => category.sort_order)) + 1,
        isActive: true,
        parentId,
        slug: "",
        description: "",
        imagePath: null,
        seoTitle: "",
        seoDescription: "",
      });
      return insertCategory(client, context, tree, value, null);
    });
  });
}

/**
 * Categories of an import file by path ("Обувь / Женская / Кроссовки"): existing levels are found by
 * name whatever the case, missing ones are created (code, address and position chosen as in the quick
 * creation). Returns every category of the company afterwards.
 */
export async function createCategoriesFromPaths(
  paths: string[][],
): Promise<ActionResult<{ categories: Category[]; created: number }>> {
  return runAction("Import categories create error", async () => {
    const context = await requirePermission("catalog.structure");
    if (!Array.isArray(paths) || paths.length > IMPORT_CATEGORY_PATHS_PER_REQUEST) {
      throw new ActionError("Некорректный список категорий. Обновите страницу.");
    }
    const cleaned = paths.map((path) => {
      if (!Array.isArray(path) || path.length === 0) throw new ActionError("Некорректный список категорий. Обновите страницу.");
      const names = path.map((name) => String(name ?? "").replace(/\s+/g, " ").trim());
      if (names.some((name) => !name || name.length > 120)) {
        throw new ActionError("Название категории — от 1 до 120 символов.");
      }
      if (names.length > MAX_CATEGORY_DEPTH) throw new ActionError(`«${names.join(" / ")}»: не больше трёх уровней категорий.`);
      return names;
    });

    return withTransaction(async (client) => {
      const tree = await lockTree(client, context.companyId);
      let created = 0;
      for (const names of cleaned) {
        let parentId: string | null = null;
        for (const name of names) {
          const parent: string | null = parentId;
          const key = normalizeHeader(name);
          const found: TreeRow | undefined = tree.find(
            (category) => (category.parent_id ?? null) === parent && normalizeHeader(category.name) === key,
          );
          if (found) {
            parentId = found.id;
            continue;
          }
          const code = nextFreeCategoryCode(tree.map((category) => category.code));
          if (!code) throw new ActionError("Свободных кодов категорий не осталось (001–999).");
          const siblings = tree.filter((category) => (category.parent_id ?? null) === parent);
          const value = cleanInput({
            name,
            code,
            sortOrder: Math.max(0, ...siblings.map((category) => category.sort_order)) + 1,
            isActive: true,
            parentId: parent,
            slug: "",
            description: "",
            imagePath: null,
            seoTitle: "",
            seoDescription: "",
          });
          const category = await insertCategory(client, context, tree, value, null);
          tree.push(category);
          parentId = category.id;
          created += 1;
        }
      }
      const all = await client.query<Category>(
        "select * from categories where company_id = $1 order by sort_order asc, name asc",
        [context.companyId],
      );
      return { categories: all.rows, created };
    });
  });
}

export async function updateCategory(id: string, input: CategoryInput): Promise<ActionResult<Category>> {
  return runAction("Category update error", async () => {
    const context = await requirePermission("catalog.structure");
    const value = cleanInput(input);
    return withTransaction(async (client) => {
      const tree = await lockTree(client, context.companyId);
      const before = await client.query<Category>(
        "select * from categories where id = $1 and company_id = $2 for update",
        [id, context.companyId],
      );
      const old = before.rows[0];
      if (!old) throw new ActionError("Категория не найдена.", 404);
      const slug = checkPlacement(tree, id, value);
      const imagePath = await checkImage(context.companyId, value.imagePath, old.image_path);

      const result = await client.query<Category>(
        `update categories
         set parent_id = $3, name = $4, code = $5, slug = $6, sort_order = $7, is_active = $8,
             description = $9, image_path = $10, seo_title = $11, seo_description = $12,
             search_words = coalesce($13::text[], search_words)
         where id = $1 and company_id = $2
         returning *`,
        [
          id,
          context.companyId,
          value.parentId,
          value.name,
          value.code,
          slug,
          value.sortOrder,
          value.isActive,
          value.description,
          imagePath,
          value.seoTitle,
          value.seoDescription,
          value.searchWords,
        ],
      );
      const category = result.rows[0];
      const changes = shortenChanges(
        diffFields(
          {
            parent: parentLabel(tree, old.parent_id),
            name: old.name,
            code: old.code,
            slug: old.slug,
            sort_order: old.sort_order,
            is_active: old.is_active,
            description: old.description,
            image_path: old.image_path,
            seo_title: old.seo_title,
            seo_description: old.seo_description,
            search_words: old.search_words,
          },
          {
            parent: parentLabel(tree, category.parent_id),
            name: category.name,
            code: category.code,
            slug: category.slug,
            sort_order: category.sort_order,
            is_active: category.is_active,
            description: category.description,
            image_path: category.image_path,
            seo_title: category.seo_title,
            seo_description: category.seo_description,
            search_words: category.search_words,
          },
        ),
      );
      if (Object.keys(changes).length > 0) {
        await recordAudit(
          context,
          {
            action: "category.update",
            entityType: "category",
            entityId: category.id,
            summary: `Изменена категория «${pathOf(tree, category.parent_id, category.name)}»`,
            details: { changes },
          },
          client,
        );
      }
      return category;
    });
  });
}

/** "Как ещё ищут" of a category, from the products list. Products are found by the new words at once. */
export async function setCategorySearchWords(id: string, words: string[]): Promise<ActionResult<Category>> {
  return runAction("Category search words error", async () => {
    const context = await requirePermission("catalog.structure");
    const categoryId = String(id ?? "");
    if (!UUID_PATTERN.test(categoryId)) throw new ActionError("Категория не найдена.", 404);
    const next = cleanSearchWords(words);
    return withTransaction(async (client) => {
      const before = await client.query<Category>(
        "select * from categories where id = $1 and company_id = $2 for update",
        [categoryId, context.companyId],
      );
      const old = before.rows[0];
      if (!old) throw new ActionError("Категория не найдена.", 404);
      if (JSON.stringify(old.search_words) === JSON.stringify(next)) return old;
      const result = await client.query<Category>(
        "update categories set search_words = $3 where id = $1 and company_id = $2 returning *",
        [categoryId, context.companyId, next],
      );
      const tree = await client.query<TreeRow>(
        "select id, parent_id, name, code, slug, sort_order, image_path from categories where company_id = $1",
        [context.companyId],
      );
      await recordAudit(
        context,
        {
          action: "category.update",
          entityType: "category",
          entityId: categoryId,
          summary: `Изменено «Как ещё ищут» у категории «${pathOf(tree.rows, old.parent_id, old.name)}»`,
          details: { changes: { search_words: { from: old.search_words, to: next } } },
        },
        client,
      );
      return result.rows[0];
    });
  });
}

export async function setCategoryActive(id: string, isActive: boolean): Promise<ActionResult<null>> {
  return runAction("Category toggle error", async () => {
    const context = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const result = await client.query<{ name: string }>(
        "update categories set is_active = $3 where id = $1 and company_id = $2 returning name",
        [id, context.companyId, Boolean(isActive)],
      );
      if (result.rowCount !== 1) throw new ActionError("Категория не найдена.", 404);
      await recordAudit(
        context,
        {
          action: "category.update",
          entityType: "category",
          entityId: id,
          summary: `Категория «${result.rows[0].name}» ${isActive ? "включена" : "выключена"}`,
          details: { changes: { is_active: { from: !isActive, to: Boolean(isActive) } } },
        },
        client,
      );
    });
    return null;
  });
}

/**
 * Moves the category one place up or down among categories with the same parent.
 * Siblings are renumbered 1, 2, 3… on the way, so equal old numbers do not block the move.
 * Not logged: order only.
 */
export async function moveCategory(id: string, direction: "up" | "down"): Promise<ActionResult<null>> {
  return runAction("Category reorder error", async () => {
    const { companyId } = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const tree = await lockTree(client, companyId);
      const current = tree.find((category) => category.id === id);
      if (!current) throw new ActionError("Категория не найдена.", 404);

      const siblings = flattenCategoryTree(tree).filter((row) => (row.parent_id ?? null) === (current.parent_id ?? null));
      const index = siblings.findIndex((row) => row.id === id);
      const target = direction === "up" ? index - 1 : index + 1;
      if (target < 0 || target >= siblings.length) return;
      [siblings[index], siblings[target]] = [siblings[target], siblings[index]];

      for (const [position, sibling] of siblings.entries()) {
        if (sibling.sort_order === position + 1) continue;
        await client.query("update categories set sort_order = $3 where id = $1 and company_id = $2", [
          sibling.id,
          companyId,
          position + 1,
        ]);
      }
    });
    return null;
  });
}

export async function deleteCategory(id: string): Promise<ActionResult<null>> {
  return runAction("Category delete error", async () => {
    const context = await requirePermission("catalog.structure");
    await withTransaction(async (client) => {
      const tree = await lockTree(client, context.companyId);
      const category = tree.find((row) => row.id === id);
      if (!category) throw new ActionError("Категория не найдена.", 404);
      const children = tree.filter((row) => row.parent_id === id);
      if (children.length > 0) {
        throw new ActionError(
          `Сначала перенесите или удалите подкатегории: ${children.map((child) => `«${child.name}»`).join(", ")}.`,
        );
      }

      const products = await client.query<{ count: number }>(
        "select count(*)::int as count from products where company_id = $1 and category_id = $2",
        [context.companyId, id],
      );
      await client.query("delete from categories where id = $1 and company_id = $2", [id, context.companyId]);
      const left = products.rows[0].count;
      await recordAudit(
        context,
        {
          action: "category.delete",
          entityType: "category",
          entityId: id,
          summary:
            `Удалена категория «${pathOf(tree, category.parent_id, category.name)}»` +
            (left > 0 ? `, товаров без категории: ${left}` : ""),
        },
        client,
      );
    });
    return null;
  });
}
