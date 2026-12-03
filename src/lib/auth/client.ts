// Browser helpers for the explicit auth routes under /api/auth.

type AuthUser = { id: string; email: string | null };
type AuthResult = { user: AuthUser | null; error: string | null };

async function post(path: string, body?: unknown): Promise<AuthResult> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => ({}))) as { user?: AuthUser; error?: unknown };
    if (!response.ok) {
      return { user: null, error: typeof payload.error === "string" ? payload.error : "Не удалось выполнить запрос." };
    }
    return { user: payload.user ?? null, error: null };
  } catch {
    return { user: null, error: "Нет связи с сервером. Проверьте подключение." };
  }
}

/** `login` is an email or a phone number. */
export function signIn(credentials: { login: string; password: string }) {
  return post("/api/auth/login", credentials);
}

export function signUp(credentials: { email: string; password: string }) {
  return post("/api/auth/register", credentials);
}

export function signOut() {
  return post("/api/auth/logout");
}

export function onboardCompany(payload: { full_name: string; company_name: string; sku_prefix: string }) {
  return post("/api/auth/onboard-company", payload);
}
