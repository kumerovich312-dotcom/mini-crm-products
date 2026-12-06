"use client";

import { Fragment, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  FileText,
  Info,
  Link2,
  Loader2,
  MoreHorizontal,
  PackagePlus,
  Printer,
  Save,
  Trash2,
  Undo2,
  Wallet,
  X,
} from "lucide-react";

import { SupplierPayDialog } from "@/components/money/supplier-dialogs";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/stock/documents-list";
import { ReceiptFileDialog, type FileLine } from "@/components/stock/receipt-file-dialog";
import { ScanBox } from "@/components/stock/scan-box";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { currencyLabel, formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { parseMoney, parseQuantity } from "@/modules/catalog/variant-helpers";
import {
  addCountScope,
  cancelStockDocument,
  deleteStockDocument,
  postStockDocument,
  saveStockDocument,
  type StockDocumentPageData,
} from "@/modules/stock/documents.actions";
import {
  DOCUMENT_KINDS,
  DOCUMENT_SOURCE_LABELS,
  WRITE_OFF_REASONS,
  documentHasPrice,
  documentNumber,
  type DocumentKind,
  type StockDocument,
  type StockDocumentInput,
  type StockVariantHit,
} from "@/modules/stock/types";

const TIME_ZONE = "Asia/Bishkek";
const quantityFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 });
const fq = (value: number) => quantityFormat.format(value);
const signed = (value: number, format: (value: number) => string = fq) =>
  value > 0 ? `+${format(value)}` : value < 0 ? `−${format(-value)}` : format(0);
const money = (value: number) => formatAmount(Math.round(value));
const round3 = (value: number) => Math.round(value * 1000) / 1000;

function dateTime(iso: string) {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TIME_ZONE,
  });
}

// ---------------------------------------------------------------------------
// Editor state: header fields and lines as the person typed them
// ---------------------------------------------------------------------------

type Header = {
  docDate: string;
  warehouseId: string;
  toWarehouseId: string;
  supplier: string;
  supplierDoc: string;
  reason: string;
  comment: string;
};

type EditorLine = {
  variantId: string;
  productId: string;
  productName: string;
  variantTitle: string;
  sku: string;
  /** Receipt: «по накладной»; count: the book quantity when counting started. */
  expected: string;
  quantity: string;
  defect: string;
  price: string;
  onHand: number | null;
  avgCost: number | null;
  postedCost: number | null;
  movedQuantity: number | null;
  /** A service of a sale or a return: shown with a tag, moves no stock. */
  isService?: boolean;
};

const asText = (value: number | null) => (value === null ? "" : String(value));

/** As many lines as the server takes in one document. */
const MAX_LINES = 2000;

function fromDocument(document: StockDocument): { header: Header; lines: EditorLine[] } {
  return {
    header: {
      docDate: document.docDate,
      warehouseId: document.warehouseId,
      toWarehouseId: document.toWarehouseId ?? "",
      supplier: document.supplier ?? "",
      supplierDoc: document.supplierDoc ?? "",
      reason: document.reason ?? "",
      comment: document.comment ?? "",
    },
    lines: document.lines.map((line) => ({
      variantId: line.variantId,
      productId: line.productId,
      isService: line.isService,
      productName: line.productName,
      variantTitle: line.variantTitle,
      sku: line.sku,
      expected: asText(line.expected),
      quantity: asText(line.quantity),
      defect: line.defect ? String(line.defect) : "",
      price: asText(line.price),
      onHand: line.onHand,
      avgCost: line.avgCost,
      postedCost: line.postedCost,
      movedQuantity: line.movedQuantity,
    })),
  };
}

const blank = (value: string) => value.trim() === "";
/** A field as a number: null when empty, NaN when it is not a valid quantity. */
function readQuantity(value: string): number | null {
  if (blank(value)) return null;
  return parseQuantity(value) ?? Number.NaN;
}
function readPrice(value: string): number | null {
  if (blank(value)) return null;
  return parseMoney(value) ?? Number.NaN;
}
const bad = (value: number | null) => value !== null && Number.isNaN(value);
const num = (value: number | null) => (value === null || Number.isNaN(value) ? 0 : value);

/** Goods leave the point with these documents: there must be enough. */
const OUTGOING: DocumentKind[] = ["writeoff", "transfer", "supplier_return", "sale"];

