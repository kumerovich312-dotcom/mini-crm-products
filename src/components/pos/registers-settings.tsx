"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, Check, Copy, ExternalLink, Loader2, MoreHorizontal, Pencil, Plus, Store, Unplug } from "lucide-react";

import { Field, Notice, TIME_ZONE, dayMonth, money, timeOf } from "@/components/money/money-parts";
import { PageHeader } from "@/components/page-header";
import { DisplaySettings } from "@/components/pos/display-settings";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/server/action";
import type { RegisterRow } from "@/modules/pos/devices";
import {
  createRegisterAction,
  renameRegister,
  setRegisterArchived,
  unbindRegisterDevice,
  type RegistersPageData,
} from "@/modules/pos/registers.actions";

/** A till is «на связи» when it was in touch within this time. */
const ONLINE_MS = 10 * 60_000;

type Tab = "active" | "archive";
type Dialogs =
  | { type: "new" }
  | { type: "bind" }
  | { type: "rename"; row: RegisterRow }
  | { type: "unbind"; row: RegisterRow }
  | { type: "archive"; row: RegisterRow }
  | null;
type NoticeState = { tone: "ok" | "error"; text: string } | null;

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** "2026-12-03" of a moment, in the shop's time. */
const dayOf = (iso: string) => dayFormat.format(new Date(iso));

/** «14:05» today, «02.12 14:05» on another day. */
function moment(iso: string, today: string) {
  const day = dayOf(iso);
  return day === today ? timeOf(iso) : `${dayMonth(day, today)} ${timeOf(iso)}`;
}

/** Т1-0015. */
function receiptNumber(code: string, number: number) {
  return `${code}-${String(number).padStart(4, "0")}`;
}

function deviceStatus(lastSeenAt: string | null, now: number, today: string): { online: boolean; text: string } {
  if (!lastSeenAt) return { online: false, text: "ещё не выходил на связь" };
  const ago = now - Date.parse(lastSeenAt);
  if (ago < ONLINE_MS) {
    const minutes = Math.max(0, Math.floor(ago / 60_000));
    return { online: true, text: minutes < 1 ? "на связи · только что" : `на связи · ${minutes} мин назад` };
  }
  return { online: false, text: `не на связи с ${moment(lastSeenAt, today)}` };
}

