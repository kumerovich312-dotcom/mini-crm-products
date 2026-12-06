"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  ChevronDown,
  ClipboardCheck,
  Loader2,
  Plus,
  ShoppingBag,
  SquarePlus,
  Undo2,
  type LucideIcon,
} from "lucide-react";

import { CategoryPicker } from "@/components/catalog/category-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { createStockDocument } from "@/modules/stock/documents.actions";
import { DOCUMENT_KINDS, type DocumentKind, type Warehouse } from "@/modules/stock/types";
import type { OwnPoint } from "@/modules/staff/types";
import type { Category } from "@/types/database";

export const KIND_ICONS: Record<DocumentKind, { icon: LucideIcon; tone: string }> = {
  receipt: { icon: ArrowDownToLine, tone: "bg-emerald-50 text-emerald-600" },
  posting: { icon: SquarePlus, tone: "bg-teal-50 text-teal-600" },
  writeoff: { icon: ArrowUpFromLine, tone: "bg-red-50 text-red-600" },
  transfer: { icon: ArrowLeftRight, tone: "bg-blue-50 text-blue-600" },
  count: { icon: ClipboardCheck, tone: "bg-violet-50 text-violet-600" },
  customer_return: { icon: Undo2, tone: "bg-amber-50 text-amber-600" },
  supplier_return: { icon: Undo2, tone: "bg-orange-50 text-orange-600" },
  sale: { icon: ShoppingBag, tone: "bg-sky-50 text-sky-600" },
};

/** Small coloured icon and the type name: «Приёмка». */
export function DocumentKindLabel({ kind, className }: { kind: DocumentKind; className?: string }) {
  const { icon: Icon, tone } = KIND_ICONS[kind];
  return (
    <span className={cn("inline-flex items-center gap-2 font-medium", className)}>
      <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md", tone)}>
        <Icon className="size-3.5" />
      </span>
      {DOCUMENT_KINDS[kind].label}
    </span>
  );
}

const MENU_KINDS: DocumentKind[][] = [
  ["receipt", "posting", "writeoff", "transfer", "count"],
  ["customer_return", "supplier_return"],
];

/** Creates a draft and opens it; a count first asks which point and what to count. */
export function useNewDocument(warehouses: Warehouse[], categories: Category[], ownPoint: OwnPoint | null = null) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [countOpen, setCountOpen] = useState(false);

  function create(kind: DocumentKind) {
    setError(null);
    if (kind === "count") {
      setCountOpen(true);
      return;
    }
    startTransition(async () => {
      const result = await createStockDocument({ kind });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.push(`/dashboard/stock/documents/${result.data.id}`);
    });
  }

  const dialog = countOpen ? (
    <CountStartDialog
      warehouses={warehouses}
      categories={categories}
      ownPoint={ownPoint}
      onClose={() => setCountOpen(false)}
      onCreated={(id) => router.push(`/dashboard/stock/documents/${id}`)}
    />
  ) : null;

  return { create, busy, error, dialog };
}

export function NewDocumentMenu({
  onCreate,
  busy,
  label = "Новый документ",
  variant = "default",
  className,
}: {
  onCreate: (kind: DocumentKind) => void;
  busy: boolean;
  label?: string;
  variant?: "default" | "outline";
  /** For the button: its place in a toolbar. */
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} disabled={busy} className={className}>
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          {label}
          <ChevronDown className="opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        {MENU_KINDS.map((group, index) => (
          <div key={index}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            {group.map((kind) => (
              <DropdownMenuItem key={kind} onSelect={() => onCreate(kind)} className="flex items-center justify-between gap-3 max-sm:min-h-9">
                <DocumentKindLabel kind={kind} className="shrink-0 text-sm" />
                <span className="text-right text-xs text-muted-foreground">{DOCUMENT_KINDS[kind].hint}</span>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CountStartDialog({
  warehouses,
  categories,
  ownPoint,
  onClose,
  onCreated,
}: {
  warehouses: Warehouse[];
  categories: Category[];
  ownPoint: OwnPoint | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  // «Только своя точка»: only the own point; otherwise the own point (or the main one) first.
  const active = warehouses.filter((point) => !point.archivedAt && (!ownPoint?.only || point.id === ownPoint.warehouseId));
  const [warehouseId, setWarehouseId] = useState(
    (active.find((point) => point.id === ownPoint?.warehouseId) ?? active.find((point) => point.isMain) ?? active[0])?.id ?? "",
  );
  const [mode, setMode] = useState<"all" | "category" | "empty">("all");
  const [categoryId, setCategoryId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  function start() {
    setError(null);
    if (mode === "category" && !categoryId) {
      setError("Выберите категорию.");
      return;
    }
    startTransition(async () => {
      const result = await createStockDocument({
        kind: "count",
        warehouseId,
        countScope: { mode, categoryId: mode === "category" ? categoryId : null },
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onCreated(result.data.id);
    });
  }

  const options: Array<{ id: typeof mode; title: string; text: string }> = [
    { id: "all", title: "Вся точка", text: "все товары, которые числятся на точке" },
    { id: "category", title: "Одна категория", text: "товары одной категории — вместе с подкатегориями" },
    { id: "empty", title: "Пустой список", text: "добавлять сканером или поиском по ходу подсчёта" },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Инвентаризация</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Учёт фиксируется сейчас; продажи во время подсчёта итог не испортят.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor="count-point">
              Где считаем
            </label>
            <select
              id="count-point"
              className={selectClassName}
              value={warehouseId}
              onChange={(event) => setWarehouseId(event.target.value)}
            >
              {active.map((point) => (
                <option key={point.id} value={point.id}>
                  {point.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-2" role="radiogroup">
            {options.map((option) => (
              <label
                key={option.id}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-lg border p-3",
                  mode === option.id && "border-primary/40 bg-primary/5",
                )}
              >
                <input
                  type="radio"
                  name="count-mode"
                  className="mt-1 accent-[hsl(var(--primary))]"
                  checked={mode === option.id}
                  onChange={() => setMode(option.id)}
                />
                <span className="text-sm">
                  {option.title}
                  <span className="block text-xs text-muted-foreground">{option.text}</span>
                </span>
              </label>
            ))}
          </div>
          {mode === "category" ? (
            <CategoryPicker mode="field" categories={categories} value={categoryId} onChange={setCategoryId} canManage={false} onCreated={() => undefined} />
          ) : null}
          {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={start} disabled={busy || !warehouseId}>
            {busy ? <Loader2 className="animate-spin" /> : <ClipboardCheck />}
            Начать подсчёт
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
