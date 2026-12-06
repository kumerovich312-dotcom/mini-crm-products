"use client";

import { useState } from "react";
import { Download, Loader2, Monitor, Plus, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import type { PosBootstrap } from "@/modules/pos/types";

import { TillApiError, tillApi } from "./api";
import { timeText } from "./logic";
import type { NetState } from "./till-app";

export type BindResult = { token: string; registerId: string; login: string; password: string };

type BindList = {
  company: string;
  registers: Array<{ id: string; code: string; name: string; pointName: string; bound: boolean; lastSeenAt: string | null }>;
  points: Array<{ id: string; name: string }>;
};

function Shell({ children, width = "w-[460px]" }: { children: React.ReactNode; width?: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-50 p-3 sm:p-4">
      <div className={cn("max-w-full rounded-2xl border bg-white p-5 shadow-soft sm:p-8", width)}>{children}</div>
    </div>
  );
}

function Logo() {
  return <span className="flex size-11 items-center justify-center rounded-xl bg-primary text-lg font-bold text-white">С</span>;
}

function deviceLabel() {
  const agent = navigator.userAgent;
  const system = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /iPad|iPhone/.test(agent) ? "iPad" : /Mac/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "Компьютер";
  const browser = /Edg\//.test(agent) ? "Edge" : /Chrome\//.test(agent) ? "Chrome" : /Firefox\//.test(agent) ? "Firefox" : /Safari\//.test(agent) ? "Safari" : "браузер";
  return `${system} · ${browser}`;
}

/** First start on a computer: an owner or admin chooses which till this is. */
export function BindScreen({ onBound, pending }: { onBound: (result: BindResult) => Promise<void>; pending: number }) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [list, setList] = useState<BindList | null>(null);
  const [choice, setChoice] = useState<string>("");
  const [pointId, setPointId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const askList = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await tillApi<BindList>("bind", { body: { login, password } });
      setList(result);
      setChoice(result.registers.find((register) => !register.bound)?.id ?? (result.registers.length === 0 ? "new" : ""));
      setPointId(result.points[0]?.id ?? "");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось. Попробуйте ещё раз.");
    } finally {
      setBusy(false);
    }
  };

  const bind = async () => {
    setBusy(true);
    setError(null);
    try {
      const body =
        choice === "new"
          ? { login, password, newRegister: { warehouseId: pointId, name: name.trim() || undefined }, label: deviceLabel() }
          : { login, password, registerId: choice, label: deviceLabel() };
      const result = await tillApi<{ token: string; registerId: string }>("bind", { body });
      await onBound({ ...result, login, password });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не получилось. Попробуйте ещё раз.");
      setBusy(false);
    }
  };

  if (!list) {
    return (
      <Shell>
        <Logo />
        <h1 className="mt-4 text-2xl font-semibold">Подключить кассу</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Этот компьютер ещё не касса. Владелец или администратор входит один раз и выбирает, какая это касса.
        </p>
        {pending > 0 ? (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            На этом компьютере ждут отправки: {pending}. Чеки и возвраты уйдут после подключения.
          </p>
        ) : null}
        <form className="mt-5 space-y-3" onSubmit={(event) => void askList(event)}>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Телефон</span>
            <Input value={login} onChange={(event) => setLogin(event.target.value)} autoComplete="username" placeholder="0555 123 456" autoFocus />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Пароль</span>
            <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
          </label>
          {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
          <Button type="submit" className="h-11 w-full" disabled={busy || !login.trim() || !password}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Дальше
          </Button>
        </form>
      </Shell>
    );
  }

  const picked = list.registers.find((register) => register.id === choice);
  return (
    <Shell width="w-[560px]">
      <Logo />
      <h1 className="mt-4 text-2xl font-semibold">Какая это касса?</h1>
      <p className="mt-1 text-sm text-muted-foreground">{list.company} · чеки этой кассы получат её код: Т1-0001, Т1-0002…</p>
      <div className="mt-5 space-y-2">
        {list.registers.map((register) => (
          <button
            key={register.id}
            type="button"
            onClick={() => setChoice(register.id)}
            className={cn(
              "flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors",
              choice === register.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-slate-50",
            )}
          >
            <span className="inline-flex h-7 min-w-9 items-center justify-center rounded-md bg-slate-900 px-2 font-mono text-xs font-bold text-white">{register.code}</span>
            <span className="min-w-0 flex-1">
              <b className="block">{register.name}</b>
              <small className="text-xs text-muted-foreground">
                {register.pointName}
                {register.bound ? ` · уже привязана к компьютеру${register.lastSeenAt ? `, на связи в ${timeText(register.lastSeenAt)}` : ""}` : " · свободна"}
              </small>
            </span>
          </button>
        ))}
        <button
          type="button"
          onClick={() => setChoice("new")}
          className={cn(
            "flex w-full items-center gap-3 rounded-xl border border-dashed p-3 text-left transition-colors",
            choice === "new" ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-slate-50",
          )}
        >
          <span className="inline-flex size-7 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Plus className="size-4" />
          </span>
          <b>Новая касса</b>
        </button>
        {choice === "new" ? (
          <div className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Точка</span>
              <select value={pointId} onChange={(event) => setPointId(event.target.value)} className={selectClassName}>
                {list.points.map((point) => (
                  <option key={point.id} value={point.id}>
                    {point.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5">
              <span className="text-sm font-medium">Название</span>
              <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Касса 2" maxLength={60} />
            </label>
          </div>
        ) : null}
      </div>
      {picked?.bound ? (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Эта касса уже работает на другом компьютере. После привязки тот компьютер перестанет продавать как «{picked.name}».
        </p>
      ) : null}
      {error ? <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      <div className="mt-5 flex gap-2">
        <Button variant="outline" onClick={() => setList(null)} disabled={busy}>
          Назад
        </Button>
        <Button className="flex-1" disabled={busy || !choice || (choice === "new" && !pointId)} onClick={() => void bind()}>
          {busy ? <Loader2 className="animate-spin" /> : <Monitor />}
          Сделать этот компьютер кассой
        </Button>
      </div>
    </Shell>
  );
}

/** A seller enters by phone; without internet — anyone who already logged in on this computer. */
export function LoginScreen({
  data,
  net,
  onLogin,
  onRebind,
  install,
}: {
  data: PosBootstrap;
  net: NetState;
  onLogin: (login: string, password: string) => Promise<void>;
  onRebind: () => Promise<void>;
  install: (() => void) | null;
}) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onLogin(login, password);
    } catch (caught) {
      setError(caught instanceof TillApiError || caught instanceof Error ? caught.message : "Не получилось войти.");
      setBusy(false);
    }
  };

  return (
    <Shell>
      <Logo />
      <h1 className="mt-4 text-2xl font-semibold">Вход в кассу</h1>
      <p className="mt-1 text-sm text-muted-foreground">{data.company.name} · продажи в магазине</p>
      <div className="mt-5 flex items-center gap-3 rounded-xl border bg-slate-50 p-3">
        <span className="flex size-9 items-center justify-center rounded-lg bg-white text-primary shadow-sm">
          <Monitor className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <b className="block truncate text-sm">
            {data.register.pointName} · {data.register.name}
          </b>
          <small className="text-xs text-muted-foreground">
            этот компьютер · чеки {data.register.code}
            {net.lastSyncAt ? ` · обмен ${timeText(net.lastSyncAt)}` : ""}
          </small>
        </div>
        <button
          type="button"
          className="text-sm font-medium text-primary hover:underline"
          onClick={() => {
            if (window.confirm("Привязать этот компьютер к другой кассе? Понадобится телефон и пароль владельца или администратора.")) void onRebind();
          }}
        >
          Сменить
        </button>
      </div>
      <form className="mt-5 space-y-3" onSubmit={(event) => void submit(event)}>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Телефон</span>
          <Input value={login} onChange={(event) => setLogin(event.target.value)} autoComplete="username" placeholder="0555 123 456" autoFocus />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Пароль</span>
          <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
        </label>
        {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={busy || !login.trim() || !password}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          Войти
        </Button>
      </form>
      <p className="mt-4 flex items-start gap-2 text-xs text-muted-foreground">
        <WifiOff className="mt-0.5 size-3.5 shrink-0" />
        Без интернета войдёт тот, кто уже входил на этом компьютере.
      </p>
      {install ? (
        <button type="button" onClick={install} className="mt-3 flex w-full items-start gap-2 rounded-lg bg-blue-50 px-3 py-2 text-left text-xs text-blue-800 hover:bg-blue-100">
          <Download className="mt-0.5 size-3.5 shrink-0" />
          Установить кассу как приложение — значок появится на рабочем столе и откроется даже без интернета.
        </button>
      ) : null}
    </Shell>
  );
}