export function RegistersSettings({ data, kassaAddress }: { data: RegistersPageData; kassaAddress: string }) {
  const router = useRouter();
  const archivedCount = data.registers.filter((row) => row.archived).length;
  const [tab, setTab] = useState<Tab>("active");
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [notice, setNotice] = useState<NoticeState>(null);
  const [tick, setTick] = useState(() => Date.parse(data.now));
  // After a refresh the server's clock is the fresher one.
  const now = Math.max(tick, Date.parse(data.now));
  const [restoring, startRestore] = useTransition();

  // «на связи N мин назад» keeps itself fresh while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setTick(Date.now());
      router.refresh();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [router]);

  const shownTab: Tab = archivedCount === 0 ? "active" : tab;
  const rows = data.registers.filter((row) => (shownTab === "archive" ? row.archived : !row.archived));

  function done(text: string) {
    setDialog(null);
    setNotice({ tone: "ok", text });
    router.refresh();
  }

  function restore(row: RegisterRow) {
    setNotice(null);
    startRestore(async () => {
      const result = await setRegisterArchived(row.id, false);
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      setNotice({ tone: "ok", text: `Касса «${row.name}» снова работает. Привяжите к ней компьютер: откройте кассу на компьютере точки.` });
      router.refresh();
    });
  }

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: "active", label: "Работают", count: data.registers.length - archivedCount },
    { id: "archive", label: "Архив", count: archivedCount },
  ];

  return (
    <div className="max-w-[860px] space-y-4">
      <PageHeader
        title="Кассы и экран покупателя"
        back={{ href: "/dashboard/settings", label: "Настройки" }}
        description="Кассы магазинов, компьютеры, на которых они работают, и QR для оплаты на экране покупателя."
        hint={
          <>
            <p>
              Касса — это отдельное приложение для продаж. У каждой кассы свой код, с ним печатаются номера чеков: Т1-0015. Пока касса
              без связи, система не видит её новых чеков — они придут сами, когда связь вернётся.
            </p>
            <p>«⋯» у кассы — переименовать, отвязать компьютер (если его потеряли или заменили), убрать в архив.</p>
          </>
        }
        action={
          <Button onClick={() => setDialog({ type: "new" })}>
            <Plus />
            Касса
          </Button>
        }
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <Card className="overflow-hidden">
        {archivedCount > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <div className="inline-flex rounded-lg border bg-slate-50 p-1">
              {tabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm transition-colors",
                    shownTab === item.id ? "bg-white font-semibold text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label} <span className="text-xs font-normal text-muted-foreground">{item.count}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            <Store className="mx-auto mb-2 size-8 text-slate-300" />
            {data.registers.length === 0 ? "Касс пока нет. Добавьте первую кнопкой «Касса»." : "В архиве касс нет."}
          </div>
        ) : null}
        {rows.map((row) => (
          <RegisterLine
            key={row.id}
            row={row}
            now={now}
            today={data.today}
            unit={data.unit}
            busy={restoring}
            onBind={() => setDialog({ type: "bind" })}
            onRename={() => setDialog({ type: "rename", row })}
            onUnbind={() => setDialog({ type: "unbind", row })}
            onArchive={() => setDialog({ type: "archive", row })}
            onRestore={() => restore(row)}
          />
        ))}
        {shownTab === "active" ? (
          <p className="border-t px-4 py-3 text-[13px] text-muted-foreground">
            Привязать компьютер: откройте на нём адрес кассы и войдите как владелец или администратор.{" "}
            <button type="button" onClick={() => setDialog({ type: "bind" })} className="font-medium text-primary hover:underline">
              Показать адрес
            </button>
          </p>
        ) : null}
      </Card>

      <DisplaySettings
        qrUrl={data.qrUrl}
        onChanged={(text) => {
          setNotice({ tone: "ok", text });
          router.refresh();
        }}
      />

      {dialog?.type === "bind" ? <BindDialog address={kassaAddress} onClose={() => setDialog(null)} /> : null}
      {dialog?.type === "new" ? (
        <NewRegisterDialog points={data.points} registers={data.registers} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.type === "rename" ? <RenameDialog row={dialog.row} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.type === "unbind" ? (
        <ConfirmDialog
          icon={Unplug}
          title={`Отвязать компьютер от кассы «${dialog.row.name}»?`}
          description="Если компьютер потеряли, сломали или заменили на другой."
          confirm="Отвязать компьютер"
          run={() => unbindRegisterDevice(dialog.row.id)}
          onClose={() => setDialog(null)}
          onDone={() => done(`Компьютер отвязан от кассы «${dialog.row.name}». Чтобы продавать, привяжите кассу заново.`)}
        >
          <p>
            Этот компьютер больше не сможет продавать от имени кассы {dialog.row.code}. Чтобы продавать снова, кассу нужно будет привязать
            заново: открыть кассу на компьютере, владелец или администратор вводит телефон и пароль и выбирает кассу.
          </p>
          <p className="text-muted-foreground">
            Чеки, которые касса уже пробила без связи, всё равно придут в систему, когда компьютер выйдет на связь (в течение трёх дней).
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog?.type === "archive" ? (
        <ConfirmDialog
          icon={Archive}
          title={`Убрать кассу «${dialog.row.name}» в архив?`}
          description={`${dialog.row.pointName} · чеки ${dialog.row.code}`}
          confirm="В архив"
          run={() => setRegisterArchived(dialog.row.id, true)}
          onClose={() => setDialog(null)}
          onDone={() => done(`Касса «${dialog.row.name}» убрана в архив.`)}
        >
          <p>
            Касса пропадёт из выбора в приложении кассы{dialog.row.device ? ", привязанный компьютер отвяжется" : ""}. Её чеки и продажи
            останутся в истории.
          </p>
          <p className="text-muted-foreground">Вернуть кассу можно в любой момент — номера чеков продолжатся с прежнего.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function RegisterLine({
  row,
  now,
  today,
  unit,
  busy,
  onBind,
  onRename,
  onUnbind,
  onArchive,
  onRestore,
}: {
  row: RegisterRow;
  now: number;
  today: string;
  unit: string;
  busy: boolean;
  onBind: () => void;
  onRename: () => void;
  onUnbind: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const status = row.device ? deviceStatus(row.device.lastSeenAt, now, today) : null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3.5 gap-y-1.5 border-t px-4 py-3 first:border-t-0", row.archived && "bg-slate-50/60 text-muted-foreground")}>
      <span className="inline-flex h-6 min-w-9 items-center justify-center rounded-md bg-blue-50 px-1.5 font-mono text-xs font-bold text-blue-700">{row.code}</span>
      <div className="min-w-0 flex-1 basis-44">
        <b className={cn("flex items-center gap-2 truncate text-[15px] font-semibold", row.archived && "font-medium")}>
          <span className="truncate">{row.name}</span>
          {row.archived ? <span className="rounded bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-500">в архиве</span> : null}
        </b>
        <small className="block truncate text-[13px] text-muted-foreground">
          {row.pointName}
          {row.device ? ` · ${(row.device.label ?? "Компьютер").replace(" · ", ", ")}` : ""}
        </small>
      </div>
      {row.device && status ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={cn("inline-flex cursor-default items-center gap-1.5 whitespace-nowrap text-sm font-semibold", status.online ? "text-emerald-600" : "text-amber-700")}>
              <span className={cn("inline-block size-2 rounded-full", status.online ? "bg-emerald-500" : "bg-amber-500")} />
              {status.online ? "на связи" : status.text}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {status.online ? `${status.text} · ` : ""}
            Привязал {row.device.boundByName || "—"}
            {row.device.createdAt ? ` · ${moment(row.device.createdAt, today)}` : ""}
            {row.lastNumber > 0 ? ` · последний чек ${receiptNumber(row.code, row.lastNumber)}` : ""}
          </TooltipContent>
        </Tooltip>
      ) : row.archived ? null : (
        <>
          <span className="whitespace-nowrap text-sm font-semibold text-amber-700">компьютер не привязан</span>
          <Button variant="outline" size="sm" onClick={onBind}>
            Как привязать
          </Button>
        </>
      )}
      {row.salesToday > 0 ? (
        <span className="whitespace-nowrap text-sm text-muted-foreground">
          сегодня {money(row.salesToday)} {unit}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="ml-auto size-9 text-slate-400 sm:size-8" aria-label={`Действия с кассой «${row.name}»`} disabled={busy}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {row.archived ? (
            <DropdownMenuItem onSelect={onRestore}>
              <ArchiveRestore />
              Вернуть из архива
            </DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem onSelect={onRename}>
                <Pencil />
                Переименовать
              </DropdownMenuItem>
              {row.device ? (
                <DropdownMenuItem onSelect={onUnbind}>
                  <Unplug />
                  Отвязать компьютер
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive onSelect={onArchive}>
                <Archive />
                В архив
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** How a shop computer becomes a till: three steps and the address to type. */
function BindDialog({ address, onClose }: { address: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // No clipboard in this browser: the address is on the screen to be typed by hand.
    }
  }

  const steps = [
    "На компьютере или планшете магазина откройте этот адрес в Chrome или Edge.",
    "Владелец или администратор один раз вводит свой телефон и пароль и выбирает кассу.",
    "Дальше продавцы входят по своему телефону. Касса работает и без интернета.",
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Как привязать компьютер к кассе</DialogTitle>
          <DialogDescription>Делается один раз на каждом компьютере магазина.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          {/* The address is typed by hand on another computer: on a phone it takes its own line and is shown whole. */}
          <div className="flex flex-col gap-2 rounded-lg border bg-slate-50 px-3 py-2 sm:flex-row sm:items-center">
            <code className="min-w-0 break-all font-mono text-[13px] font-semibold text-blue-700 sm:flex-1 sm:truncate">{address}</code>
            <Button type="button" variant="outline" size="sm" className="max-sm:self-start" onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}
              {copied ? "Скопирован" : "Скопировать"}
            </Button>
          </div>
          <ol className="space-y-2.5">
            {steps.map((step, index) => (
              <li key={step} className="flex gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-primary">{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" asChild>
            <Link href="/kassa" target="_blank" rel="noopener noreferrer">
              <ExternalLink />
              Открыть кассу здесь
            </Link>
          </Button>
          <Button onClick={onClose}>Понятно</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ErrorLine({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
      {text}
    </p>
  );
}

function NewRegisterDialog({
  points,
  registers,
  onClose,
  onDone,
}: {
  points: RegistersPageData["points"];
  registers: RegisterRow[];
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [warehouseId, setWarehouseId] = useState(points[0]?.id ?? "");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  // The server names a till without a name «Касса N» by the tills of its point.
  const suggested = `Касса ${registers.filter((row) => row.warehouseId === warehouseId).length + 1}`;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!warehouseId) return setError("Выберите точку.");
    setError(null);
    startTransition(async () => {
      const result = await createRegisterAction({ warehouseId, name: name.trim() || null });
      if (!result.ok) return setError(result.error);
      onDone(
        `Касса «${result.data.name}» добавлена, её чеки — ${receiptNumber(result.data.code, 1)}, ${receiptNumber(result.data.code, 2)}… ` +
          "Привяжите к ней компьютер: откройте кассу на компьютере точки.",
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <Plus className="size-5 text-primary" />
              Новая касса
            </DialogTitle>
            <DialogDescription>Код для номеров чеков назначится сам: Т1, Т2…</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4 text-sm">
            {points.length === 0 ? (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                Нет ни одной точки.{" "}
                <Link href="/dashboard/warehouses?from=settings" className="font-medium text-primary hover:underline">
                  Добавьте магазин
                </Link>{" "}
                в «Склады и точки», потом кассу.
              </p>
            ) : (
              <>
                <Field label="Точка" hint="Касса продаёт товар с этой точки.">
                  <select
                    className={selectClassName}
                    value={warehouseId}
                    onChange={(event) => setWarehouseId(event.target.value)}
                    aria-label="Точка"
                  >
                    {points.map((point) => (
                      <option key={point.id} value={point.id}>
                        {point.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Название" hint="Можно не заполнять.">
                  <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder={suggested} aria-label="Название" />
                </Field>
              </>
            )}
            <ErrorLine text={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || points.length === 0}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Добавить кассу
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({ row, onClose, onDone }: { row: RegisterRow; onClose: () => void; onDone: (text: string) => void }) {
  const [name, setName] = useState(row.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const next = name.trim().replace(/\s+/g, " ");
    if (!next) return setError("Укажите название кассы.");
    if (next === row.name) return onClose();
    setError(null);
    startTransition(async () => {
      const result = await renameRegister(row.id, next);
      if (!result.ok) return setError(result.error);
      onDone(`Касса «${row.name}» теперь называется «${result.data.name}».`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <Pencil className="size-5 text-primary" />
              Переименовать кассу
            </DialogTitle>
            <DialogDescription>
              {row.pointName} · код {row.code} не меняется, номера чеков остаются прежними.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4 text-sm">
            <Field label="Название">
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} autoFocus aria-label="Название" />
            </Field>
            <ErrorLine text={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Сохранить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog({
  icon: Icon,
  title,
  description,
  confirm,
  run,
  onClose,
  onDone,
  children,
}: {
  icon: typeof Archive;
  title: string;
  description: string;
  confirm: string;
  run: () => Promise<ActionResult<unknown>>;
  onClose: () => void;
  onDone: () => void;
  children: React.ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await run();
      if (!result.ok) return setError(result.error);
      onDone();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <Icon className="size-5 text-red-600" />
            {title}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm">
          {children}
          <ErrorLine text={error} />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Назад
          </Button>
          <Button onClick={submit} disabled={busy} className="bg-red-600 hover:bg-red-700">
            {busy ? <Loader2 className="animate-spin" /> : null}
            {confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
