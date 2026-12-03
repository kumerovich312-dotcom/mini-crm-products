"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bot, Check, Copy, Info, Loader2, QrCode, Send, Unlink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { createTelegramInvite, disconnectTelegram, setTelegramNotice } from "@/modules/telegram/telegram.actions";
import type { NoticeKey, TelegramInvite, TelegramPanelData } from "@/modules/telegram/types";
import { TIME_ZONE } from "@/components/staff/staff-parts";

// «Telegram-бот» in the employee card: connect the employee's chat by a link or a QR code, see what
// the bot does for the role, choose the notifications, switch it off.

const dayFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone: TIME_ZONE });
const momentFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });

export function TelegramSection({
  employee,
  data,
}: {
  employee: { id: string; fullName: string; phone: string | null };
  data: TelegramPanelData;
}) {
  const router = useRouter();
  const [invite, setInvite] = useState<TelegramInvite | null>(null);
  const [notify, setNotify] = useState(data.link?.notify ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  async function makeInvite() {
    setBusy("invite");
    setMessage(null);
    const result = await createTelegramInvite(employee.id);
    setBusy(null);
    if (!result.ok) {
      setMessage({ text: result.error, error: true });
      return;
    }
    setInvite(result.data);
  }

  async function toggle(key: NoticeKey, on: boolean) {
    if (!notify) return;
    setBusy(key);
    setMessage(null);
    setNotify({ ...notify, [key]: on });
    const result = await setTelegramNotice(employee.id, key, on);
    setBusy(null);
    if (!result.ok) {
      setNotify({ ...notify, [key]: !on });
      setMessage({ text: result.error, error: true });
    }
  }

  async function disconnect() {
    setBusy("off");
    setMessage(null);
    const result = await disconnectTelegram(employee.id);
    setBusy(null);
    setConfirmOff(false);
    if (!result.ok) {
      setMessage({ text: result.error, error: true });
      return;
    }
    setInvite(null);
    setNotify(null);
    setMessage({ text: "Telegram отключён: бот больше не отвечает этому чату." });
    router.refresh();
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const field = document.getElementById("telegram-url") as HTMLInputElement | null;
      field?.select();
      document.execCommand("copy");
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  const link = data.link;
  const status = link ? (
    <span className="text-xs font-semibold text-emerald-600">
      ● подключён {dayFormat.format(new Date(link.linkedAt))}
      {link.username ? ` · @${link.username}` : link.firstName ? ` · ${link.firstName}` : ""}
    </span>
  ) : (
    <span className="text-xs font-normal text-muted-foreground">не подключён</span>
  );

  return (
    <Card className="p-5">
      <h2 className="mb-4 flex flex-wrap items-center gap-2 text-[15px] font-semibold">
        <Bot className="size-4 text-primary" />
        Telegram-бот
        {status}
      </h2>

      {data.blocked ? (
        <Hint tone="amber">{data.blocked}</Hint>
      ) : !data.botUsername ? (
        <Hint tone="grey">Бот ещё не настроен на сервере. Когда владелец добавит токен бота, здесь появится ссылка для подключения.</Hint>
      ) : null}

      {!link && !data.blocked && data.botUsername ? (
        invite ? (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <div
              className="mx-auto size-36 shrink-0 overflow-hidden rounded-lg border bg-white p-1 sm:mx-0 [&>svg]:size-full"
              aria-label="QR-код для подключения"
              // The SVG is drawn on the server by the qrcode package from our own link.
              dangerouslySetInnerHTML={{ __html: invite.qrSvg }}
            />
            <div className="min-w-0 flex-1 space-y-2 text-[13.5px] text-slate-700">
              <p>
                Откройте ссылку на телефоне сотрудника или отсканируйте код — бот узнает его и покажет меню по его правам. Ссылка
                работает до {momentFormat.format(new Date(invite.expiresAt))}.
              </p>
              <input
                id="telegram-url"
                readOnly
                value={invite.url}
                onFocus={(event) => event.target.select()}
                className="w-full rounded-md border bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] text-slate-600"
              />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void copy(invite.url)}>
                  {copied ? <Check /> : <Copy />}
                  {copied ? "Скопировано" : "Скопировать ссылку"}
                </Button>
                <Button size="sm" asChild className="bg-emerald-600 hover:bg-emerald-700">
                  <a href={whatsappLink(employee, invite.url)} target="_blank" rel="noreferrer">
                    <Send />
                    WhatsApp
                  </a>
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-[13.5px] text-slate-700">
              Бот поможет найти товар и остаток, завести новый товар по фото и голосу и пришлёт нужные уведомления. Работает по правам
              сотрудника.
            </p>
            {data.pendingUntil ? (
              <p className="text-xs text-muted-foreground">Есть неиспользованная ссылка до {momentFormat.format(new Date(data.pendingUntil))}. Новая ссылка заменит её.</p>
            ) : null}
            {data.canManage ? (
              <Button onClick={() => void makeInvite()} disabled={busy !== null}>
                {busy === "invite" ? <Loader2 className="animate-spin" /> : <QrCode />}
                Подключить Telegram
              </Button>
            ) : null}
          </div>
        )
      ) : null}

      {link || (!data.blocked && data.roleLabel) ? (
        <div className={cn(!link && "mt-4")}>
          <p className="mb-1.5 text-xs text-muted-foreground">Что умеет бот для роли «{data.roleLabel ?? "—"}»</p>
          <div className="flex flex-wrap gap-1.5">
            {data.abilities.map((ability) => (
              <span
                key={ability.key}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs",
                  ability.on ? "border-blue-100 bg-blue-50 text-blue-800" : "border-slate-200 bg-slate-50 text-slate-400 line-through",
                )}
              >
                {ability.label}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {link && notify ? (
        <div className="mt-4">
          <p className="mb-1 text-xs text-muted-foreground">Уведомления</p>
          <div className="divide-y">
            {data.notices.map((notice) => (
              <label key={notice.key} className={cn("flex items-center gap-3 py-2.5", !notice.allowed && "opacity-50")}>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{notice.label}</span>
                  <span className="block text-xs text-muted-foreground">{notice.allowed ? notice.hint : "роль сотрудника не видит эти данные"}</span>
                </span>
                {busy === notice.key ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
                <Switch
                  checked={notify[notice.key] && notice.allowed}
                  disabled={!data.canManage || !notice.allowed || busy !== null}
                  onCheckedChange={(on) => void toggle(notice.key, on)}
                  aria-label={notice.label}
                />
              </label>
            ))}
          </div>
          {data.canManage ? (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {confirmOff ? (
                <>
                  <span className="text-xs text-muted-foreground">Бот перестанет отвечать этому чату.</span>
                  <Button size="sm" variant="outline" onClick={() => setConfirmOff(false)} disabled={busy !== null}>
                    Не отключать
                  </Button>
                  <Button size="sm" className="bg-red-600 text-white hover:bg-red-700" onClick={() => void disconnect()} disabled={busy !== null}>
                    {busy === "off" ? <Loader2 className="animate-spin" /> : <Unlink />}
                    Отключить
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                  onClick={() => setConfirmOff(true)}
                  disabled={busy !== null}
                >
                  <Unlink />
                  Отключить Telegram
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {message ? (
        <p className={cn("mt-3 text-sm", message.error ? "text-red-600" : "text-emerald-700")} role={message.error ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}

      {data.manageNote && !data.blocked && data.botUsername ? (
        <p className="mt-3 flex gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          {data.manageNote}
        </p>
      ) : null}
    </Card>
  );
}

function Hint({ tone, children }: { tone: "amber" | "grey"; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "mb-3 flex gap-2.5 rounded-lg border p-3 text-[13px]",
        tone === "amber" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-700",
      )}
    >
      <Info className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function whatsappLink(employee: { fullName: string; phone: string | null }, url: string) {
  const text = `${employee.fullName.split(" ")[0]}, подключите рабочий Telegram-бот: откройте ссылку на телефоне — бот узнает вас. Ссылка работает 48 часов.\n${url}`;
  return employee.phone ? `https://wa.me/${phoneDigits(employee.phone)}?text=${encodeURIComponent(text)}` : `https://wa.me/?text=${encodeURIComponent(text)}`;
}