const QUANTITY_LABEL: Record<DocumentKind, string> = {
  receipt: "Принято",
  posting: "Количество",
  writeoff: "Списать",
  transfer: "Переместить",
  count: "Факт",
  customer_return: "Вернули",
  supplier_return: "Вернуть",
  sale: "Продано",
};

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export function DocumentEditor({ data }: { data: StockDocumentPageData }) {
  const router = useRouter();
  const { canEdit, canPost, canCancel, canSeeCost, currency } = data;
  const doc = data.document;
  const kind = doc.kind;
  const draft = doc.status === "draft";

  const [source, setSource] = useState(data);
  const [state, setState] = useState(() => fromDocument(doc));
  const [dirty, setDirty] = useState(false);
  // A fresh copy from the server (after saving or posting) replaces what is on the screen.
  if (source !== data) {
    setSource(data);
    setState(fromDocument(data.document));
    setDirty(false);
  }
  const { header, lines } = state;

  const [flash, setFlash] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [dialog, setDialog] = useState<null | "post" | "cancel" | "delete" | "file" | "pay">(null);
  const [uncounted, setUncounted] = useState<"keep" | "zero">("keep");
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  useEffect(() => {
    if (flash) window.document.getElementById(`line-${flash}`)?.scrollIntoView({ block: "nearest" });
  }, [flash, lines.length]);

  const pointName = (id: string) => data.warehouses.find((point) => point.id === id)?.name ?? "—";
  const points = data.warehouses.filter(
    (point) => !point.archivedAt || point.id === header.warehouseId || point.id === header.toWarehouseId,
  );

  function setHeader(patch: Partial<Header>) {
    setState((current) => ({ ...current, header: { ...current.header, ...patch } }));
    setDirty(true);
  }

  function setLine(variantId: string, patch: Partial<EditorLine>) {
    setState((current) => ({
      ...current,
      lines: current.lines.map((line) => (line.variantId === variantId ? { ...line, ...patch } : line)),
    }));
    setDirty(true);
  }

  function removeLine(variantId: string) {
    setState((current) => ({ ...current, lines: current.lines.filter((line) => line.variantId !== variantId) }));
    setDirty(true);
  }

  /** A new line for a found variant (the receipt price starts at the average cost). */
  function lineFromHit(hit: StockVariantHit): EditorLine {
    return {
      variantId: hit.variantId,
      productId: hit.productId,
      productName: hit.productName,
      variantTitle: hit.variantTitle,
      sku: hit.sku,
      expected: kind === "count" ? String(hit.onHand) : "",
      quantity: "1",
      defect: "",
      price: documentHasPrice(kind) && hit.avgCost !== null ? String(Math.round(hit.avgCost * 100) / 100) : "",
      onHand: hit.onHand,
      avgCost: hit.avgCost,
      postedCost: null,
      movedQuantity: null,
    };
  }

  /** «Строки из Excel»: the invoice quantity goes to «По накладной», and to «Принято» unless it will be scanned. */
  function addFileLines(rows: FileLine[], countLater: boolean): string | null {
    const next = [...lines];
    const at = new Map(next.map((line, index) => [line.variantId, index]));
    let added = 0;
    let updated = 0;
    for (const row of rows) {
      const price = canSeeCost && row.price !== null ? String(row.price) : null;
      const index = at.get(row.hit.variantId);
      if (index === undefined) {
        at.set(row.hit.variantId, next.length);
        const line = lineFromHit(row.hit);
        next.push({ ...line, expected: String(row.quantity), quantity: countLater ? "0" : String(row.quantity), price: price ?? line.price });
        added += 1;
        continue;
      }
      const line = next[index];
      next[index] = {
        ...line,
        expected: String(round3(num(readQuantity(line.expected)) + row.quantity)),
        quantity: countLater ? (blank(line.quantity) ? "0" : line.quantity) : String(round3(num(readQuantity(line.quantity)) + row.quantity)),
        price: price ?? line.price,
      };
      updated += 1;
    }
    if (next.length > MAX_LINES) return `В документе может быть не больше ${MAX_LINES} строк, а получится ${next.length}. Разделите файл на две приёмки.`;
    setState((current) => ({ ...current, lines: next }));
    setDirty(true);
    setFlash(null);
    setDialog(null);
    setNotice({
      tone: "ok",
      text: `Из файла: новых строк ${added}${updated ? `, к уже добавленным прибавлено ${updated}` : ""}. Проверьте и сохраните черновик.`,
    });
    return null;
  }

  /** A scan or a pick from the list: the line gets +1, a new item is added at the end. */
  function addHit(hit: StockVariantHit) {
    setState((current) => {
      const index = current.lines.findIndex((line) => line.variantId === hit.variantId);
      if (index >= 0) {
        const next = [...current.lines];
        const line = next[index];
        next[index] = { ...line, quantity: String(round3(num(readQuantity(line.quantity)) + 1)) };
        return { ...current, lines: next };
      }
      return { ...current, lines: [...current.lines, lineFromHit(hit)] };
    });
    setFlash(hit.variantId);
    setDirty(true);
    setNotice(null);
  }

  function buildInput(): StockDocumentInput {
    return {
      docDate: header.docDate,
      warehouseId: header.warehouseId,
      toWarehouseId: kind === "transfer" ? header.toWarehouseId || null : null,
      supplier: header.supplier,
      supplierDoc: header.supplierDoc,
      reason: header.reason,
      comment: header.comment,
      lines: lines.map((line) => ({
        variantId: line.variantId,
        expected: line.expected,
        quantity: line.quantity,
        defect: line.defect,
        price: canSeeCost ? line.price : null,
      })),
    };
  }

  function fail(text: string) {
    setNotice({ tone: "error", text });
    setDialog(null);
  }

  function save() {
    startTransition(async () => {
      const result = await saveStockDocument(doc.id, buildInput());
      if (!result.ok) return fail(result.error);
      setNotice({ tone: "ok", text: "Черновик сохранён. Остатки он не меняет, пока документ не проведён." });
      router.refresh();
    });
  }

  function post() {
    startTransition(async () => {
      const result = await postStockDocument(doc.id, {
        uncounted: kind === "count" ? uncounted : undefined,
        input: canEdit ? buildInput() : null,
      });
      if (!result.ok) return fail(result.error);
      setDialog(null);
      setFlash(null);
      setNotice({ tone: "ok", text: `${result.data.number} проведён — остатки обновлены.` });
      router.refresh();
    });
  }

  function cancel() {
    startTransition(async () => {
      const result = await cancelStockDocument(doc.id);
      if (!result.ok) return fail(result.error);
      setDialog(null);
      setNotice({ tone: "ok", text: "Документ отменён — остатки вернулись как были до проведения." });
      router.refresh();
    });
  }

  function remove() {
    startTransition(async () => {
      const result = await deleteStockDocument(doc.id);
      if (!result.ok) return fail(result.error);
      setDirty(false);
      router.push("/dashboard/stock/documents");
      router.refresh();
    });
  }

  /** The count sheet or the receipt act: a page of its own that reads the saved document. */
  function openForm(form: "sheet" | "act") {
    const href = `/print/stock/${doc.id}/${form}`;
    if (!dirty || !canEdit) return router.push(href);
    startTransition(async () => {
      const saved = await saveStockDocument(doc.id, buildInput());
      if (!saved.ok) return fail(saved.error);
      setDirty(false);
      router.push(href);
    });
  }

  function addPointGoods() {
    startTransition(async () => {
      if (dirty) {
        const saved = await saveStockDocument(doc.id, buildInput());
        if (!saved.ok) return fail(saved.error);
      }
      const result = await addCountScope(doc.id, {});
      if (!result.ok) return fail(result.error);
      setNotice({
        tone: "ok",
        text: result.data.added ? `Добавлено позиций: ${result.data.added}.` : "Все товары с остатком на точке уже в списке.",
      });
      router.refresh();
    });
  }

  // --- numbers for the footer and the posting dialog -------------------------
  const totals = computeTotals(kind, lines, draft);
  const notCounted = kind === "count" ? lines.filter((line) => blank(line.quantity)) : [];
  const receiptGaps = kind === "receipt" && (totals.shortLines > 0 || totals.extraLines > 0 || totals.defect > 0 || totals.notInInvoice > 0);

  const title = `${DOCUMENT_KINDS[kind].label} ${documentNumber(kind, doc.number)}`;
  const badge =
    kind === "count" && draft ? (
      <span className="rounded-md bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-700">Идёт подсчёт</span>
    ) : (
      <>
        <StatusBadge status={doc.status} />
        {data.payment ? <PaymentBadge payment={data.payment} /> : null}
      </>
    );

  const canFile = kind === "receipt" && canEdit;
  const canSheet = kind === "count" && lines.length > 0;
  const payable = Boolean(data.payment && data.payment.unpaid > 0 && data.canPay && doc.supplierId);
  // A phone keeps the header to the title: the main actions are in the bar at the bottom of the screen
  // (phoneBar), the rest in «⋯». From 640 px all of them are buttons in the header, as before.
  const inHeader = "hidden sm:inline-flex";
  const actions = (
    <>
      {canFile ? (
        <Button variant="outline" className={inHeader} onClick={() => setDialog("file")} disabled={busy}>
          <FileSpreadsheet />
          Строки из Excel
        </Button>
      ) : null}
      {receiptGaps ? (
        <Button variant="outline" className={inHeader} onClick={() => openForm("act")} disabled={busy} title="Недостача, лишнее и брак — на печать или в Excel">
          <FileText />
          Акт для поставщика
        </Button>
      ) : null}
      {canSheet ? (
        <Button variant="outline" className={inHeader} onClick={() => openForm("sheet")} disabled={busy} title="Список на бумаге: что считать, место для факта">
          <Printer />
          Лист для подсчёта
        </Button>
      ) : null}
      {canEdit ? (
        <Button variant="outline" className={inHeader} onClick={save} disabled={busy || !dirty}>
          {busy ? <Loader2 className="animate-spin" /> : <Save />}
          Сохранить
        </Button>
      ) : null}
      {canPost ? (
        <Button className={inHeader} onClick={() => setDialog("post")} disabled={busy}>
          <Check />
          Провести
        </Button>
      ) : null}
      {payable ? (
        <Button className={inHeader} onClick={() => setDialog("pay")} disabled={busy}>
          <Wallet />
          Оплатить
        </Button>
      ) : null}
      {canCancel ? (
        <Button variant="outline" className={inHeader} onClick={() => setDialog("cancel")} disabled={busy}>
          <Undo2 />
          Отменить документ
        </Button>
      ) : doc.status === "posted" && (doc.source === "pos" || doc.source === "order") ? (
        <span className="max-w-xs text-xs text-muted-foreground">
          Создан {doc.source === "pos" ? "кассой" : "заказом"} — не отменяется. Товар возвращают возвратом в {doc.source === "pos" ? "чеке" : "заказе"}.
        </span>
      ) : null}
      {canEdit || receiptGaps || canSheet || canCancel ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* Without the right to edit the menu holds only what a phone moved here. */}
            <Button variant="outline" size="icon" aria-label="Ещё действия" disabled={busy} className={canEdit ? undefined : "sm:hidden"}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {canFile ? (
              <DropdownMenuItem className="sm:hidden" onSelect={() => setDialog("file")}>
                <FileSpreadsheet className="size-4" />
                Строки из Excel
              </DropdownMenuItem>
            ) : null}
            {receiptGaps ? (
              <DropdownMenuItem className="sm:hidden" onSelect={() => openForm("act")}>
                <FileText className="size-4" />
                Акт для поставщика
              </DropdownMenuItem>
            ) : null}
            {canSheet ? (
              <DropdownMenuItem className="sm:hidden" onSelect={() => openForm("sheet")}>
                <Printer className="size-4" />
                Лист для подсчёта
              </DropdownMenuItem>
            ) : null}
            {canCancel ? (
              <DropdownMenuItem className="sm:hidden" onSelect={() => setDialog("cancel")}>
                <Undo2 className="size-4" />
                Отменить документ
              </DropdownMenuItem>
            ) : null}
            {kind === "count" && canEdit ? (
              <DropdownMenuItem onSelect={addPointGoods}>
                <PackagePlus className="size-4" />
                Добавить все товары точки
              </DropdownMenuItem>
            ) : null}
            {canEdit ? (
              <DropdownMenuItem onSelect={() => setDialog("delete")} className="text-red-600 focus:text-red-700">
                <Trash2 className="size-4" />
                Удалить черновик
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
  const phoneBar =
    canEdit || canPost || payable ? (
      <div className="flex w-full gap-2 rounded-xl border bg-white p-2 shadow-lg sm:hidden">
        {canEdit ? (
          <Button variant="outline" className="flex-1" onClick={save} disabled={busy || !dirty}>
            {busy ? <Loader2 className="animate-spin" /> : <Save />}
            Сохранить
          </Button>
        ) : null}
        {canPost ? (
          <Button className="flex-1" onClick={() => setDialog("post")} disabled={busy}>
            <Check />
            Провести
          </Button>
        ) : null}
        {payable ? (
          <Button className="flex-1" onClick={() => setDialog("pay")} disabled={busy}>
            <Wallet />
            Оплатить
          </Button>
        ) : null}
      </div>
    ) : null;
  const countBar = kind === "count" && draft && lines.length > 0;

  const source_ = DOCUMENT_SOURCE_LABELS[doc.source];
  const history = [
    `Создал ${doc.createdByName} · ${dateTime(doc.createdAt)}${source_ ? ` · ${source_}` : ""}`,
    doc.postedAt ? `Провёл ${doc.postedByName ?? "—"} · ${dateTime(doc.postedAt)}` : null,
    doc.cancelledAt ? `Отменил ${doc.cancelledByName ?? "—"} · ${dateTime(doc.cancelledAt)}` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-3 pb-20">
      <PageHeader
        title={title}
        badge={badge}
        back={{ href: "/dashboard/stock/documents", label: "Документы" }}
        description={DOCUMENT_KINDS[kind].hint}
        action={actions}
      />
      <p className="-mt-2 text-xs text-muted-foreground">{history.join("   ·   ")}</p>

      {notice ? (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm",
            notice.tone === "error" ? "border-red-100 bg-red-50 text-red-700" : "border-emerald-100 bg-emerald-50 text-emerald-800",
          )}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Закрыть" className="opacity-60 hover:opacity-100">
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      <Card className="overflow-hidden">
        <HeaderFields
          kind={kind}
          header={header}
          editable={canEdit}
          points={points}
          onlyPointId={data.ownPoint?.only ? data.ownPoint.warehouseId : null}
          pointName={pointName}
          onChange={setHeader}
          countStartedAt={doc.countStartedAt}
          supplierNames={data.suppliers}
          supplierHref={data.canSeeSuppliers && doc.supplierId ? `/dashboard/suppliers/${doc.supplierId}` : null}
        />
        {canEdit ? (
          <div className="px-4 pb-4">
            <ScanBox
              warehouseId={header.warehouseId}
              onPick={addHit}
              disabled={busy}
              placeholder={
                kind === "count"
                  ? "Сканируйте товар — факт +1, или найдите по названию, артикулу"
                  : "Сканируйте штрих-код или введите название, артикул"
              }
              shortPlaceholder="Штрих-код, название или артикул"
              hint={`скан = +1 в «${QUANTITY_LABEL[kind]}»`}
            />
          </div>
        ) : null}

        {kind === "receipt" ? (
          <ReceiptLines lines={lines} editable={canEdit} draft={draft} canSeeCost={canSeeCost} flash={flash} onChange={setLine} onRemove={removeLine} />
        ) : kind === "count" ? (
          <CountLines
            lines={lines}
            editable={canEdit}
            draft={draft}
            canSeeCost={canSeeCost}
            flash={flash}
            countStartedAt={doc.countStartedAt}
            onChange={setLine}
            onRemove={removeLine}
          />
        ) : (
          <SimpleLines
            kind={kind}
            lines={lines}
            editable={canEdit}
            draft={draft}
            canSeeCost={canSeeCost}
            flash={flash}
            pointName={pointName(header.warehouseId)}
            onChange={setLine}
            onRemove={removeLine}
          />
        )}

        <Totals kind={kind} totals={totals} canSeeCost={canSeeCost} currency={currency} draft={draft} pointName={pointName(header.warehouseId)} />
      </Card>

      <Notes kind={kind} totals={totals} draft={draft} canEdit={canEdit} canSeeCost={canSeeCost} notCounted={notCounted.length} />

      {/* Stays at the bottom of the screen while the lines scroll: the count totals and, on a phone, the main actions. */}
      {countBar || phoneBar ? (
        <div className={cn("sticky bottom-3 z-20 flex flex-col items-center gap-2 sm:bottom-4", !countBar && "sm:hidden")}>
          {countBar ? (
            <CountBar totals={totals} canSeeCost={canSeeCost} currency={currency} lines={lines.length} notCounted={notCounted.length} />
          ) : null}
          {phoneBar}
        </div>
      ) : null}

      {dialog === "post" ? (
        <ConfirmDialog
          title={`Провести документ ${documentNumber(kind, doc.number)}?`}
          confirmLabel="Провести"
          busy={busy}
          onConfirm={post}
          onClose={() => setDialog(null)}
        >
          <p>{postSummary(kind, totals, header, pointName)}</p>
          {kind === "count" && notCounted.length > 0 ? (
            <div className="space-y-2">
              <p className="font-medium">
                Не посчитано позиций: {notCounted.length}. Что с ними сделать?
              </p>
              {(
                [
                  ["keep", "Оставить как есть", "остаток этих позиций не изменится"],
                  [
                    "zero",
                    "Считать нулём",
                    `не найденное спишется: ${fq(notCounted.reduce((sum, line) => sum + (line.onHand ?? 0), 0))} шт`,
                  ],
                ] as const
              ).map(([value, label, text]) => (
                <label
                  key={value}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3",
                    uncounted === value && "border-primary/40 bg-primary/5",
                  )}
                >
                  <input
                    type="radio"
                    name="uncounted"
                    className="mt-1 accent-[hsl(var(--primary))]"
                    checked={uncounted === value}
                    onChange={() => setUncounted(value)}
                  />
                  <span>
                    {label}
                    <span className="block text-xs text-muted-foreground">{text}</span>
                  </span>
                </label>
              ))}
            </div>
          ) : null}
          <p className="text-muted-foreground">
            Проведённый документ не правится. Ошибку исправляют отменой — остатки вернутся как были.
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog === "cancel" ? (
        <ConfirmDialog title={`Отменить документ ${documentNumber(kind, doc.number)}?`} confirmLabel="Отменить документ" danger busy={busy} onConfirm={cancel} onClose={() => setDialog(null)}>
          <p>
            Остатки вернутся как были до проведения — обратными движениями. Документ останется в истории со статусом
            «Отменён».
          </p>
          {kind === "receipt" || kind === "posting" || kind === "customer_return" ? (
            <p className="text-muted-foreground">Если часть товара уже продана или перемещена, отменить не получится.</p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      {dialog === "pay" && doc.supplierId ? (
        <SupplierPayDialog
          supplierId={doc.supplierId}
          documentId={doc.id}
          currency={currency}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setNotice({ tone: "ok", text });
            router.refresh();
          }}
        />
      ) : null}
      {dialog === "file" ? (
        <ReceiptFileDialog warehouseId={header.warehouseId} canSeeCost={canSeeCost} onAdd={addFileLines} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "delete" ? (
        <ConfirmDialog title="Удалить черновик?" confirmLabel="Удалить" danger busy={busy} onConfirm={remove} onClose={() => setDialog(null)}>
          <p>
            {title} удалится вместе со строками ({lines.length}). Остатки черновик не менял — на складе ничего не изменится.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Header fields
// ---------------------------------------------------------------------------

/** A posted receipt: paid, unpaid and when, overdue. */
function PaymentBadge({ payment }: { payment: NonNullable<StockDocumentPageData["payment"]> }) {
  if (payment.unpaid <= 0) {
    return <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Оплачено</span>;
  }
  const due = payment.dueOn ? payment.dueOn.split("-").reverse().slice(0, 2).join(".") : null;
  const part = payment.unpaid < payment.amount ? `не оплачено ${formatAmount(payment.unpaid)}` : "не оплачено";
  return (
    <span
      className={cn(
        "rounded-md px-2 py-0.5 text-xs font-semibold",
        payment.overdue ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700",
      )}
    >
      {payment.overdue ? `Просрочено · ${part}` : `${part.charAt(0).toUpperCase()}${part.slice(1)}${due ? ` · до ${due}` : ""}`}
    </span>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function ReadValue({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-10 items-center text-sm font-medium">{children || <span className="text-slate-300">—</span>}</div>;
}

function HeaderFields({
  kind,
  header,
  editable,
  points,
  onlyPointId,
  pointName,
  onChange,
  countStartedAt,
  supplierNames,
  supplierHref,
}: {
  kind: DocumentKind;
  header: Header;
  editable: boolean;
  points: StockDocumentPageData["warehouses"];
  /** «Только своя точка»: the document stays at this point («Куда» of a transfer is any). */
  onlyPointId: string | null;
  pointName: (id: string) => string;
  onChange: (patch: Partial<Header>) => void;
  countStartedAt: string | null;
  /** Suppliers to pick from; a new name becomes a supplier when the document is posted. */
  supplierNames: string[];
  /** The supplier card of a posted document. */
  supplierHref: string | null;
}) {
  // Phone: two fields per row; a long one, or the odd one of three, takes the whole row.
  const wide = "col-span-2 sm:col-span-1";
  const pointSelect = (key: "warehouseId" | "toWarehouseId", label: string) => (
    <Field label={label} key={key}>
      {editable ? (
        <select
          className={cn(selectClassName, "max-sm:pr-2")}
          value={header[key]}
          onChange={(event) => onChange({ [key]: event.target.value })}
          aria-label={label}
        >
          {key === "toWarehouseId" && !header.toWarehouseId ? <option value="">Выберите точку</option> : null}
          {points.map((point) => (
            <option
              key={point.id}
              value={point.id}
              disabled={Boolean(point.archivedAt) || (key === "warehouseId" && onlyPointId !== null && point.id !== onlyPointId)}
            >
              {point.name}
              {point.archivedAt ? " (в архиве)" : ""}
            </option>
          ))}
        </select>
      ) : (
        <ReadValue>{pointName(header[key])}</ReadValue>
      )}
    </Field>
  );
  const text = (key: "supplier" | "supplierDoc" | "reason" | "comment", label: string, placeholder: string, extra?: { list?: string; className?: string }) => (
    <Field label={label} key={key} className={extra?.className}>
      {editable ? (
        <Input value={header[key]} onChange={(event) => onChange({ [key]: event.target.value })} placeholder={placeholder} list={extra?.list} aria-label={label} />
      ) : (
        <ReadValue>{header[key]}</ReadValue>
      )}
    </Field>
  );
  const supplierField = (placeholder: string) => (
    <Field label="Поставщик" key="supplier" className={wide}>
      {editable ? (
        <Input
          value={header.supplier}
          onChange={(event) => onChange({ supplier: event.target.value })}
          placeholder={placeholder}
          list="supplier-names"
          aria-label="Поставщик"
        />
      ) : supplierHref && header.supplier ? (
        <ReadValue>
          <Link href={supplierHref} className="text-primary hover:underline">
            {header.supplier}
          </Link>
        </ReadValue>
      ) : (
        <ReadValue>{header.supplier}</ReadValue>
      )}
    </Field>
  );
  const date = (className?: string) => (
    <Field label="Дата" key="date" className={className}>
      {editable ? (
        <Input type="date" value={header.docDate} onChange={(event) => onChange({ docDate: event.target.value })} aria-label="Дата" />
      ) : (
        <ReadValue>{header.docDate.split("-").reverse().join(".")}</ReadValue>
      )}
    </Field>
  );

  let fields: React.ReactNode[];
  switch (kind) {
    case "receipt":
      fields = [
        supplierField("Выберите или впишите"),
        pointSelect("warehouseId", "На точку"),
        date(),
        text("supplierDoc", "Накладная поставщика", "№ и дата", { className: wide }),
      ];
      break;
    case "writeoff":
      fields = [
        pointSelect("warehouseId", "С точки"),
        date(),
        text("reason", "Причина", "Брак, порча, потеря…", { list: "writeoff-reasons", className: "col-span-2" }),
      ];
      break;
    case "transfer":
      fields = [pointSelect("warehouseId", "Откуда"), pointSelect("toWarehouseId", "Куда"), date(wide)];
      break;
    case "count":
      fields = [
        pointSelect("warehouseId", "Где считаем"),
        date(),
        <Field label="Учёт зафиксирован" key="started" className={wide}>
          <ReadValue>{countStartedAt ? dateTime(countStartedAt) : "—"}</ReadValue>
        </Field>,
      ];
      break;
    case "customer_return":
      fields = [pointSelect("warehouseId", "На точку"), date(), text("reason", "Основание", "Номер заказа, причина возврата", { className: "col-span-2" })];
      break;
    case "supplier_return":
      fields = [
        supplierField("Кому возвращаем"),
        pointSelect("warehouseId", "С точки"),
        date(),
        text("reason", "Основание", "Брак, пересорт…", { className: wide }),
      ];
      break;
    default:
      fields = [pointSelect("warehouseId", "Точка"), date()];
  }

  return (
    <div className="grid grid-cols-2 gap-3 p-4 lg:grid-cols-4">
      {fields}
      {text("comment", "Комментарий", "Необязательно", { className: "col-span-2 lg:col-span-4" })}
      {editable && (kind === "receipt" || kind === "supplier_return") ? (
        <datalist id="supplier-names">
          {supplierNames.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
      {kind === "writeoff" ? (
        <datalist id="writeoff-reasons">
          {WRITE_OFF_REASONS.map((reason) => (
            <option key={reason} value={reason} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

type LinesProps = {
  lines: EditorLine[];
  editable: boolean;
  draft: boolean;
  canSeeCost: boolean;
  flash: string | null;
  onChange: (variantId: string, patch: Partial<EditorLine>) => void;
  onRemove: (variantId: string) => void;
};

function NumberField({
  value,
  onChange,
  invalid,
  label,
  placeholder,
  wide,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  label: string;
  placeholder?: string;
  wide?: boolean;
  /** Another width, e.g. for the fields a phone shows under the line. */
  className?: string;
}) {
  return (
    <input
      inputMode="decimal"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onFocus={(event) => event.target.select()}
      placeholder={placeholder}
      aria-label={label}
      aria-invalid={invalid || undefined}
      className={cn(
        "h-9 rounded-md border border-input bg-white px-2 text-right text-sm tabular-nums outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20",
        wide ? "w-24" : "w-20",
        invalid && "border-red-400 bg-red-50",
        className,
      )}
    />
  );
}

/** Phone: a field of the line with its name above it — the table itself shows only the item and the main quantity. */
function PhoneField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block truncate text-[11px] text-muted-foreground">{label}</span>
      <span className="block text-sm tabular-nums">{children}</span>
    </label>
  );
}

function ProductCell({
  line,
  row,
  fresh,
  linked,
  children,
}: {
  line: EditorLine;
  /** The number of the line. Errors name lines by it («Строка 17: …»), and its own column shows only from 1280 px. */
  row?: number;
  fresh: boolean;
  linked: boolean;
  /** Under the name: what the hidden columns of a narrow window would show. */
  children?: React.ReactNode;
}) {
  const name = (
    <>
      {row ? <span className="tabular-nums text-muted-foreground xl:hidden">{row}. </span> : null}
      {line.productName}
      {line.variantTitle ? <span className="text-muted-foreground"> · {line.variantTitle}</span> : null}
      {line.isService ? (
        <span className="ml-1.5 whitespace-nowrap rounded bg-violet-50 px-1 text-[11px] font-medium text-violet-700">услуга · остаток не меняет</span>
      ) : null}
    </>
  );
  return (
    <td className="px-3 py-2 md:min-w-40 2xl:min-w-56">
      {linked ? (
        <Link href={`/dashboard/products/${line.productId}/edit?tab=stock`} className="block hover:text-primary">
          {name}
        </Link>
      ) : (
        <span className="block">{name}</span>
      )}
      <span className="block font-mono text-xs text-muted-foreground">
        {line.sku}
        {fresh ? <span className="font-sans text-emerald-700"> · только что добавлен</span> : null}
      </span>
      {children}
    </td>
  );
}

function RemoveCell({ onRemove, label }: { onRemove: () => void; label: string }) {
  return (
    <td className="w-10 px-2 py-2 text-right max-md:px-1">
      <button type="button" onClick={onRemove} aria-label={label} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 max-md:p-2.5">
        <X className="size-4" />
      </button>
    </td>
  );
}

function EmptyLines({ editable, colSpan }: { editable: boolean; colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-10 text-center text-sm text-muted-foreground">
        {editable ? "Пока пусто. Сканируйте товар или найдите его по названию, артикулу — строка добавится." : "Строк нет."}
      </td>
    </tr>
  );
}

// Number columns are tighter below 1280 px: a tablet then shows the whole line without scrolling sideways.
// «Товар» takes the spare width there (md:max-xl:w-full on its header), so a name is not squeezed into three lines.
const th = "px-2 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground xl:px-3";
const cell = "px-2 py-2 xl:px-3";
const dash = <span className="text-slate-300">—</span>;

function Tag({ tone, children }: { tone: "amber" | "blue" | "red" | "green"; children: React.ReactNode }) {
  const tones = {
    amber: "bg-amber-50 text-amber-700",
    blue: "bg-blue-50 text-blue-700",
    red: "bg-red-50 text-red-700",
    green: "bg-emerald-50 text-emerald-700",
  };
  return <span className={cn("inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold", tones[tone])}>{children}</span>;
}

function receiptTags(line: EditorLine) {
  const expected = readQuantity(line.expected);
  const quantity = num(readQuantity(line.quantity));
  const defect = num(readQuantity(line.defect));
  const tags: Array<{ tone: "amber" | "blue" | "red" | "green"; text: string }> = [];
  if (expected === null || Number.isNaN(expected)) {
    if (quantity > 0) tags.push({ tone: "green", text: "Нет в накладной" });
  } else if (quantity < expected) tags.push({ tone: "amber", text: `Недостача ${fq(round3(expected - quantity))}` });
  else if (quantity > expected) tags.push({ tone: "blue", text: `Лишнее ${fq(round3(quantity - expected))}` });
  if (defect > 0) tags.push({ tone: "red", text: `Брак ${fq(defect)}` });
  return tags;
}

function ReceiptLines({ lines, editable, draft, canSeeCost, flash, onChange, onRemove }: LinesProps) {
  const columns = 6 + (canSeeCost ? 2 : 0) + (editable ? 1 : 0);
  return (
    <div className="overflow-x-auto border-t">
      {/*
        One table for every width. Below 768 px a line is the item, «Принято» and the cross, with its other fields
        in a second row under it. From 768 px the fields are columns; the discrepancy tags stay under the name
        until 1024 px, and the line number comes at 1280 px.
      */}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-slate-50 text-left">
            <th className={cn(th, "hidden w-10 xl:table-cell")}>#</th>
            <th className={cn(th, "px-3 md:max-xl:w-full")}>Товар</th>
            <th className={cn(th, "hidden text-right md:table-cell")}>По накладной</th>
            <th className={cn(th, "text-right")}>Принято</th>
            <th className={cn(th, "hidden text-right md:table-cell")}>Из них брак</th>
            <th className={cn(th, "hidden lg:table-cell")}>Расхождение</th>
            {canSeeCost ? <th className={cn(th, "hidden text-right md:table-cell")}>Цена закупки</th> : null}
            {canSeeCost ? <th className={cn(th, "hidden text-right md:table-cell")}>Сумма</th> : null}
            {editable ? <th className="w-10" /> : null}
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 ? <EmptyLines editable={editable} colSpan={columns} /> : null}
          {lines.map((line, index) => {
            const quantity = readQuantity(line.quantity);
            const defect = readQuantity(line.defect);
            const expected = readQuantity(line.expected);
            const price = readPrice(line.price);
            const tags = receiptTags(line);
            const fresh = draft && flash === line.variantId;
            const good = num(quantity) - num(defect);
            const last = index === lines.length - 1;
            const tagList = tags.map((tag) => (
              <Tag key={tag.text} tone={tag.tone}>
                {tag.text}
              </Tag>
            ));
            // The same field is a table cell from 768 px and sits under the line on a phone.
            const expectedField = (className?: string) =>
              editable ? (
                <NumberField
                  value={line.expected}
                  onChange={(value) => onChange(line.variantId, { expected: value })}
                  invalid={bad(expected)}
                  label="По накладной"
                  placeholder="—"
                  className={className}
                />
              ) : expected === null ? (
                dash
              ) : (
                fq(num(expected))
              );
            const defectField = (className?: string) =>
              editable ? (
                <NumberField
                  value={line.defect}
                  onChange={(value) => onChange(line.variantId, { defect: value })}
                  invalid={bad(defect) || num(defect) > num(quantity)}
                  label="Брак"
                  placeholder="—"
                  className={className}
                />
              ) : num(defect) > 0 ? (
                fq(num(defect))
              ) : (
                dash
              );
            const priceField = (className?: string) =>
              editable ? (
                <NumberField
                  value={line.price}
                  onChange={(value) => onChange(line.variantId, { price: value })}
                  invalid={bad(price)}
                  label="Цена закупки"
                  placeholder="нет"
                  wide
                  className={className}
                />
              ) : price === null ? (
                dash
              ) : (
                formatAmount(num(price))
              );
            const amount = price === null || Number.isNaN(price) ? dash : money(good * price);
            return (
              <Fragment key={line.variantId}>
                <tr id={`line-${line.variantId}`} className={cn(!last && "md:border-b", fresh && "bg-emerald-50/60")}>
                  <td className={cn(cell, "hidden text-muted-foreground xl:table-cell")}>{index + 1}</td>
                  <ProductCell line={line} row={index + 1} fresh={fresh} linked={!editable}>
                    {tags.length > 0 ? <span className="mt-1 hidden flex-wrap gap-1 md:flex lg:hidden">{tagList}</span> : null}
                  </ProductCell>
                  <td className={cn(cell, "hidden text-right tabular-nums md:table-cell")}>{expectedField()}</td>
                  <td className={cn(cell, "text-right tabular-nums")}>
                    {editable ? (
                      <NumberField value={line.quantity} onChange={(value) => onChange(line.variantId, { quantity: value })} invalid={bad(quantity)} label="Принято" />
                    ) : (
                      fq(num(quantity))
                    )}
                  </td>
                  <td className={cn(cell, "hidden text-right tabular-nums md:table-cell")}>{defectField()}</td>
                  <td className={cn(cell, "hidden lg:table-cell")}>
                    <div className="flex flex-wrap gap-1">{tags.length === 0 ? dash : tagList}</div>
                  </td>
                  {canSeeCost ? <td className={cn(cell, "hidden text-right tabular-nums md:table-cell")}>{priceField()}</td> : null}
                  {canSeeCost ? <td className={cn(cell, "hidden whitespace-nowrap text-right tabular-nums md:table-cell")}>{amount}</td> : null}
                  {editable ? <RemoveCell onRemove={() => onRemove(line.variantId)} label="Убрать строку" /> : null}
                </tr>
                <tr className={cn("md:hidden", !last && "border-b", fresh && "bg-emerald-50/60")}>
                  <td colSpan={3} className="px-3 pb-3">
                    <div className="grid grid-cols-3 gap-2">
                      <PhoneField label="По накладной">{expectedField("w-full")}</PhoneField>
                      <PhoneField label="Из них брак">{defectField("w-full")}</PhoneField>
                      {canSeeCost ? <PhoneField label="Цена закупки">{priceField("w-full")}</PhoneField> : null}
                    </div>
                    {tags.length > 0 || canSeeCost ? (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className="flex flex-wrap gap-1">{tagList}</span>
                        {canSeeCost ? (
                          <span className="whitespace-nowrap text-xs text-muted-foreground">
                            Сумма <b className="text-sm font-semibold tabular-nums text-foreground">{amount}</b>
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SimpleLines({
  kind,
  lines,
  editable,
  draft,
  canSeeCost,
  flash,
  pointName,
  onChange,
  onRemove,
}: LinesProps & { kind: DocumentKind; pointName: string }) {
  const outgoing = OUTGOING.includes(kind);
  const showOnHand = draft;
  const withPrice = documentHasPrice(kind);
  const showCost = canSeeCost;
  // Phone: a price that can be typed needs a row of its own; the other numbers fit under the name.
  const priceRow = showCost && withPrice;
  const columns = 3 + (showOnHand ? 1 : 0) + (showCost ? (withPrice ? 2 : 1) : 0) + (editable ? 1 : 0);
  return (
    <div className="overflow-x-auto border-t">
      {/* Below 768 px: the item, the quantity and the cross; the stock at the point and the cost go under the name. */}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-slate-50 text-left">
            <th className={cn(th, "hidden w-10 xl:table-cell")}>#</th>
            <th className={cn(th, "px-3 md:max-xl:w-full")}>Товар</th>
            {showOnHand ? <th className={cn(th, "hidden text-right md:table-cell")}>На «{pointName}»</th> : null}
            <th className={cn(th, "text-right")}>{QUANTITY_LABEL[kind]}</th>
            {showCost && withPrice ? <th className={cn(th, "hidden text-right md:table-cell")}>Себестоимость, шт</th> : null}
            {showCost ? <th className={cn(th, "hidden text-right md:table-cell")}>{withPrice ? "Сумма" : "По себестоимости"}</th> : null}
            {editable ? <th className="w-10" /> : null}
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 ? <EmptyLines editable={editable} colSpan={columns} /> : null}
          {lines.map((line, index) => {
            const quantity = readQuantity(line.quantity);
            const price = readPrice(line.price);
            const fresh = draft && flash === line.variantId;
            const short = draft && outgoing && num(quantity) > (line.onHand ?? 0);
            const last = index === lines.length - 1;
            let amount: number | null;
            if (withPrice) amount = price === null || Number.isNaN(price) ? null : num(quantity) * price;
            else if (!draft) amount = line.postedCost === null || line.movedQuantity === null ? null : Math.abs(line.movedQuantity) * line.postedCost;
            else amount = line.avgCost === null ? null : num(quantity) * line.avgCost;
            const amountText = amount === null ? dash : money(amount);
            const lack = short ? fq(round3(num(quantity) - (line.onHand ?? 0))) : null;
            const priceField = (className?: string) =>
              editable ? (
                <NumberField
                  value={line.price}
                  onChange={(value) => onChange(line.variantId, { price: value })}
                  invalid={bad(price)}
                  label="Себестоимость"
                  placeholder="нет"
                  wide
                  className={className}
                />
              ) : price === null ? (
                dash
              ) : (
                formatAmount(num(price))
              );
            return (
              <Fragment key={line.variantId}>
                <tr
                  id={`line-${line.variantId}`}
                  className={cn(!last && (priceRow ? "md:border-b" : "border-b"), fresh && "bg-emerald-50/60")}
                >
                  <td className={cn(cell, "hidden text-muted-foreground xl:table-cell")}>{index + 1}</td>
                  <ProductCell line={line} row={index + 1} fresh={fresh} linked={!editable}>
                    {showOnHand || (showCost && !withPrice) ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground md:hidden">
                        {showOnHand ? (
                          <span className={cn(short && "font-semibold text-red-600")}>
                            на точке {fq(line.onHand ?? 0)}
                            {lack ? `, не хватает ${lack}` : ""}
                          </span>
                        ) : null}
                        {showOnHand && showCost && !withPrice ? " · " : null}
                        {showCost && !withPrice ? <>по себестоимости {amountText}</> : null}
                      </span>
                    ) : null}
                  </ProductCell>
                  {showOnHand ? (
                    <td className={cn(cell, "hidden text-right tabular-nums md:table-cell", short && "font-semibold text-red-600")}>
                      {fq(line.onHand ?? 0)}
                      {lack ? <span className="block text-xs font-normal">не хватает {lack}</span> : null}
                    </td>
                  ) : null}
                  <td className={cn(cell, "text-right tabular-nums")}>
                    {editable ? (
                      <NumberField value={line.quantity} onChange={(value) => onChange(line.variantId, { quantity: value })} invalid={bad(quantity) || short} label={QUANTITY_LABEL[kind]} />
                    ) : (
                      fq(num(quantity))
                    )}
                  </td>
                  {showCost && withPrice ? <td className={cn(cell, "hidden text-right tabular-nums md:table-cell")}>{priceField()}</td> : null}
                  {showCost ? <td className={cn(cell, "hidden whitespace-nowrap text-right tabular-nums md:table-cell")}>{amountText}</td> : null}
                  {editable ? <RemoveCell onRemove={() => onRemove(line.variantId)} label="Убрать строку" /> : null}
                </tr>
                {priceRow ? (
                  <tr className={cn("md:hidden", !last && "border-b", fresh && "bg-emerald-50/60")}>
                    <td colSpan={3} className="px-3 pb-3">
                      <div className="flex items-end justify-between gap-3">
                        <PhoneField label="Себестоимость, шт">{priceField("w-28")}</PhoneField>
                        <span className="whitespace-nowrap pb-2 text-xs text-muted-foreground">
                          Сумма <b className="text-sm font-semibold tabular-nums text-foreground">{amountText}</b>
                        </span>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type CountFilter = "all" | "diff" | "todo" | "swap";

/**
 * Пересорт: within one product one variant is short and another is over (−1 of one, +1 of another) —
 * likely the wrong variant was sold or put back. For each such line — the variants it pairs with.
 */
function regradePartners(rows: Array<{ line: EditorLine; row: { diff: number | null } }>): Map<string, string[]> {
  const byProduct = new Map<string, Array<{ line: EditorLine; diff: number }>>();
  for (const { line, row } of rows) {
    if (row.diff === null || row.diff === 0) continue;
    const list = byProduct.get(line.productId) ?? [];
    list.push({ line, diff: row.diff });
    byProduct.set(line.productId, list);
  }
  const partners = new Map<string, string[]>();
  for (const list of byProduct.values()) {
    const short = list.filter((item) => item.diff < 0);
    const over = list.filter((item) => item.diff > 0);
    if (short.length === 0 || over.length === 0) continue;
    const name = (item: { line: EditorLine }) => item.line.variantTitle || item.line.sku;
    for (const item of short) partners.set(item.line.variantId, over.map(name));
    for (const item of over) partners.set(item.line.variantId, short.map(name));
  }
  return partners;
}

/** Count line numbers: the book at the start, what changed since, what we expect now, the fact and the difference. */
function countRow(line: EditorLine, draft: boolean) {
  const book = readQuantity(line.expected);
  const fact = readQuantity(line.quantity);
  if (!draft) {
    // A counted line without a movement matched the stock exactly.
    const diff = line.movedQuantity ?? (fact === null ? null : 0);
    return {
      book: num(book),
      changed: null as number | null,
      expect: null as number | null,
      fact,
      diff,
      cost: diff === null || line.postedCost === null ? null : diff * line.postedCost,
    };
  }
  const expect = line.onHand ?? 0;
  const changed = book === null || Number.isNaN(book) ? null : round3(expect - book);
  const diff = fact === null || Number.isNaN(fact) ? null : round3(fact - expect);
  return { book: num(book), changed, expect, fact, diff, cost: diff === null || line.avgCost === null ? null : diff * line.avgCost };
}

function CountLines({ lines, editable, draft, canSeeCost, flash, onChange, onRemove, countStartedAt }: LinesProps & { countStartedAt: string | null }) {
  const [filter, setFilter] = useState<CountFilter>("all");
  const rows = lines.map((line) => ({ line, row: countRow(line, draft) }));
  const withDiff = rows.filter(({ row }) => row.diff !== null && row.diff !== 0);
  const todo = rows.filter(({ line }) => blank(line.quantity));
  const partners = regradePartners(rows);
  const swapped = rows.filter(({ line }) => partners.has(line.variantId));
  const shown = filter === "diff" ? withDiff : filter === "todo" ? todo : filter === "swap" ? swapped : rows;
  const counted = lines.length - todo.length;
  const startedAt = countStartedAt
    ? new Date(countStartedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE })
    : null;
  const columns = (draft ? 6 : 4) + (canSeeCost ? 1 : 0) + (editable ? 1 : 0) + (swapped.length > 0 ? 1 : 0);

  const tabs: Array<{ id: CountFilter; label: string; count: number }> = [
    { id: "all", label: "Все", count: rows.length },
    { id: "diff", label: "С разницей", count: withDiff.length },
    { id: "todo", label: "Не посчитано", count: todo.length },
    ...(swapped.length > 0 || filter === "swap" ? [{ id: "swap" as const, label: "Пересорт", count: swapped.length }] : []),
  ];

  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex flex-wrap gap-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm transition-colors",
                filter === tab.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {tab.label}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{tab.count}</span>
            </button>
          ))}
        </div>
        {lines.length > 0 ? (
          <div className="w-full text-sm sm:w-56">
            Посчитано <b>{counted}</b> из <b>{lines.length}</b>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-primary" style={{ width: `${(counted / lines.length) * 100}%` }} />
            </div>
          </div>
        ) : null}
      </div>
      <div className="overflow-x-auto border-t">
        {/*
          Below 768 px: the item, «Факт» and the cross; what we expect and the difference go under the name.
          «Учёт» and «Изменилось за подсчёт» of a running count are columns from 1024 px, the «пересорт» mark
          from 1400 px — before that they are lines under the name too.
        */}
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-slate-50 text-left">
              <th className={cn(th, "px-3 md:max-xl:w-full")}>Товар</th>
              <th className={cn(th, "hidden text-right", draft ? "lg:table-cell" : "md:table-cell")}>{startedAt ? `Учёт на ${startedAt}` : "Учёт"}</th>
              {draft ? <th className={cn(th, "hidden text-right lg:table-cell")}>Изменилось за подсчёт</th> : null}
              {draft ? <th className={cn(th, "hidden text-right md:table-cell")}>Ожидаем</th> : null}
              <th className={cn(th, "text-right")}>Факт</th>
              <th className={cn(th, "hidden text-right md:table-cell")}>Разница</th>
              {canSeeCost ? <th className={cn(th, "hidden text-right md:table-cell")}>В деньгах</th> : null}
              {swapped.length > 0 ? <th className={cn(th, "hidden w-44 min-[1400px]:table-cell")} /> : null}
              {editable ? <th className="w-10" /> : null}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? <EmptyLines editable={editable} colSpan={columns} /> : null}
            {lines.length > 0 && shown.length === 0 ? (
              <tr>
                <td colSpan={columns} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {filter === "todo" ? "Всё посчитано." : filter === "swap" ? "Пересорта нет." : "Разницы нет."}
                </td>
              </tr>
            ) : null}
            {shown.map(({ line, row }) => {
              const fresh = draft && flash === line.variantId;
              const tone = (value: number | null) =>
                value === null || value === 0 ? "" : value < 0 ? "text-red-600" : "text-emerald-600";
              const swapTag = partners.has(line.variantId) ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700"
                  title="Пересорт: по одному варианту не хватает, по другому лишнее. Проверьте, не перепутали ли вариант при продаже или раскладке."
                >
                  <Link2 className="size-3 shrink-0" />
                  пересорт с {partners.get(line.variantId)?.join(", ")}
                </span>
              ) : null;
              return (
                <tr key={line.variantId} id={`line-${line.variantId}`} className={cn("border-b last:border-b-0", fresh && "bg-emerald-50/60")}>
                  <ProductCell line={line} fresh={fresh} linked={!editable}>
                    <span className="mt-0.5 block text-xs text-muted-foreground md:hidden">
                      {draft ? `ожидаем ${fq(row.expect ?? 0)}` : `учёт ${fq(row.book)}`}
                      {row.diff !== null && row.diff !== 0 ? (
                        <>
                          {" · "}
                          <span className={cn("font-semibold", tone(row.diff))}>разница {signed(row.diff)}</span>
                          {canSeeCost && row.cost ? <span className={tone(row.cost)}> · {signed(Math.round(row.cost), formatAmount)}</span> : null}
                        </>
                      ) : null}
                    </span>
                    {draft && row.changed ? (
                      <span className="block text-xs text-amber-600 lg:hidden">
                        учёт {fq(row.book)}, за подсчёт {signed(row.changed)}
                      </span>
                    ) : null}
                    {swapTag ? <span className="mt-1 block min-[1400px]:hidden">{swapTag}</span> : null}
                  </ProductCell>
                  <td className={cn(cell, "hidden text-right tabular-nums", draft ? "lg:table-cell" : "md:table-cell")}>{fq(row.book)}</td>
                  {draft ? (
                    <td className={cn(cell, "hidden text-right tabular-nums text-amber-600 lg:table-cell")}>
                      {row.changed ? signed(row.changed) : dash}
                    </td>
                  ) : null}
                  {draft ? <td className={cn(cell, "hidden text-right tabular-nums md:table-cell")}>{fq(row.expect ?? 0)}</td> : null}
                  <td className={cn(cell, "text-right tabular-nums")}>
                    {editable ? (
                      <NumberField value={line.quantity} onChange={(value) => onChange(line.variantId, { quantity: value })} invalid={bad(row.fact)} label="Факт" placeholder="?" />
                    ) : row.fact === null ? (
                      <span className="text-xs text-muted-foreground">не считали</span>
                    ) : (
                      fq(num(row.fact))
                    )}
                  </td>
                  <td className={cn(cell, "hidden text-right font-semibold tabular-nums md:table-cell", tone(row.diff))}>
                    {row.diff === null ? <span className="font-normal text-slate-300">—</span> : row.diff === 0 ? <span className="font-normal text-muted-foreground">0</span> : signed(row.diff)}
                  </td>
                  {canSeeCost ? (
                    <td className={cn(cell, "hidden whitespace-nowrap text-right tabular-nums md:table-cell", tone(row.cost))}>
                      {row.cost === null || row.cost === 0 ? dash : signed(Math.round(row.cost), formatAmount)}
                    </td>
                  ) : null}
                  {swapped.length > 0 ? <td className={cn(cell, "hidden min-[1400px]:table-cell")}>{swapTag}</td> : null}
                  {editable ? <RemoveCell onRemove={() => onRemove(line.variantId)} label="Убрать строку" /> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Totals, notes and the posting text
// ---------------------------------------------------------------------------

type DocTotals = {
  quantity: number;
  amount: number | null;
  // receipt
  expected: number;
  expectedAmount: number | null;
  defect: number;
  good: number;
  shortLines: number;
  shortQty: number;
  extraLines: number;
  extraQty: number;
  notInInvoice: number;
  defectLines: number;
  noPrice: number;
  // count
  shortage: number;
  shortageCost: number;
  surplus: number;
  surplusCost: number;
  unknownCost: boolean;
};

function computeTotals(kind: DocumentKind, lines: EditorLine[], draft: boolean): DocTotals {
  const totals: DocTotals = {
    quantity: 0,
    amount: 0,
    expected: 0,
    expectedAmount: 0,
    defect: 0,
    good: 0,
    shortLines: 0,
    shortQty: 0,
    extraLines: 0,
    extraQty: 0,
    notInInvoice: 0,
    defectLines: 0,
    noPrice: 0,
    shortage: 0,
    shortageCost: 0,
    surplus: 0,
    surplusCost: 0,
    unknownCost: false,
  };
  for (const line of lines) {
    const quantity = num(readQuantity(line.quantity));
    const price = readPrice(line.price);
    if (kind === "count") {
      const row = countRow(line, draft);
      if (row.diff === null || row.diff === 0) continue;
      if (row.cost === null) totals.unknownCost = true;
      if (row.diff < 0) {
        totals.shortage += -row.diff;
        totals.shortageCost += -(row.cost ?? 0);
      } else {
        totals.surplus += row.diff;
        totals.surplusCost += row.cost ?? 0;
      }
      continue;
    }
    totals.quantity += quantity;
    if (kind === "receipt") {
      const expected = readQuantity(line.expected);
      const defect = num(readQuantity(line.defect));
      const good = quantity - defect;
      totals.defect += defect;
      totals.good += good;
      if (defect > 0) totals.defectLines += 1;
      if (expected === null || Number.isNaN(expected)) {
        if (quantity > 0) totals.notInInvoice += 1;
      } else {
        totals.expected += expected;
        if (totals.expectedAmount !== null) totals.expectedAmount = price === null || Number.isNaN(price) ? null : totals.expectedAmount + expected * price;
        if (quantity < expected) {
          totals.shortLines += 1;
          totals.shortQty += expected - quantity;
        } else if (quantity > expected) {
          totals.extraLines += 1;
          totals.extraQty += quantity - expected;
        }
      }
      if (price === null || Number.isNaN(price)) {
        if (good > 0) totals.noPrice += 1;
        totals.amount = null;
      } else if (totals.amount !== null) totals.amount += good * price;
    } else if (documentHasPrice(kind)) {
      if (price === null || Number.isNaN(price)) {
        if (quantity > 0) totals.noPrice += 1;
        totals.amount = null;
      } else if (totals.amount !== null) totals.amount += quantity * price;
    } else {
      const cost = draft ? line.avgCost : line.postedCost;
      if (cost === null) totals.amount = null;
      else if (totals.amount !== null) totals.amount += quantity * cost;
    }
  }
  for (const key of ["quantity", "expected", "defect", "good", "shortQty", "extraQty", "shortage", "surplus"] as const) {
    totals[key] = round3(totals[key]);
  }
  return totals;
}

function Totals({
  kind,
  totals,
  canSeeCost,
  currency,
  draft,
  pointName,
}: {
  kind: DocumentKind;
  totals: DocTotals;
  canSeeCost: boolean;
  currency: string;
  draft: boolean;
  pointName: string;
}) {
  const unit = currencyLabel(currency);
  const sum = (value: number | null) => (canSeeCost && value !== null && value > 0 ? ` · ${money(value)} ${unit}` : "");
  if (kind === "count") return null;
  if (kind === "receipt") {
    return (
      <div className="flex flex-wrap gap-x-8 gap-y-1 border-t bg-slate-50/60 px-4 py-3 text-sm">
        <span>
          По накладной: <b>{fq(totals.expected)} шт{sum(totals.expectedAmount)}</b>
        </span>
        <span>
          Принято: <b>{fq(totals.quantity)} шт</b>
          {totals.defect > 0 ? (
            <>
              , из них брак <b>{fq(totals.defect)}</b>
            </>
          ) : null}
        </span>
        <span>
          В продажу: <b>{fq(totals.good)} шт{sum(totals.amount)}</b>
        </span>
        {draft && totals.good > 0 ? (
          <span className="text-muted-foreground">
            После проведения: «{pointName}» <b className="text-emerald-700">+{fq(totals.good)} шт</b>
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-1 border-t bg-slate-50/60 px-4 py-3 text-sm">
      <span>
        Итого: <b>{fq(totals.quantity)} шт{sum(totals.amount)}</b>
      </span>
    </div>
  );
}

function Notes({
  kind,
  totals,
  draft,
  canEdit,
  canSeeCost,
  notCounted,
}: {
  kind: DocumentKind;
  totals: DocTotals;
  draft: boolean;
  canEdit: boolean;
  canSeeCost: boolean;
  notCounted: number;
}) {
  const notes: Array<{ tone: "warn" | "info"; text: React.ReactNode }> = [];
  if (kind === "receipt") {
    const parts = [
      totals.shortLines ? `недостача ${fq(totals.shortQty)}` : null,
      totals.extraLines ? `лишнее ${fq(totals.extraQty)}` : null,
      totals.defect ? `брак ${fq(totals.defect)}` : null,
      totals.notInInvoice ? `позиций не из накладной: ${totals.notInInvoice}` : null,
    ].filter(Boolean);
    if (parts.length > 0) {
      notes.push({ tone: "warn", text: <><b>Расхождения с накладной:</b> {parts.join(", ")}.</> });
    }
    if (totals.defect > 0) {
      notes.push({
        tone: "info",
        text: "Брак на склад не приходуется: остаток увеличится только на годный товар. Брак возвращают поставщику по «Акту для поставщика».",
      });
    }
  }
  if (draft && canEdit && canSeeCost && documentHasPrice(kind) && totals.noPrice > 0) {
    notes.push({
      tone: "warn",
      text: `Без цены позиций: ${totals.noPrice}. Их себестоимость останется неизвестной — прибыль по ним не посчитать.`,
    });
  }
  if (draft && canEdit && !canSeeCost && documentHasPrice(kind)) {
    notes.push({ tone: "info", text: "Цены закупки вводит тот, у кого есть право видеть себестоимость. Количество можно провести и без них." });
  }
  if (kind === "count" && draft) {
    notes.push({
      tone: "info",
      text: "Точка может работать во время подсчёта: всё, что продано или пришло после фиксации учёта, видно в «Изменилось за подсчёт» и итог не испортит.",
    });
    if (notCounted > 0) {
      notes.push({
        tone: "warn",
        text: `Не посчитано позиций: ${notCounted}. При проведении спросим: оставить их как есть или считать нулём.`,
      });
    }
  }
  if (kind === "transfer" && draft) {
    notes.push({ tone: "info", text: "Товар уходит с одной точки и приходит на другую одним документом, по себестоимости." });
  }
  if (notes.length === 0) return null;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {notes.map((note, index) => (
        <div
          key={index}
          className={cn(
            "flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm",
            note.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-blue-100 bg-blue-50/70 text-slate-700",
          )}
        >
          {note.tone === "warn" ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /> : <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />}
          <span>{note.text}</span>
        </div>
      ))}
    </div>
  );
}

function CountBar({
  totals,
  canSeeCost,
  currency,
  lines,
  notCounted,
}: {
  totals: DocTotals;
  canSeeCost: boolean;
  currency: string;
  lines: number;
  notCounted: number;
}) {
  const unit = currencyLabel(currency);
  const net = totals.surplusCost - totals.shortageCost;
  return (
    <div className="flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-0.5 rounded-xl border bg-white px-4 py-2 text-xs shadow-lg sm:gap-x-6 sm:gap-y-1 sm:px-5 sm:py-3 sm:text-sm">
      <span>
        Посчитано <b>{lines - notCounted}</b> из <b>{lines}</b>
      </span>
      <span>
        Недостача <b className="text-red-600">{fq(totals.shortage)} шт</b>
        {canSeeCost && totals.shortageCost ? <span className="text-red-600"> · {money(totals.shortageCost)} {unit}</span> : null}
      </span>
      <span>
        Излишки <b className="text-emerald-600">{fq(totals.surplus)} шт</b>
        {canSeeCost && totals.surplusCost ? <span className="text-emerald-600"> · {money(totals.surplusCost)} {unit}</span> : null}
      </span>
      {canSeeCost ? (
        <span>
          Итог <b className={net < 0 ? "text-red-600" : net > 0 ? "text-emerald-600" : ""}>{signed(Math.round(net), formatAmount)} {unit}</b>
          {totals.unknownCost ? <span className="text-xs text-muted-foreground"> (часть без себестоимости)</span> : null}
        </span>
      ) : null}
    </div>
  );
}

function postSummary(kind: DocumentKind, totals: DocTotals, header: Header, pointName: (id: string) => string): string {
  const point = `«${pointName(header.warehouseId)}»`;
  switch (kind) {
    case "receipt":
      return `На ${point} поступит ${fq(totals.good)} шт.${totals.defect > 0 ? ` Брак ${fq(totals.defect)} шт в продажу не идёт.` : ""}`;
    case "posting":
      return `На ${point} добавится ${fq(totals.quantity)} шт.`;
    case "writeoff":
      return `С ${point} спишется ${fq(totals.quantity)} шт. Причина: ${header.reason.trim() || "не указана"}.`;
    case "transfer":
      return `${fq(totals.quantity)} шт перейдут с ${point} на «${pointName(header.toWarehouseId)}».`;
    case "count":
      return totals.shortage || totals.surplus
        ? `На ${point} недостача ${fq(totals.shortage)} шт спишется, излишки ${fq(totals.surplus)} шт оприходуются.`
        : `По посчитанным позициям на ${point} расхождений нет.`;
    case "customer_return":
      return `На ${point} вернётся ${fq(totals.quantity)} шт.`;
    case "supplier_return":
      return `С ${point} уйдёт поставщику ${fq(totals.quantity)} шт.`;
    case "sale":
      return `С ${point} уйдёт покупателю ${fq(totals.quantity)} шт.`;
  }
}

function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm">{children}</DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Назад
          </Button>
          <Button onClick={onConfirm} disabled={busy} className={danger ? "bg-red-600 hover:bg-red-700" : undefined}>
            {busy ? <Loader2 className="animate-spin" /> : danger ? null : <Check />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
