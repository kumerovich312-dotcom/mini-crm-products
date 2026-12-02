import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { ActionError } from "@/server/context";
import type { LabelTemplate } from "@/modules/catalog/label-templates";
import type { Category, Company, CustomField } from "@/types/database";

// Shared reads used by several dashboard pages. Every function takes the
// companyId from requireCompany()/requireRole() and never from the client.

export async function getCompany(companyId: string): Promise<Company> {
  const result = await getPool().query<Company>("select * from companies where id = $1", [companyId]);
  const company = result.rows[0];
  if (!company) throw new ActionError("Компания текущего пользователя не найдена.", 404);
  return company;
}

export async function listCategories(companyId: string, options: { activeOnly?: boolean } = {}): Promise<Category[]> {
  const result = await getPool().query<Category>(
    `select * from categories
     where company_id = $1 ${options.activeOnly ? "and is_active" : ""}
     order by sort_order asc, name asc`,
    [companyId],
  );
  return result.rows;
}

/** custom_fields columns plus the categories each one applies to. */
export const CUSTOM_FIELD_COLUMNS = `f.*,
  array(select l.category_id::text from custom_field_categories l
        where l.custom_field_id = f.id order by l.created_at, l.category_id) as category_ids`;

export async function listCustomFields(companyId: string, db: Pool | PoolClient = getPool()): Promise<CustomField[]> {
  const result = await db.query<CustomField>(
    `select ${CUSTOM_FIELD_COLUMNS} from custom_fields f where f.company_id = $1 order by f.sort_order asc, f.name asc`,
    [companyId],
  );
  return result.rows;
}

/** Ids of the characteristics that apply to products of this category (catalog_category_field_ids). */
export async function categoryFieldIds(
  companyId: string,
  categoryId: string | null,
  db: Pool | PoolClient = getPool(),
): Promise<Set<string>> {
  const result = await db.query<{ id: string }>("select catalog_category_field_ids($1, $2) as id", [
    companyId,
    categoryId,
  ]);
  return new Set(result.rows.map((row) => row.id));
}

/** Columns of label_templates as LabelTemplate fields. */
export const LABEL_TEMPLATE_COLUMNS = `
  id, name, paper, width_mm as "widthMm", height_mm as "heightMm", padding_mm as "paddingMm", align,
  show_company as "showCompany", show_name as "showName", name_lines as "nameLines",
  show_variant as "showVariant", show_price as "showPrice", show_sku as "showSku",
  show_barcode as "showBarcode", show_barcode_digits as "showBarcodeDigits",
  font_pt as "fontPt", price_pt as "pricePt", barcode_height_mm as "barcodeHeightMm",
  is_default as "isDefault"`;

/** The company's label templates, the default one first. */
export async function listLabelTemplates(companyId: string): Promise<LabelTemplate[]> {
  const result = await getPool().query<LabelTemplate>(
    `select ${LABEL_TEMPLATE_COLUMNS} from label_templates
     where company_id = $1
     order by is_default desc, name asc`,
    [companyId],
  );
  return result.rows;
}
