"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Phone } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhone } from "@/lib/phone";
import { ROLE_LABELS } from "@/server/permissions";
import type { InvitePreview } from "@/modules/staff/invites";
import { Avatar, TIME_ZONE } from "@/components/staff/staff-parts";

type Preview = Extract<InvitePreview, { ok: true }>;

const untilFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: TIME_ZONE,
});

/** The employee sets the password on the one-time link and goes straight in. */
export function AcceptInviteForm({ token, preview }: { token: string; preview: Preview }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (password.length < 8) return setError("Пароль — не меньше 8 символов.");
    if (password !== repeat) return setError("Пароли не совпадают.");
    setBusy(true);
    try {
      const response = await fetch("/api/auth/accept-invite", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
      if (!response.ok) {
        setBusy(false);
        return setError(typeof payload.error === "string" ? payload.error : "Не удалось задать пароль. Попробуйте ещё раз.");
      }
      router.replace("/dashboard");
      router.refresh();
    } catch {
      setBusy(false);
      setError("Нет связи с сервером. Проверьте подключение.");
    }
  }

  const initial = preview.companyName.trim()[0]?.toUpperCase() ?? "C";
  return (
    <>
      <div className="mb-4 flex size-9 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">{initial}</div>
      <h1 className="text-xl font-semibold leading-tight">
        {preview.passwordOnly ? "Новый пароль" : `Вас пригласили в «${preview.companyName}»`}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {preview.passwordOnly ? `«${preview.companyName}». Задайте новый пароль — и сразу войдёте.` : "Задайте пароль — и сразу войдёте."}
      </p>

      <div className="mt-5 flex items-center gap-3 rounded-xl border bg-slate-50/70 p-3">
        <Avatar name={preview.fullName} seed={preview.fullName} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{preview.fullName}</p>
          <p className="truncate text-xs text-muted-foreground">
            {ROLE_LABELS[preview.role]}
            {preview.warehouseName ? ` · ${preview.warehouseName}` : ""}
          </p>
        </div>
      </div>

      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {preview.phone ? (
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-600" htmlFor="invite-login">
              Телефон — ваш логин
            </label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="invite-login" readOnly disabled autoComplete="username" className="pl-9" value={formatPhone(preview.phone)} />
            </div>
          </div>
        ) : null}
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-slate-600" htmlFor="invite-password">
            Пароль
          </label>
          <Input
            id="invite-password"
            type="password"
            autoComplete="new-password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">Не короче 8 символов.</p>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-slate-600" htmlFor="invite-repeat">
            Повторите пароль
          </label>
          <Input id="invite-repeat" type="password" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />
        </div>
        {error ? <p className="rounded-md bg-red-50 p-2.5 text-sm text-red-700">{error}</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          Задать пароль и войти
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          Ссылка действует до {untilFormat.format(new Date(preview.expiresAt))} и только один раз.
        </p>
      </form>
    </>
  );
}
