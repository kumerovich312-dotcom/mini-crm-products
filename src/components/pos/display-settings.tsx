"use client";

import { useRef, useState, useTransition } from "react";
import { ImagePlus, Loader2, MonitorSmartphone, QrCode, Settings2, Trash2 } from "lucide-react";

import { Field } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { PointDisplayRow } from "@/modules/pos/display";
import { removePointDisplayQr, savePointDisplay, uploadPointDisplayQr } from "@/modules/pos/display.actions";

// «Экран покупателя»: what the small second screen next to the till shows, point by point.

const PAYEE_MAX = 80;
const NOTE_MAX = 120;
const QR_SIDE = 1000;

/** A light copy of the picture for sending: a phone photo of a QR can weigh megabytes. */
async function shrink(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, QR_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) throw new Error("No picture");
  return new File([blob], "qr.jpg", { type: "image/jpeg" });
}

export function DisplaySettings({ displays, onChanged }: { displays: PointDisplayRow[]; onChanged: (text: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const current = displays.find((row) => row.warehouseId === open) ?? null;
  return (
    <Card className="overflow-hidden">
      <div className="flex gap-3 border-b p-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-primary">
          <MonitorSmartphone className="size-5" />
        </span>
        <div className="min-w-0 space-y-1 text-sm">
          <h2 className="text-base font-semibold">Экран покупателя</h2>
          <p className="text-muted-foreground">
            Маленький второй экран у кассы: покупатель видит свои покупки и сумму, а при безналичной оплате — QR магазина. В кассе
            его включает кнопка «Экран покупателя»; окно один раз переносят на второй экран. Работает и без интернета.
          </p>
        </div>
      </div>
      {displays.length === 0 ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">Точек пока нет.</p> : null}
      {displays.map((row) => (
        <div key={row.warehouseId} className="flex items-center gap-3 border-b px-4 py-3 last:border-b-0">
          {row.qrUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={row.qrUrl} alt="" className="size-12 shrink-0 rounded-lg border bg-white object-contain p-0.5" />
          ) : (
            <span className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-dashed text-slate-300">
              <QrCode className="size-5" />
            </span>
          )}
          <div className="min-w-0 flex-1 text-sm">
            <b className="block truncate font-medium">{row.pointName}</b>
            <span className="block truncate text-xs text-muted-foreground">
              {row.qrUrl ? `QR загружен${row.payee ? ` · получатель: ${row.payee}` : ""}` : "QR не загружен: при безналичной оплате покупатель увидит только сумму"}
            </span>
            {row.note ? <span className="block truncate text-xs text-muted-foreground">Объявление: {row.note}</span> : null}
          </div>
          <Button variant="outline" size="sm" onClick={() => setOpen(row.warehouseId)}>
            <Settings2 />
            Настроить
          </Button>
        </div>
      ))}
      {current ? <DisplayDialog key={current.warehouseId} row={current} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
    </Card>
  );
}

function DisplayDialog({ row, onClose, onChanged }: { row: PointDisplayRow; onClose: () => void; onChanged: (text: string) => void }) {
  const [qrUrl, setQrUrl] = useState(row.qrUrl);
  const [payee, setPayee] = useState(row.payee ?? "");
  const [note, setNote] = useState(row.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const working = busy || loading;

  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    setLoading(true);
    try {
      let picture: File;
      try {
        picture = await shrink(file);
      } catch {
        return setError("Не получилось прочитать картинку. Подойдёт снимок экрана с QR: PNG или JPG.");
      }
      const form = new FormData();
      form.set("warehouseId", row.warehouseId);
      form.set("file", picture);
      const result = await uploadPointDisplayQr(form);
      if (!result.ok) return setError(result.error);
      setQrUrl(result.data.qrUrl);
      onChanged(`QR для оплаты на точке «${row.pointName}» загружен. Касса получит его при следующем обмене.`);
    } catch {
      setError("Не получилось отправить картинку. Проверьте связь и попробуйте ещё раз.");
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function removeQr() {
    setError(null);
    startTransition(async () => {
      const result = await removePointDisplayQr(row.warehouseId);
      if (!result.ok) return setError(result.error);
      setQrUrl(null);
      onChanged(`QR для оплаты на точке «${row.pointName}» убран.`);
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await savePointDisplay({ warehouseId: row.warehouseId, payee, note });
      if (!result.ok) return setError(result.error);
      onChanged(`Экран покупателя точки «${row.pointName}» сохранён.`);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !working && onClose()}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
              <MonitorSmartphone className="size-5 text-primary" />
              Экран покупателя
            </DialogTitle>
            <DialogDescription>{row.pointName} · одинаково для всех касс этой точки</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4 text-sm">
            <div className="flex gap-4">
              {qrUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qrUrl} alt="QR для оплаты" className="size-36 shrink-0 rounded-xl border bg-white object-contain p-1.5" />
              ) : (
                <span className="flex size-36 shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed text-xs text-muted-foreground">
                  <QrCode className="size-8 text-slate-300" />
                  QR не загружен
                </span>
              )}
              <div className="min-w-0 space-y-2">
                <p className="font-medium">QR магазина для оплаты</p>
                <p className="text-xs text-muted-foreground">
                  Снимок экрана с вашим QR из приложения банка. Покупатель сканирует его, сам вводит сумму с экрана и переводит.
                  Продавец проверяет, что деньги пришли, и проводит продажу.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => fileRef.current?.click()}>
                    {loading ? <Loader2 className="animate-spin" /> : <ImagePlus />}
                    {qrUrl ? "Заменить" : "Загрузить QR"}
                  </Button>
                  {qrUrl ? (
                    <Button type="button" variant="ghost" size="sm" disabled={working} onClick={removeQr}>
                      <Trash2 />
                      Убрать
                    </Button>
                  ) : null}
                </div>
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void upload(event.target.files?.[0])} />
              </div>
            </div>
            <Field label="Получатель" hint="Имя или название, как его покажет приложение банка: покупатель сверит перед оплатой.">
              <Input value={payee} onChange={(event) => setPayee(event.target.value)} maxLength={PAYEE_MAX} placeholder="Например: ИП Асанов А." aria-label="Получатель" />
            </Field>
            <Field label="Строка объявления" hint="Видна, пока никто не покупает: акция или часы работы. Можно оставить пустой.">
              <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={NOTE_MAX} placeholder="Например: Скидка 10% на вторую пару" aria-label="Строка объявления" />
            </Field>
            {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={working}>
              Закрыть
            </Button>
            <Button type="submit" disabled={working}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Сохранить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
