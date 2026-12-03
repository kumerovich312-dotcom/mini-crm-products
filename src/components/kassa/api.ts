// Calls from the till to /api/pos/*. A failed connection is status 0: the till then works offline.

export class TillApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function tillApi<T>(
  path: string,
  options: { token?: string | null; method?: "GET" | "POST"; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
  let response: Response;
  try {
    response = await fetch(`/api/pos/${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: {
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    throw new TillApiError("Нет связи с сервером.", 0);
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "Сервер не ответил. Попробуйте ещё раз.";
    // A proxy or the server down: the same as no connection.
    throw new TillApiError(message, response.status >= 502 && response.status <= 504 ? 0 : response.status);
  }
  return data as T;
}

/** What the till keeps to let a cashier in offline: PBKDF2 of the password with a random salt. */
const ITERATIONS = 150_000;

const toBase64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function derive(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ITERATIONS }, key, 256);
  return toBase64(bits);
}

/** Null where the browser has no WebCrypto (plain http): then only online login works. */
export async function makeVerifier(password: string): Promise<{ salt: string; hash: string } | null> {
  if (!globalThis.crypto?.subtle) return null;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toBase64(salt), hash: await derive(password, salt) };
}

export async function checkVerifier(password: string, verifier: { salt: string; hash: string }): Promise<boolean> {
  if (!globalThis.crypto?.subtle) return false;
  const hash = await derive(password, fromBase64(verifier.salt));
  if (hash.length !== verifier.hash.length) return false;
  let diff = 0;
  for (let index = 0; index < hash.length; index += 1) diff |= hash.charCodeAt(index) ^ verifier.hash.charCodeAt(index);
  return diff === 0;
}
