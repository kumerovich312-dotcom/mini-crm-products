"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ExternalLink,
  Info,
  Loader2,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  Store,
  Tablet,
  Unplug,
} from "lucide-react";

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

const isTablet = (label: string | null) => /android|ipad|iphone|tablet|планшет/i.test(label ?? "");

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
    <div className="space-y-4">
      <PageHeader
        title="Кассы"
        back={{ href: "/dashboard/settings", label: "Настройки" }}
        description="Кассы магазинов, компьютеры, на которых они работают, и когда каждая была на связи."
        hint={
          <p>
            Касса — это отдельное приложение для продаж. У каждой кассы свой код, с ним печатаются номера чеков: Т1-0015. Пока касса
            без связи, система не видит её новых чеков — они придут сами, когда связь вернётся.
          </p>
        }
        action={
          <>
            <Button variant="outline" asChild>
              <Link href="/kassa" target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                Открыть кассу
              </Link>
            </Button>
            <Button onClick={() => setDialog({ type: "new" })}>
              <Plus />
              Касса
            </Button>
          </>
        }
      />
      <Notice notice={notice} onClose={() => setNotice(null)} />

      <div className="flex gap-3 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-slate-700">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="space-y-1">
          <p>
            <b className="text-foreground">Как привязать компьютер к кассе.</b> На компьютере или планшете магазина откройте в Chrome или
            Edge адрес <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[13px] text-blue-700">{kassaAddress}</code>.
            Владелец или администратор один раз вводит свой телефон и пароль и выбирает кассу — или сразу создаёт новую.
          </p>
          <p>После этого продавцы входят в кассу по своему телефону. Касса работает и без интернета.</p>
        </div>
      </div>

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
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5">Касса</th>
                <th className="px-3 py-2.5">Точка</th>
                <th className="px-3 py-2.5">Компьютер</th>
                <th className="px-3 py-2.5">Последний чек</th>
                <th className="px-3 py-2.5 text-right">Продажи сегодня, {data.unit}</th>
                <th className="w-12 px-2 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                    <Store className="mx-auto mb-2 size-8 text-slate-300" />
                    {data.registers.length === 0
                      ? "Касс пока нет. Добавьте первую кнопкой «Касса» — или прямо в кассе, когда привязываете компьютер."
                      : "В архиве касс нет."}
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <RegisterLine
                  key={row.id}
                  row={row}
                  now={now}
                  today={data.today}
                  busy={restoring}
                  onRename={() => setDialog({ type: "rename", row })}
                  onUnbind={() => setDialog({ type: "unbind", row })}
                  onArchive={() => setDialog({ type: "archive", row })}
                  onRestore={() => restore(row)}
                />
              ))}
            </tbody>
          </table>
        </div>
        <div className="border-t bg-slate-50/60 px-4 py-2.5 text-xs text-muted-foreground">
          «⋯» — переименовать, отвязать компьютер (если его потеряли или заменили), убрать кассу в архив. Продажи всех касс — в разделе
          «Продажи магазинов».
        </div>
      </Card>

      <DisplaySettings
        displays={data.displays}
        onChanged={(text) => {
          setNotice({ tone: "ok", text });
          router.refresh();
        }}
      />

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
  busy,
  onRename,
  onUnbind,
  onArchive,
  onRestore,
}: {
  row: RegisterRow;
  now: number;
  today: string;
  busy: boolean;
  onRename: () => void;
  onUnbind: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const status = row.device ? deviceStatus(row.device.lastSeenAt, now, today) : null;
  const DeviceIcon = row.device && isTablet(row.device.label) ? Tablet : Monitor;
  return (
    <tr className={cn("border-b align-top last:border-b-0", row.archived && "bg-slate-50/60 text-muted-foreground")}>
      <td className="px-3 py-2.5">
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className="inline-flex min-w-9 justify-center rounded-md bg-blue-50 px-1.5 py-0.5 font-mono text-xs font-bold text-blue-700">
            {row.code}
          </span>
          <b className={cn("font-semibold", row.archived && "font-medium")}>{row.name}</b>
          {row.archived ? <span className="rounded bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-500">в архиве</span> : null}
        </span>
      </td>
      <td className="max-w-56 truncate px-3 py-2.5">{row.pointName}</td>
      <td className="px-3 py-2.5">
        {row.device && status ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="w-fit cursor-default">
                <span className="flex items-center gap-1.5 whitespace-nowrap font-medium">
                  <DeviceIcon className="size-4 text-muted-foreground" />
                  {row.device.label ?? "Компьютер"}
                </span>
                <span
                  className={cn(
                    "mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-xs",
                    status.online ? "text-emerald-700" : "font-medium text-amber-700",
                  )}
                >
                  <span className={cn("inline-block size-2 rounded-full", status.online ? "bg-emerald-500" : "bg-amber-500")} />
                  {status.text}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent>
              Привязал {row.device.boundByName || "—"}
              {row.device.createdAt ? ` · ${moment(row.device.createdAt, today)}` : ""}
            </TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-muted-foreground">{row.archived ? "—" : "не привязан"}</span>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        {row.lastNumber > 0 ? (
          <span className="font-mono text-xs font-semibold">{receiptNumber(row.code, row.lastNumber)}</span>
        ) : (
          <span className="text-muted-foreground">чеков ещё не было</span>
        )}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {row.salesToday > 0 ? <b className="font-semibold">{money(row.salesToday)}</b> : <span className="text-slate-300">0</span>}
      </td>
      <td className="px-2 py-1.5 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8" aria-label={`Действия с кассой «${row.name}»`} disabled={busy}>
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
      </td>
    </tr>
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
