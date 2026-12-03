import type { Pool, PoolClient } from "pg";

import { getPool } from "@/lib/db/pool";
import { isTelegramConfigured, sendTelegramMessage, TelegramError, type InlineButton } from "@/lib/telegram";
import { enqueueJob, PermanentJobError, type JobHandler } from "@/server/jobs";

// Messages to staff chats go through the job queue: Telegram may be down or ask to wait, and the
// change that caused the message (an order, a closed shift) must not wait for it.

export const TELEGRAM_SEND_JOB = "telegram.send";

type Runner = Pool | PoolClient;

export type TelegramMessage = {
  companyId: string;
  chatId: number;
  text: string;
  buttons?: InlineButton[][];
  /** The same message is queued once, e.g. "low_stock:2026-12-04:<link id>". */
  dedupeKey?: string;
};

/** Queues a message; call it in the transaction of the change it tells about. */
export function queueTelegram(message: TelegramMessage, runner: Runner = getPool()) {
  return enqueueJob(
    {
      companyId: message.companyId,
      kind: TELEGRAM_SEND_JOB,
      payload: { chatId: message.chatId, text: message.text.slice(0, 4000), buttons: message.buttons ?? [] },
      dedupeKey: message.dedupeKey,
      maxAttempts: 6,
    },
    runner,
  );
}

export const telegramSendJob: JobHandler = {
  lane: "messages",
  leaseSeconds: 60,
  async run(job) {
    if (!isTelegramConfigured()) throw new PermanentJobError("Telegram bot is not configured.");
    const chatId = Number(job.payload.chatId);
    const text = String(job.payload.text ?? "");
    const buttons = Array.isArray(job.payload.buttons) ? (job.payload.buttons as InlineButton[][]) : [];
    if (!Number.isSafeInteger(chatId) || !text) throw new PermanentJobError("Bad message payload.");
    try {
      const sent = await sendTelegramMessage(chatId, text, buttons);
      return { messageId: sent.message_id };
    } catch (error) {
      if (error instanceof TelegramError && error.permanent) throw new PermanentJobError(error.message);
      throw error;
    }
  },
};
