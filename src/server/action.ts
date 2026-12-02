import type { PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { logAppError } from "@/lib/errors";
import { ActionError } from "@/server/context";
import { databaseRuleMessage } from "@/server/db-rules";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

const PG_MESSAGES: Record<string, string> = {
  "23505": "Запись с такими данными уже существует.",
  "23503": "Связанная запись не найдена или ещё используется.",
  "23514": "Данные не прошли проверку.",
  "23502": "Не заполнено обязательное поле.",
  "22P02": "Некорректный формат данных.",
};

/**
 * Runs a server action body and turns failures into a message for the UI.
 * Only ActionError messages and known PostgreSQL constraint errors reach the client;
 * anything else is logged on the server and replaced with a generic message.
 */
export async function runAction<T>(label: string, body: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await body() };
  } catch (error) {
    if (error instanceof ActionError) return { ok: false, error: error.message };

    const ruleMessage = databaseRuleMessage(error);
    if (ruleMessage) return { ok: false, error: ruleMessage };

    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && PG_MESSAGES[code]) return { ok: false, error: PG_MESSAGES[code] };

    logAppError(label, error);
    return { ok: false, error: "Не удалось выполнить действие. Попробуйте ещё раз." };
  }
}

export async function withTransaction<T>(body: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await body(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
