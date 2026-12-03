import { config } from "./config.js";

// The Telegram Bot API, only what the bot uses. A refusal to wait (429) or a network error is tried
// again a few times; the token never appears in logs.

export type InlineButton = { text: string; callback_data: string } | { text: string; url: string };

export type TgUser = { id: number; is_bot?: boolean; username?: string; first_name?: string };

export type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; width: number; height: number; file_size?: number }>;
  voice?: { file_id: string; duration: number; file_size?: number };
  audio?: { file_id: string; duration: number; file_size?: number };
  document?: { file_id: string; mime_type?: string; file_size?: number };
};

export type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };

export type TgUpdate = { update_id: number; message?: TgMessage; callback_query?: TgCallback };

export class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function tg<T>(method: string, body: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${config.apiBase}/bot${config.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        result?: T;
        description?: string;
        error_code?: number;
        parameters?: { retry_after?: number };
      } | null;
      if (payload?.ok) return payload.result as T;
      const code = payload?.error_code ?? response.status;
      if (code === 429 && attempt < 4) {
        await sleep(Math.min(payload?.parameters?.retry_after ?? 2, 30) * 1000);
        continue;
      }
      if (code >= 500 && attempt < 3) {
        await sleep(1000 * attempt);
        continue;
      }
      throw new TelegramApiError(`${method}: ${code} ${payload?.description ?? response.statusText}`.slice(0, 300), code);
    } catch (error) {
      if (error instanceof TelegramApiError) throw error;
      if (attempt >= 3) throw new TelegramApiError(`${method}: ${error instanceof Error ? error.message : String(error)}`, 0);
      await sleep(1000 * attempt);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A file the user sent (photo, voice), at most `maxBytes`. */
export async function downloadFile(fileId: string, maxBytes: number): Promise<Buffer> {
  const file = await tg<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId });
  if (!file.file_path) throw new TelegramApiError("getFile: no file_path", 0);
  if (file.file_size && file.file_size > maxBytes) throw new TelegramApiError("file is too big", 413);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${config.apiBase}/file/bot${config.token}/${file.file_path}`, { signal: controller.signal });
    if (!response.ok) throw new TelegramApiError(`file download: ${response.status}`, response.status);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new TelegramApiError("file is too big", 413);
    return buffer;
  } finally {
    clearTimeout(timer);
  }
}

const CAPTION_LIMIT = 1024;

/** One answer of the CRM: a photo with the text under it when it fits, else the text alone. */
export async function sendReply(chatId: number, reply: { text: string; buttons?: InlineButton[][]; photoUrl?: string | null }) {
  const markup = reply.buttons?.length ? { reply_markup: { inline_keyboard: reply.buttons } } : {};
  if (reply.photoUrl && reply.text.length <= CAPTION_LIMIT) {
    try {
      await tg("sendPhoto", { chat_id: chatId, photo: reply.photoUrl, caption: reply.text, parse_mode: "HTML", ...markup });
      return;
    } catch (error) {
      // Telegram could not fetch the picture: the text still goes.
      console.warn("telegram photo failed", { message: error instanceof Error ? error.message : String(error) });
    }
  }
  await tg("sendMessage", {
    chat_id: chatId,
    text: reply.text.slice(0, 4096),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...markup,
  });
}
