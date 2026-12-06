"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";

import { Notice } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { MAX_SKU_DIGITS, MAX_SKU_NUMBER, MIN_SKU_DIGITS, SKU_PREFIX_PATTERN, formatSku } from "@/modules/catalog/sku-format";
import { gtinCheckDigit } from "@/modules/catalog/variant-helpers";
import { updateSkuSettings, type CompanySettings } from "@/modules/company/settings.actions";

// «Настройки → Артикулы и штрих-коды»: how new products get their SKU. The example on top shows what the
// next product will be called with the values typed below.

const DIGIT_OPTIONS = Array.from({ length: MAX_SKU_DIGITS - MIN_SKU_DIGITS + 1 }, (_, index) => MIN_SKU_DIGITS + index);

/** The shop's own EAN-13 for a counter value: 20 + ten digits + check digit. */
function ownBarcode(counter: number) {
  const body = `20${String(counter).padStart(10, "0")}`;
  return `${body}${gtinCheckDigit(body)}`;
}

type Draft = { prefix: string; digits: string; next: string; mode: CompanySettings["variant_sku_mode"] };

const draftOf = (company: CompanySettings): Draft => ({
  prefix: company.sku_prefix,
  digits: String(company.sku_number_digits),
  next: String(company.sku_next_number),
  mode: company.variant_sku_mode,
});

export function NumberingForm({ company }: { company: CompanySettings }) {
  const [saved, setSaved] = useState(() => draftOf(company));
  const [draft, setDraft] = useState(saved);
  const [barcodeNext, setBarcodeNext] = useState(company.barcode_next_number);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, startSaving] = useTransition();
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const changed = (Object.keys(draft) as Array<keyof Draft>).some((key) => draft[key] !== saved[key]);

  const prefix = draft.prefix.trim().toUpperCase();
  const prefixOk = SKU_PREFIX_PATTERN.test(prefix);
  const nextNumber = Number(draft.next);
  const nextOk = /^\d+$/.test(draft.next) && nextNumber >= 1 && nextNumber <= MAX_SKU_NUMBER;
  // A half-typed prefix: the example keeps the saved one instead of jumping to something made up.
  const exampleSku = formatSku(prefixOk ? prefix : saved.prefix, Number(draft.digits), nextOk ? nextNumber : Number(saved.next));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!prefixOk) return setNotice({ tone: "error", text: "Префикс артикула: латиница и цифры, от 2 до 6 символов." });
    if (!nextOk) return setNotice({ tone: "error", text: "Следующий номер — целое число от 1." });
    setNotice(null);
    startSaving(async () => {
      const result = await updateSkuSettings({
        skuPrefix: prefix,
        skuNumberDigits: Number(draft.digits),
        // The counter moves on as products are created: it is sent only when changed here.
        skuNextNumber: draft.next === saved.next ? null : nextNumber,
        variantSkuMode: draft.mode,
      });
      if (!result.ok) return setNotice({ tone: "error", text: result.error });
      const next = draftOf(result.data);
      setSaved(next);
      setDraft(next);
      setBarcodeNext(result.data.barcode_next_number);
      setNotice({ tone: "ok", text: "Сохранено. Уже выданные артикулы не изменились." });
    });
  }

  return (
    <div className="space-y-3">
      <Notice notice={notice} onClose={() => setNotice(null)} />
      <Card className="overflow-hidden">
        <form onSubmit={submit}>
          <div className="space-y-5 p-5">
            <div className="space-y-1.5 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3">
              <Example label="Следующий товар" value={exampleSku} />
              <Example label="Его вариант, например размер 38" value={draft.mode === "values" ? `${exampleSku}-38` : `${exampleSku}-1`} />
              <Example label="Штрих-код следующего товара" value={ownBarcode(barcodeNext)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Labeled label="Префикс артикула" hint="Латиница и цифры, от 2 до 6 символов.">
                <Input value={draft.prefix} maxLength={6} onChange={(event) => set("prefix", event.target.value.toUpperCase())} aria-label="Префикс артикула" />
              </Labeled>
              <Labeled label="Цифр в номере">
                <select className={selectClassName} value={draft.digits} onChange={(event) => set("digits", event.target.value)} aria-label="Цифр в номере">
                  {DIGIT_OPTIONS.map((digits) => (
                    <option key={digits} value={String(digits)}>
                      {digits} — {formatSku(prefixOk ? prefix : "ABC", digits, 1)}
                    </option>
                  ))}
                </select>
              </Labeled>
              <Labeled label="Следующий номер" hint="Растёт сам с каждым новым товаром.">
                <Input value={draft.next} inputMode="numeric" onChange={(event) => set("next", event.target.value.replace(/\D/g, ""))} aria-label="Следующий номер" />
              </Labeled>
              <Labeled label="Артикулы вариантов">
                <select className={selectClassName} value={draft.mode} onChange={(event) => set("mode", event.target.value as Draft["mode"])} aria-label="Артикулы вариантов">
                  <option value="values">По размеру и цвету: {exampleSku}-38</option>
                  <option value="number">По порядку: {exampleSku}-1, -2…</option>
                </select>
              </Labeled>
            </div>
            <p className="text-[13px] text-muted-foreground">
              Уже выданные артикулы не меняются. Штрих-код система выдаёт сама; если на товаре есть заводской — впишите его в карточке товара.
            </p>
          </div>
          <div className="flex justify-end border-t bg-slate-50/60 px-5 py-3.5">
            <Button type="submit" disabled={saving || !changed}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              Сохранить
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function Example({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="font-mono text-[15px] font-semibold text-blue-700">{value}</span>
    </div>
  );
}

function Labeled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-semibold">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}
