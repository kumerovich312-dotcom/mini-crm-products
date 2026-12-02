import { getPool } from "@/lib/db/pool";
import { ActionError } from "@/server/context";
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

export async function listCustomFields(companyId: string): Promise<CustomField[]> {
  const result = await getPool().query<CustomField>(
    "select * from custom_fields where company_id = $1 order by sort_order asc, name asc",
    [companyId],
  );
  return result.rows;
}
