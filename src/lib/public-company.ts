import { getPool } from "@/lib/db/pool";

export async function getPublicCompanyId() {
  if (process.env.PUBLIC_COMPANY_ID) return process.env.PUBLIC_COMPANY_ID;
  const result = await getPool().query<{ id: string }>("select id from companies order by created_at asc limit 1");
  return result.rows[0]?.id ?? null;
}
