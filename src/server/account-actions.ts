"use server";

import { getPool } from "@/lib/db/pool";
import { getSession } from "@/lib/auth/session";
import { runAction, type ActionResult } from "@/server/action";
import type { Role } from "@/server/context";
import type { Company } from "@/types/database";

export type CurrentAccount = {
  user: { id: string; email: string } | null;
  profile: { fullName: string | null; role: Role } | null;
  company: Company | null;
};

/** The signed-in user, their profile and company; all null when nobody is signed in. */
export async function getCurrentAccount(): Promise<ActionResult<CurrentAccount>> {
  return runAction("Current account error", async () => {
    const session = await getSession();
    if (!session) return { user: null, profile: null, company: null };

    let company: Company | null = null;
    if (session.companyId) {
      const result = await getPool().query<Company>("select * from companies where id = $1", [session.companyId]);
      company = result.rows[0] ?? null;
    }

    return {
      user: { id: session.userId, email: session.email },
      profile: session.companyId
        ? { fullName: session.fullName, role: (session.role as Role | null) ?? "member" }
        : null,
      company,
    };
  });
}
