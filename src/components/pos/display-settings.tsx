"use client";

import { useRef, useState, useTransition } from "react";
import { CircleCheck, Loader2, QrCode, Trash2, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { removeDisplayQr, uploadDisplayQr } from "@/modules/pos/display.actions";

// «Экран покупателя» in the settings: one thing to set up — the shop's payment QR, one for all tills.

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

export function DisplaySettings({ qrUrl, onChanged }: { qrUrl: string | null; onChanged: (text: string) => void }) {
  const [qr, setQr] = useState(qrUrl);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [removing, startRemove] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const working = loading || removing;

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
      form.set("file", picture);
      const result = await uploadDisplayQr(form);
      if (!result.ok) return setError(result.error);
      setQr(result.data.qrUrl);
      onChanged("QR для оплаты загружен. Кассы получат его при следующем обмене, обычно за минуту.");
    } catch {
      setError("Не получилось отправить картинку. Проверьте связь и попробуйте ещё раз.");
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function remove() {
    if (!window.confirm("Убрать QR с экрана покупателя?")) return;
    setError(null);
    startRemove(async () => {
      const result = await removeDisplayQr();
      if (!result.ok) return setError(result.error);
      setQr(null);
      onChanged("QR для оплаты убран.");
    });
  }

  const pick = () => fileRef.current?.click();

  return (
    <Card className="overflow-hidden">
      <div className="border-b px-5 py-4">
        <h2 className="text-base font-semibold">Экран покупателя</h2>
        <p className="text-[13px] text-muted-foreground">
          Второй экран у кассы: покупки, сумма и QR для оплаты. Включается в кассе кнопкой «Экран покупателя».
        </p>
      </div>
      <div className="flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt="QR для оплаты" className="size-28 shrink-0 rounded-xl border bg-white object-contain p-1.5" />
        ) : (
          <button
            type="button"
            onClick={pick}
            disabled={working}
            aria-label="Загрузить QR"
            className="flex size-28 shrink-0 items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 text-slate-300 transition-colors hover:border-primary/50 hover:text-primary/60"
          >
            <QrCode className="size-10" />
          </button>
        )}
        <div className="min-w-0 space-y-2.5 text-sm">
          <div>
            {qr ? (
              <b className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-emerald-600">
                <CircleCheck className="size-4" />
                QR загружен
              </b>
            ) : (
              <b className="block text-[15px] font-semibold">QR для оплаты</b>
            )}
            <p className="text-muted-foreground">
              {qr
                ? "Один на все кассы. Покупатель увидит его при безналичной оплате."
                : "Снимок экрана с вашим QR из приложения банка. Один на все кассы."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={qr ? "outline" : "default"} size="sm" disabled={working} onClick={pick}>
              {loading ? <Loader2 className="animate-spin" /> : <Upload />}
              {qr ? "Заменить" : "Загрузить QR"}
            </Button>
            {qr ? (
              <Button type="button" variant="ghost" size="sm" disabled={working} onClick={remove} className="text-muted-foreground">
                {removing ? <Loader2 className="animate-spin" /> : <Trash2 />}
                Убрать
              </Button>
            ) : null}
          </div>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void upload(event.target.files?.[0])} />
          {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">{error}</p> : null}
        </div>
      </div>
    </Card>
  );
}
