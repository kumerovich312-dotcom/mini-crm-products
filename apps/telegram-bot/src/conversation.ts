import { askCrm, CrmUnavailable, type CrmRequest, type CrmState } from "./crm.js";
import { downloadFile, sendReply, tg, type TgMessage, type TgUpdate, type TgUser } from "./telegram.js";

// One chat at a time, in order: a voice message is answered before the button pressed after it.
// What a chat waits for (a price, the new product's draft) lives here in memory for half an hour;
// after a restart the employee just starts again.

const STATE_TTL_MS = 30 * 60_000;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_VOICE_BYTES = 6 * 1024 * 1024;
const MAX_VOICE_SECONDS = 180;
/** A photo side the AI reads well; bigger ones only cost more. */
const PHOTO_SIDE = 1280;

const states = new Map<number, { state: CrmState; at: number }>();
const queues = new Map<number, Promise<void>>();
const seen: number[] = [];
const seenSet = new Set<number>();

function stateOf(chatId: number): CrmState {
  const entry = states.get(chatId);
  if (!entry || Date.now() - entry.at > STATE_TTL_MS) {
    states.delete(chatId);
    return null;
  }
  return entry.state;
}

function keepState(chatId: number, state: CrmState | undefined) {
  if (state === undefined) {
    const entry = states.get(chatId);
    if (entry) entry.at = Date.now();
    return;
  }
  if (state === null) states.delete(chatId);
  else states.set(chatId, { state, at: Date.now() });
}

setInterval(() => {
  const now = Date.now();
  for (const [chatId, entry] of states) if (now - entry.at > STATE_TTL_MS) states.delete(chatId);
}, 60_000).unref();

/** Telegram may send an update twice (a webhook answered late). */
function firstTime(updateId: number) {
  if (seenSet.has(updateId)) return false;
  seenSet.add(updateId);
  seen.push(updateId);
  if (seen.length > 2000) seenSet.delete(seen.shift()!);
  return true;
}

const chatOf = (user: TgUser, chatId: number): CrmRequest["chat"] => ({
  id: chatId,
  userId: user.id,
  username: user.username ?? null,
  firstName: user.first_name ?? null,
});

function bestPhoto(message: TgMessage) {
  const sizes = [...(message.photo ?? [])].sort((a, b) => a.width * a.height - b.width * b.height);
  const fitting = sizes.filter((size) => Math.max(size.width, size.height) <= PHOTO_SIDE);
  return fitting.at(-1) ?? sizes[0];
}

async function say(chatId: number, text: string) {
  await sendReply(chatId, { text }).catch((error: unknown) => {
    console.error("telegram send failed", { message: error instanceof Error ? error.message : String(error) });
  });
}

/** Turns a message into a request to the CRM; null — answered here (not for the bot). */
async function messageRequest(update: TgUpdate, message: TgMessage): Promise<Omit<CrmRequest, "state"> | null> {
  const chatId = message.chat.id;
  if (message.chat.type !== "private" || !message.from || message.from.is_bot) return null;
  const base = { updateId: update.update_id, chat: chatOf(message.from, chatId) };

  if (message.text !== undefined) {
    const start = message.text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?/);
    if (start) return { ...base, op: "start", code: start[1] ?? null };
    return { ...base, op: "text", text: message.text.slice(0, 2000) };
  }
  const voice = message.voice ?? message.audio;
  if (voice) {
    if (voice.duration > MAX_VOICE_SECONDS) {
      await say(chatId, "Голосовое длиннее трёх минут — скажите короче.");
      return null;
    }
    void tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    const audio = await downloadFile(voice.file_id, MAX_VOICE_BYTES);
    return { ...base, op: "voice", audio: audio.toString("base64") };
  }
  if (message.photo?.length) {
    void tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
    const image = await downloadFile(bestPhoto(message).file_id, MAX_PHOTO_BYTES);
    return { ...base, op: "photo", image: image.toString("base64"), text: message.caption?.slice(0, 2000) ?? null };
  }
  if (message.document?.mime_type?.startsWith("image/")) {
    await say(chatId, "Пришлите фото как фото (не файлом) — так оно дойдёт быстрее.");
    return null;
  }
  await say(chatId, "Понимаю текст, голосовые и фото. Меню — /start.");
  return null;
}

async function processUpdate(update: TgUpdate) {
  let chatId: number;
  let request: Omit<CrmRequest, "state"> | null;
  if (update.callback_query) {
    const callback = update.callback_query;
    // Telegram waits for the answer to a button; the result comes as a message.
    void tg("answerCallbackQuery", { callback_query_id: callback.id }).catch(() => undefined);
    if (!callback.message || callback.message.chat.type !== "private") return;
    chatId = callback.message.chat.id;
    request = { op: "callback", updateId: update.update_id, chat: chatOf(callback.from, chatId), data: String(callback.data ?? "").slice(0, 64) };
  } else if (update.message) {
    chatId = update.message.chat.id;
    try {
      request = await messageRequest(update, update.message);
    } catch (error) {
      console.error("telegram file failed", { message: error instanceof Error ? error.message : String(error) });
      await say(chatId, "Не получилось скачать файл из Telegram. Отправьте ещё раз.");
      return;
    }
  } else {
    return;
  }
  if (!request) return;

  try {
    const response = await askCrm({ ...request, state: stateOf(chatId) });
    keepState(chatId, response.state);
    for (const reply of response.replies) await sendReply(chatId, reply);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(error instanceof CrmUnavailable ? "crm unavailable" : "telegram reply failed", { message });
    await say(chatId, error instanceof CrmUnavailable ? "CRM сейчас не отвечает. Попробуйте через минуту." : "Не получилось ответить. Попробуйте ещё раз.");
  }
}

/** Handles the update after the chat's earlier ones; never throws. */
export function handleUpdate(update: TgUpdate): Promise<void> {
  if (!Number.isSafeInteger(update?.update_id) || !firstTime(update.update_id)) return Promise.resolve();
  const chatId = update.callback_query?.message?.chat.id ?? update.message?.chat.id;
  if (chatId === undefined) return Promise.resolve();
  const previous = queues.get(chatId) ?? Promise.resolve();
  const next = previous
    .then(() => processUpdate(update))
    .catch((error: unknown) => {
      console.error("telegram update failed", { message: error instanceof Error ? error.message : String(error) });
    })
    .finally(() => {
      if (queues.get(chatId) === next) queues.delete(chatId);
    });
  queues.set(chatId, next);
  return next;
}
