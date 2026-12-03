import { logAppError } from "@/lib/errors";

// OpenAI for the panel (server only). Settings in .env.local:
//   OPENAI_API_KEY   — the key; without it the AI buttons are shown as not connected;
//   AI_ENABLED=false — turns AI off while keeping the key;
//   AI_TEXT_MODEL    — the model (as in the Telegram bot), default gpt-5-mini;
//   OPENAI_BASE_URL  — another OpenAI-compatible address (proxy), default https://api.openai.com/v1;
//   AI_TRANSCRIBE_MODEL — speech to text for voice messages of the staff bot, default gpt-4o-mini-transcribe.
// The key never leaves the server and is never logged.

const DEFAULT_MODEL = "gpt-5-mini";
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";

type AiConfig = { apiKey: string; model: string; baseUrl: string };

function aiConfig(): AiConfig | null {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || process.env.AI_ENABLED === "false") return null;
  return {
    apiKey,
    model: process.env.AI_TEXT_MODEL?.trim() || process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL,
    baseUrl: (process.env.OPENAI_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
  };
}

export function isAiConfigured() {
  return aiConfig() !== null;
}

/**
 * Why a request failed, for the queue: config — the key, the balance or the model (no product will
 * get through until someone fixes it); busy and unavailable — try again later; content — this text
 * could not be written (a refusal, an answer too long).
 */
export type AiFailure = "config" | "busy" | "unavailable" | "content";

/** A failure the user can act on; the message is shown as is. */
export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly failure: AiFailure = "content",
  ) {
    super(message);
    this.name = "AiRequestError";
  }
}

export type AiJsonRequest = {
  system: string;
  text: string;
  /** A small picture as a data URL (data:image/jpeg;base64,…). */
  image?: string | null;
  /** high: the picture is looked at closely, e.g. to read the digits of a barcode. Default low. */
  imageDetail?: "low" | "high";
  /** Name and JSON schema of the answer (structured output, strict). */
  schemaName: string;
  schema: Record<string, unknown>;
  timeoutMs?: number;
};

function errorForStatus(status: number, body: string) {
  if (status === 401 || status === 403) return new AiRequestError("Ключ OpenAI не подошёл. Проверьте OPENAI_API_KEY на сервере.", "config");
  if (status === 429) {
    return /quota|billing/i.test(body)
      ? new AiRequestError("На счёте OpenAI закончились деньги или исчерпан лимит. Пополните баланс в OpenAI.", "config")
      : new AiRequestError("OpenAI просит подождать: слишком много запросов. Попробуйте через минуту.", "busy");
  }
  if (status === 404) return new AiRequestError("Модель ИИ не найдена. Проверьте AI_TEXT_MODEL на сервере.", "config");
  return null;
}

/** One chat completion with a JSON answer; one more try after a network error or a 5xx. */
export async function requestAiJson<T>(request: AiJsonRequest): Promise<T> {
  const config = aiConfig();
  if (!config) throw new AiRequestError("ИИ не подключён: на сервере не задан ключ OpenAI.", "config");

  const content: Array<Record<string, unknown>> = [{ type: "text", text: request.text }];
  if (request.image) content.push({ type: "image_url", image_url: { url: request.image, detail: request.imageDetail ?? "low" } });

  const body: Record<string, unknown> = {
    model: config.model,
    messages: [
      { role: "system", content: request.system },
      { role: "user", content },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: request.schemaName, strict: true, schema: request.schema },
    },
  };
  // Reasoning models think less for a short text: faster and cheaper.
  if (/^(gpt-5|o\d)/.test(config.model)) body.reasoning_effort = "low";

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs ?? 90_000);
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        const known = errorForStatus(response.status, text);
        if (known) {
          logAppError("OpenAI request refused", { status: response.status, body: text.slice(0, 500) });
          throw known;
        }
        throw new Error(`OpenAI status ${response.status}: ${text.slice(0, 500)}`);
      }
      const payload = JSON.parse(text) as {
        choices?: Array<{ finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }>;
      };
      const choice = payload.choices?.[0];
      if (choice?.message?.refusal) throw new AiRequestError("ИИ отказался писать этот текст. Измените подсказку.");
      if (choice?.finish_reason === "length") throw new AiRequestError("ИИ не уложился в ответ. Попробуйте ещё раз.");
      const answer = choice?.message?.content;
      if (!answer) throw new Error("OpenAI returned an empty answer.");
      return JSON.parse(answer) as T;
    } catch (error) {
      if (error instanceof AiRequestError) throw error;
      const timedOut = error instanceof Error && error.name === "AbortError";
      const retry = attempt < 2 && !timedOut && !(error instanceof SyntaxError) && !/status 4\d\d/.test(String(error));
      if (retry) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        continue;
      }
      logAppError("OpenAI request error", error);
      throw new AiRequestError(
        timedOut
          ? "ИИ долго не отвечает. Попробуйте ещё раз."
          : "ИИ сейчас не отвечает. Попробуйте ещё раз через минуту.",
        "unavailable",
      );
    } finally {
      clearTimeout(timer);
    }
  }
  throw new AiRequestError("ИИ сейчас не отвечает. Попробуйте ещё раз через минуту.", "unavailable");
}

/** Speech to text: a voice message (Telegram sends OGG/Opus) in Russian or Kyrgyz. */
export async function transcribeAudio(audio: Buffer, fileName = "voice.ogg"): Promise<string> {
  const config = aiConfig();
  if (!config) throw new AiRequestError("ИИ не подключён: на сервере не задан ключ OpenAI.", "config");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/ogg" }), fileName);
  form.append("model", process.env.AI_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL);
  form.append("response_format", "json");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(`${config.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.apiKey}` },
      body: form,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      const known = errorForStatus(response.status, text);
      logAppError("OpenAI transcription refused", { status: response.status, body: text.slice(0, 500) });
      throw known ?? new AiRequestError("Не удалось разобрать голосовое. Напишите текстом.", "unavailable");
    }
    const payload = JSON.parse(text) as { text?: string };
    return (payload.text ?? "").trim();
  } catch (error) {
    if (error instanceof AiRequestError) throw error;
    logAppError("OpenAI transcription error", error);
    throw new AiRequestError("Не удалось разобрать голосовое. Напишите текстом.", "unavailable");
  } finally {
    clearTimeout(timer);
  }
}
