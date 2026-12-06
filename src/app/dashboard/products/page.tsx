"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { unparse } from "papaparse";
import {
  ArrowLeftRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ConciergeBell,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderTree,
  History,
  ImageIcon,
  Images,
  Loader2,
  MoreHorizontal,
  PackageOpen,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Tag,
  Trash2,
  X,
} from "lucide-react";

import { CategoryPicker } from "@/components/catalog/category-picker";
import {
  downloadBlob,
  exportRow,
  exportTitles,
  fileDate,
  writeWorkbook,
  type ExportContext,
} from "@/components/import/import-files";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { AiRunPanel, AiTextMark } from "@/components/products/ai-bulk";
import { BulkActionsBar, type BulkMessage } from "@/components/products/bulk-actions";
import { CategoryStrip } from "@/components/products/category-strip";
import { PRODUCT_LIST_IDS_KEY } from "@/components/products/list-navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import type { AiRunView, AiStartResult } from "@/modules/catalog/ai-bulk";
import { loadAiDescriptionRun, stopAiDescriptions } from "@/modules/catalog/ai-bulk.actions";
import type { BulkSelection } from "@/modules/catalog/bulk";
import { NO_CATEGORY, categorySelectOptions, fieldAppliesToCategory } from "@/modules/catalog/category-tree";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";
import { MAX_SEARCH_QUERY_LENGTH, PRODUCTS_PAGE_SIZE } from "@/modules/catalog/search-limits";
import { formatQuantity } from "@/modules/catalog/variant-helpers";
import type { Category, CustomField, Product, ProductCustomValue, ProductMedia, ProductStatus } from "@/types/database";

import {
  deleteProduct as deleteProductAction,
  listProductIdsForLabels,
  loadProductsCatalog,
  listProductIdsForExport,
  loadProductsExport,
  searchProductsList,
  setProductApiVisibility,
  setProductHidden,
  type ProductsListFilters,
  type ProductsListPermissions,
  type ProductVariantSummary,
} from "@/modules/catalog/products.actions";

const statusMap: Record<ProductStatus, { label: string; className: string }> = {
  active: {
    label: "Активен",
    className: "bg-emerald-50 text-emerald-700",
  },
  hidden: {
    label: "Скрыт",
    className: "bg-slate-100 text-slate-700",
  },
  out_of_stock: {
    label: "Нет в наличии",
    className: "bg-red-50 text-red-700",
  },
  draft: {
    label: "Черновик",
    className: "bg-orange-50 text-orange-700",
  },
};

const filterSelectClass = selectClassName;
// Two selects per row on a phone (a lone last one fills the row), rows filled edge to edge on a tablet,
// fixed widths from a laptop up. The narrow ones give up side padding so «Любое описание» is not cut.
const filterSelectLayout =
  "w-auto min-w-0 flex-[1_1_calc(50%-0.25rem)] pl-2 pr-1 sm:min-w-40 sm:max-w-64 sm:flex-[1_1_10rem] lg:max-w-none lg:flex-[0_1_12rem] lg:pl-3 lg:pr-8";

type ExportFormat = "csv" | "xlsx";

const NO_PERMISSIONS: ProductsListPermissions = {
  edit: false,
  delete: false,
  bulkPrice: false,
  structure: false,
  import: false,
  labelTemplates: false,
  audit: false,
  aiBulk: false,
};

/** Runs of «Описания с ИИ» the user has closed on this computer. */
const AI_RUNS_CLOSED_KEY = "products:ai-runs-closed";
const AI_POLL_MS = 3000;

function closedAiRuns(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(AI_RUNS_CLOSED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** Ticked rows of one list (filters); "all" is every product the filters find, on every page. */
type Chosen = { filtersKey: string; ids: Set<string>; all: boolean };

function formatPrice(price: number) {
  return new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  }).format(price);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function fieldOptions(field: CustomField): string[] {
  return Array.isArray(field.options) ? field.options.filter((item): item is string => typeof item === "string") : [];
}

/**
 * The text after the user stops typing for a moment: one search per pause, not per key.
 * A cleared field ("Сбросить") applies at once.
 */
function useDebouncedText(value: string, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return value === "" ? value : debounced;
}

function parsePriceFilter(value: string) {
  const normalized = value.replace(/\s+/g, "").replace(",", ".");
  if (!normalized) return null;
  const price = Number(normalized);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

function getRowClassName(product: Product) {
  if (product.status === "hidden") {
    return "bg-slate-50/80 text-muted-foreground opacity-75 hover:bg-slate-100/80";
  }

  if (product.status === "draft") {
    return "border-l-2 border-l-amber-200 bg-amber-50/20 hover:bg-amber-50/40";
  }

  // A service is at 0 for ever: that is not «нет в наличии».
  if (product.stock <= 0 && product.kind !== "service") {
    return "border-l-2 border-l-orange-200 bg-orange-50/20 hover:bg-orange-50/40";
  }

  if (product.status === "active" && product.is_visible_in_api) {
    return "border-l-2 border-l-emerald-200 hover:bg-emerald-50/20";
  }

  return "hover:bg-slate-50/70";
}

export default function ProductsPage() {
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [isPartial, setIsPartial] = useState(false);
  const [productCount, setProductCount] = useState(0);
  const [serviceCount, setServiceCount] = useState(0);
  /** «Все / Товары / Услуги». */
  const [kind, setKind] = useState<"" | "goods" | "service">("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [uncategorizedCount, setUncategorizedCount] = useState(0);
  const [canManageCategories, setCanManageCategories] = useState(false);
  const [permissions, setPermissions] = useState<ProductsListPermissions>(NO_PERMISSIONS);
  const [chosenState, setChosenState] = useState<Chosen>({ filtersKey: "", ids: new Set(), all: false });
  const [bulkMessage, setBulkMessage] = useState<BulkMessage | null>(null);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [mediaByProductId, setMediaByProductId] = useState<Map<string, ProductMedia[]>>(new Map());
  const [variantsByProductId, setVariantsByProductId] = useState<Map<string, ProductVariantSummary>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [isCatalogLoading, setIsCatalogLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("");
  const [stockFilter, setStockFilter] = useState("");
  const [textsFilter, setTextsFilter] = useState("");
  const [aiRun, setAiRun] = useState<AiRunView | null>(null);
  const [isStoppingAi, setIsStoppingAi] = useState(false);
  const [priceMin, setPriceMin] = useState("");
  const [priceMax, setPriceMax] = useState("");
  const [fieldFilters, setFieldFilters] = useState<Record<string, string>>({});
  const [pageState, setPageState] = useState({ filtersKey: "", page: 1 });
  const [reloadCount, setReloadCount] = useState(0);
  const [productPendingDelete, setProductPendingDelete] = useState<Product | null>(null);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const lastRequest = useRef(0);

  /** quiet: counts again after a change, without the loading state. */
  const loadCatalog = useCallback(async (quiet = false) => {
    if (!quiet) setIsCatalogLoading(true);
    const result = await loadProductsCatalog();
    if (result.ok) {
      setCategories(result.data.categories);
      setCustomFields(result.data.customFields);
      setProductCount(result.data.productCount);
      setServiceCount(result.data.serviceCount);
      setCategoryCounts(result.data.categoryCounts);
      setUncategorizedCount(result.data.uncategorizedCount);
      setCanManageCategories(result.data.canManageCategories);
      setPermissions(result.data.permissions);
    } else {
      setPageError(result.error);
    }
    setIsCatalogLoading(false);
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const categoryOptions = useMemo(() => categorySelectOptions(categories), [categories]);
  const categoryMap = useMemo(
    () => new Map(categoryOptions.map((option) => [option.id, option.path])),
    [categoryOptions],
  );
  // List characteristics (sizes, colours…) as filters: those of the chosen category, or all.
  const filterFields = useMemo(
    () =>
      customFields.filter(
        (field) =>
          field.field_type === "select" &&
          fieldOptions(field).length > 0 &&
          (!categoryId || fieldAppliesToCategory(field, categoryId === NO_CATEGORY ? null : categoryId, categories)),
      ),
    [categories, categoryId, customFields],
  );

  // Typing waits for a pause; the selects apply at once.
  const searchedQuery = useDebouncedText(query.trim(), 300);
  const searchedPriceMin = useDebouncedText(priceMin, 400);
  const searchedPriceMax = useDebouncedText(priceMax, 400);
  const filters = useMemo<ProductsListFilters>(
    () => ({
      query: searchedQuery,
      categoryId,
      status,
      kind,
      stock: stockFilter,
      texts: textsFilter,
      priceMin: parsePriceFilter(searchedPriceMin),
      priceMax: parsePriceFilter(searchedPriceMax),
      fields: filterFields
        .filter((field) => fieldFilters[field.id])
        .map((field) => ({ fieldId: field.id, values: [fieldFilters[field.id]] })),
    }),
    [categoryId, fieldFilters, filterFields, kind, searchedPriceMax, searchedPriceMin, searchedQuery, status, stockFilter, textsFilter],
  );
  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);
  // Other filters start again from the first page.
  const page = pageState.filtersKey === filtersKey ? pageState.page : 1;
  const pageCount = Math.max(1, Math.ceil(total / PRODUCTS_PAGE_SIZE));
  const isFiltered =
    Boolean(query.trim() || categoryId || status || kind || stockFilter || textsFilter || priceMin || priceMax) ||
    filterFields.some((field) => fieldFilters[field.id]);

  // Another filter is another list: the ticks start again.
  const chosen = useMemo<Chosen>(
    () => (chosenState.filtersKey === filtersKey ? chosenState : { filtersKey, ids: new Set(), all: false }),
    [chosenState, filtersKey],
  );

  const loadList = useCallback(async () => {
    const request = ++lastRequest.current;
    setIsLoading(true);
    const result = await searchProductsList(filters, page);
    // A newer search was started meanwhile: its answer wins.
    if (request !== lastRequest.current) return;

    if (!result.ok) {
      setPageError(result.error);
      setProducts([]);
      setTotal(0);
      setIsPartial(false);
      setMediaByProductId(new Map());
      setVariantsByProductId(new Map());
      setIsLoading(false);
      return;
    }

    const nextMediaByProductId = new Map<string, ProductMedia[]>();
    result.data.media.forEach((mediaItem) => {
      const productMedia = nextMediaByProductId.get(mediaItem.product_id) ?? [];
      productMedia.push(mediaItem);
      nextMediaByProductId.set(mediaItem.product_id, productMedia);
    });

    setPageError(null);
    setProducts(result.data.products);
    // The card's ‹ › arrows walk through this page of the list.
    try {
      sessionStorage.setItem(PRODUCT_LIST_IDS_KEY, JSON.stringify(result.data.products.map((product) => product.id)));
    } catch {
      // Private mode or a full storage: the card simply shows no arrows.
    }
    setTotal(result.data.total);
    setIsPartial(result.data.partial);
    setMediaByProductId(nextMediaByProductId);
    setVariantsByProductId(new Map(result.data.variants.map((summary) => [summary.productId, summary])));
    setIsLoading(false);
  }, [filters, page]);

  useEffect(() => {
    void loadList();
  }, [loadList, reloadCount]);

  // «Описания с ИИ»: the run over the list, asked again every few seconds while it is going on.
  // A product written meanwhile reloads the list, so its row gets the «ИИ · проверить» mark.
  const aiWritten = useRef<{ id: string; written: number } | null>(null);
  const loadAiRun = useCallback(async () => {
    const result = await loadAiDescriptionRun();
    if (!result.ok) return;
    const run = result.data && !closedAiRuns().includes(result.data.id) ? result.data : null;
    if (run && aiWritten.current?.id === run.id && aiWritten.current.written !== run.written) {
      setReloadCount((current) => current + 1);
    }
    aiWritten.current = run ? { id: run.id, written: run.written } : null;
    setAiRun(run);
  }, []);

  useEffect(() => {
    void loadAiRun();
  }, [loadAiRun]);

  const aiRunning = aiRun?.status === "running";
  useEffect(() => {
    if (!aiRunning) return;
    const timer = window.setInterval(() => void loadAiRun(), AI_POLL_MS);
    return () => window.clearInterval(timer);
  }, [aiRunning, loadAiRun]);

  const aiQueued = useMemo(() => new Set(aiRunning ? aiRun.queuedIds : []), [aiRun, aiRunning]);
  const aiWriting = useMemo(() => new Set(aiRunning ? aiRun.writingIds : []), [aiRun, aiRunning]);

  function aiStarted(result: AiStartResult) {
    if (result.queued === 0) {
      setBulkMessage({ tone: "error", text: "ИИ нечего писать: все выбранные товары пропущены.", skipped: result.skipped });
      return;
    }
    setBulkMessage(null);
    clearChosen();
    void loadAiRun();
  }

  async function stopAiRun() {
    if (!aiRun) return;
    setIsStoppingAi(true);
    const result = await stopAiDescriptions(aiRun.id);
    setIsStoppingAi(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setAiRun(result.data);
  }

  function closeAiRun() {
    if (!aiRun) return;
    try {
      localStorage.setItem(AI_RUNS_CLOSED_KEY, JSON.stringify([...closedAiRuns(), aiRun.id].slice(-20)));
    } catch {
      // Private mode: the panel simply comes back after a reload.
    }
    setAiRun(null);
  }

  const pageIds = products.map((product) => product.id);
  const pageChosenCount = chosen.all ? pageIds.length : pageIds.filter((id) => chosen.ids.has(id)).length;
  const allPageChosen = pageIds.length > 0 && pageChosenCount === pageIds.length;
  const chosenCount = chosen.all ? total : chosen.ids.size;
  const bulkSelection: BulkSelection = chosen.all
    ? { kind: "filter", filters, expected: total }
    : { kind: "ids", ids: [...chosen.ids] };

  function toggleRow(id: string) {
    const ids = new Set(chosen.all ? pageIds : chosen.ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setChosenState({ filtersKey, ids, all: false });
  }

  function togglePage() {
    if (allPageChosen) {
      const ids = new Set(chosen.all ? [] : chosen.ids);
      pageIds.forEach((id) => ids.delete(id));
      setChosenState({ filtersKey, ids, all: false });
    } else {
      setChosenState({ filtersKey, ids: new Set([...chosen.ids, ...pageIds]), all: chosen.all });
    }
  }

  function clearChosen() {
    setChosenState({ filtersKey, ids: new Set(), all: false });
  }

  function finishBulk(message: BulkMessage) {
    setBulkMessage(message);
    if (message.tone === "error") return;
    clearChosen();
    setReloadCount((current) => current + 1);
    void loadCatalog(true);
  }

  function printChosenLabels() {
    if (chosen.all) {
      void printFilteredLabels(filters);
      return;
    }
    window.open(`/print/labels?products=${[...chosen.ids].join(",")}`, "_blank", "noopener");
  }

  function goToPage(nextPage: number) {
    setPageState({ filtersKey, page: Math.min(Math.max(1, nextPage), pageCount) });
  }

  function replaceProduct(updatedProduct: Product) {
    setProducts((current) => current.map((item) => (item.id === updatedProduct.id ? updatedProduct : item)));
  }

  async function toggleProductVisibility(product: Product) {
    if (product.status !== "active" && product.status !== "hidden") {
      setPageError("Черновик или товар без наличия нельзя случайно перевести в активный статус через скрытие.");
      return;
    }

    setPageError(null);
    const result = await setProductHidden(product.id, product.status !== "hidden");

    if (!result.ok) {
      setPageError(result.error);
      return;
    }

    replaceProduct(result.data);
  }

  async function toggleProductApiVisibility(product: Product) {
    if (product.status === "hidden" || product.status === "draft") {
      setPageError("Сначала активируйте товар");
      return;
    }

    setPageError(null);
    const result = await setProductApiVisibility(product.id, !product.is_visible_in_api);

    if (!result.ok) {
      setPageError(result.error);
      return;
    }

    replaceProduct(result.data);
  }

  async function deleteProduct(product: Product) {
    setIsDeletingProduct(true);
    setPageError(null);

    const result = await deleteProductAction(product.id);

    if (!result.ok) {
      setPageError(result.error);
      setIsDeletingProduct(false);
      return;
    }

    setProductCount((current) => Math.max(0, current - 1));
    setProductPendingDelete(null);
    setIsDeletingProduct(false);
    setReloadCount((current) => current + 1);
    void loadCatalog(true);
  }

  function resetFilters() {
    setQuery("");
    setCategoryId("");
    setStatus("");
    setKind("");
    setStockFilter("");
    setTextsFilter("");
    setPriceMin("");
    setPriceMax("");
    setFieldFilters({});
  }

  /** The filters as on screen now, without waiting for the pause after typing. */
  function currentFilters(): ProductsListFilters {
    return {
      ...filters,
      query: query.trim(),
      priceMin: parsePriceFilter(priceMin),
      priceMax: parsePriceFilter(priceMax),
    };
  }

  /** Opens the label page for the products in the list as filtered now (every page of it). */
  async function printFilteredLabels(listFilters: ProductsListFilters = currentFilters()) {
    setPageError(null);
    if (total > MAX_LABEL_PRODUCTS) {
      setPageError(
        `Для печати этикеток выберите не больше ${MAX_LABEL_PRODUCTS} товаров: сейчас в списке ${total}. ` +
          "Сузьте список фильтрами или поиском.",
      );
      return;
    }
    // The whole list is on this page: no need to ask the server.
    if (total <= products.length) {
      const goods = products.filter((product) => product.kind !== "service");
      if (goods.length === 0) {
        setPageError("В списке только услуги — этикетки печатают для товаров.");
        return;
      }
      window.open(`/print/labels?products=${goods.map((product) => product.id).join(",")}`, "_blank", "noopener");
      return;
    }

    // Opened at once, while the click still counts, so that the browser doesn't block it.
    const labelsWindow = window.open("about:blank", "_blank");
    const result = await listProductIdsForLabels(listFilters);
    if (!result.ok || result.data.total > MAX_LABEL_PRODUCTS || result.data.ids.length === 0) {
      labelsWindow?.close();
      setPageError(
        !result.ok
          ? result.error
          : result.data.ids.length === 0
            ? "В списке нет товаров для этикеток."
            : `Для печати этикеток выберите не больше ${MAX_LABEL_PRODUCTS} товаров: сейчас в списке ${result.data.total}.`,
      );
      return;
    }
    const url = `/print/labels?products=${result.data.ids.join(",")}`;
    if (labelsWindow) {
      labelsWindow.opener = null;
      labelsWindow.location.href = url;
    } else {
      window.location.href = url;
    }
  }

  /** The listed products (with the filters on screen) in the import's columns, loaded in batches. */
  async function exportProducts(format: ExportFormat, chosenIds?: string[]) {
    setPageError(null);
    setIsExporting(true);
    try {
      const listed = chosenIds
        ? ({ ok: true, data: { ids: chosenIds, batchSize: 2000 } } as const)
        : await listProductIdsForExport(currentFilters());
      if (!listed.ok) {
        setPageError(listed.error);
        return;
      }
      const { ids, batchSize } = listed.data;
      if (ids.length === 0) {
        setPageError("Нет товаров для экспорта");
        return;
      }

      const context: ExportContext = {
        fields: customFields,
        categoryPaths: new Map(categoryOptions.map((option) => [option.id, option.path.split(" › ").join(" / ")])),
        appliesTo: (field, productCategoryId) => fieldAppliesToCategory(field, productCategoryId, categories),
        origin: window.location.origin,
      };
      const rows: Array<Array<string | number>> = [exportTitles(customFields)];
      for (let start = 0; start < ids.length; start += batchSize) {
        setExportProgress(Math.round((start / ids.length) * 100));
        const batch = await loadProductsExport(ids.slice(start, start + batchSize));
        if (!batch.ok) {
          setPageError(batch.error);
          return;
        }
        const values = new Map<string, ProductCustomValue[]>();
        batch.data.customValues.forEach((value) =>
          values.set(value.product_id, [...(values.get(value.product_id) ?? []), value]),
        );
        const barcodes = new Map(batch.data.barcodes.map((item) => [item.product_id, item.barcode]));
        const media = new Map(batch.data.media.map((item) => [item.product_id, item]));
        for (const product of batch.data.products) {
          rows.push(exportRow(context, product, values.get(product.id) ?? [], barcodes.get(product.id), media.get(product.id)));
        }
      }

      if (format === "csv") {
        const blob = new Blob([`﻿${unparse(rows)}`], { type: "text/csv;charset=utf-8" });
        downloadBlob(blob, `tovary-${fileDate()}.csv`);
        return;
      }
      const widths = rows[0].map((title) => Math.max(10, Math.min(36, String(title).length + 4)));
      downloadBlob(await writeWorkbook([{ name: "Товары", rows, widths }]), `tovary-${fileDate()}.xlsx`);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  }

  const selectedCategory =
    categoryId && categoryId !== NO_CATEGORY ? (categories.find((category) => category.id === categoryId) ?? null) : null;
  // A category without subcategories: every row would repeat it.
  const showCategoryColumn =
    categoryId === "" ||
    (selectedCategory !== null && categories.some((category) => category.parent_id === selectedCategory.id));
  const selectedPath = selectedCategory ? categoryMap.get(selectedCategory.id) : undefined;
  const categoryText = (id: string | null) => {
    const path = id ? categoryMap.get(id) : undefined;
    if (!path) return "Без категории";
    return selectedPath && path.startsWith(`${selectedPath} › `) ? path.slice(selectedPath.length + 3) : path;
  };

  return (
    <>
      <PageHeader
        title="Товары"
        action={
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              {/* In a chosen category the new product starts there. */}
              <Link
                href={
                  selectedCategory ? `/dashboard/products/new?category=${selectedCategory.id}` : "/dashboard/products/new"
                }
              >
                <Plus />
                Добавить товар
              </Link>
            </Button>
            <Button asChild variant="outline" title="Услуга: доставка, установка, ремонт — продаётся в кассе и в заказах, остатка у неё нет">
              <Link
                href={
                  selectedCategory
                    ? `/dashboard/products/new?kind=service&category=${selectedCategory.id}`
                    : "/dashboard/products/new?kind=service"
                }
              >
                <ConciergeBell />
                Услуга
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="hidden sm:inline-flex" disabled={isExporting}>
                  {isExporting ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
                  {isExporting ? (exportProgress ? `Выгружаем… ${exportProgress}%` : "Выгружаем…") : "Импорт и экспорт"}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-64">
                {permissions.import ? (
                  <>
                    <DropdownMenuItem asChild>
                      <Link href="/dashboard/import">
                        <FileSpreadsheet />
                        Импорт из Excel или CSV
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/dashboard/import?photos=1">
                        <Images />
                        Фото архивом ZIP
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                ) : null}
                <DropdownMenuItem
                  title="Колонки как в импорте: выгрузите, поправьте в Excel и загрузите обратно"
                  onSelect={() => void exportProducts("xlsx")}
                >
                  <Download />
                  Экспорт в Excel
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportProducts("csv")}>
                  <Download />
                  Экспорт в CSV
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              className="hidden sm:inline-flex"
              disabled={isLoading || total === 0}
              title="Этикетки со штрих-кодом для товаров в списке (с учётом фильтров)"
              onClick={() => void printFilteredLabels()}
            >
              <Printer />
              Этикетки
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="Настройка каталога" title="Настройка каталога">
                  {/* On a phone the export runs from this menu, so its progress shows here. */}
                  {isExporting ? <Loader2 className="animate-spin sm:hidden" /> : null}
                  <MoreHorizontal className={cn(isExporting && "hidden sm:block")} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-60">
                {/* Phone only: the header buttons that do not fit next to «Добавить товар». */}
                <DropdownMenuItem
                  className="sm:hidden"
                  disabled={isLoading || total === 0}
                  onSelect={() => void printFilteredLabels()}
                >
                  <Printer />
                  Этикетки товаров в списке
                </DropdownMenuItem>
                {permissions.import ? (
                  <>
                    <DropdownMenuItem asChild className="sm:hidden">
                      <Link href="/dashboard/import">
                        <FileSpreadsheet />
                        Импорт из Excel или CSV
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild className="sm:hidden">
                      <Link href="/dashboard/import?photos=1">
                        <Images />
                        Фото архивом ZIP
                      </Link>
                    </DropdownMenuItem>
                  </>
                ) : null}
                <DropdownMenuItem className="sm:hidden" disabled={isExporting} onSelect={() => void exportProducts("xlsx")}>
                  <Download />
                  {isExporting ? (exportProgress ? `Выгружаем… ${exportProgress}%` : "Выгружаем…") : "Экспорт в Excel"}
                </DropdownMenuItem>
                <DropdownMenuItem className="sm:hidden" disabled={isExporting} onSelect={() => void exportProducts("csv")}>
                  <Download />
                  Экспорт в CSV
                </DropdownMenuItem>
                <DropdownMenuSeparator className="sm:hidden" />
                <p className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Настройка каталога
                </p>
                {permissions.structure ? (
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard/categories">
                      <FolderTree />
                      Категории
                    </Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem asChild>
                  <Link href="/dashboard/custom-fields">
                    <SlidersHorizontal />
                    Характеристики
                  </Link>
                </DropdownMenuItem>
                {permissions.structure ? (
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard/synonyms">
                      <ArrowLeftRight />
                      Синонимы поиска
                    </Link>
                  </DropdownMenuItem>
                ) : null}
                {permissions.labelTemplates ? (
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard/labels">
                      <Tag />
                      Шаблоны этикеток
                    </Link>
                  </DropdownMenuItem>
                ) : null}
                {permissions.audit ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                      <Link href="/dashboard/audit">
                        <History />
                        Журнал действий
                      </Link>
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      {bulkMessage ? (
        <div
          role="status"
          className={cn(
            "mb-4 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm",
            bulkMessage.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-950" : "border-red-100 bg-red-50 text-red-700",
          )}
        >
          {bulkMessage.tone === "success" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : null}
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{bulkMessage.text}</p>
            {bulkMessage.skipped.map((item) => (
              <p key={item.reason} className="text-amber-800">
                Не изменено {item.count.toLocaleString("ru-RU")} — {item.reason}
                {item.examples.length > 0 ? `: ${item.examples.join(", ")}${item.count > item.examples.length ? "…" : ""}` : ""}
              </p>
            ))}
          </div>
          <button
            type="button"
            aria-label="Закрыть"
            className="rounded p-0.5 text-muted-foreground hover:bg-black/5 hover:text-foreground"
            onClick={() => setBulkMessage(null)}
          >
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      {aiRun ? (
        <AiRunPanel
          run={aiRun}
          stopping={isStoppingAi}
          onStop={() => void stopAiRun()}
          onShowWritten={() => {
            resetFilters();
            setTextsFilter("ai_unchecked");
          }}
          onClose={closeAiRun}
        />
      ) : null}

      <Card>
        <CardContent className="p-4">
          {/* Goods and services live in one list; the tabs split them. */}
          <div role="tablist" aria-label="Товары и услуги" className="mb-3 inline-flex max-w-full rounded-lg bg-slate-100 p-1">
            {(
              [
                { id: "", label: "Все", count: productCount },
                { id: "goods", label: "Товары", count: productCount - serviceCount },
                { id: "service", label: "Услуги", count: serviceCount },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={kind === item.id}
                onClick={() => setKind(item.id)}
                className={cn(
                  "whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-foreground",
                  kind === item.id && "bg-white text-foreground shadow-sm",
                )}
              >
                {item.label}
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">{isCatalogLoading ? "" : item.count}</span>
              </button>
            ))}
          </div>
          {/* Filters wrap instead of shrinking, so the select labels are never cut off.
              On a phone: category and search take a row each, the selects sit two per row. */}
          <div className="flex flex-wrap gap-2">
            <CategoryPicker
              mode="filter"
              className="min-w-44 flex-[1_1_100%] sm:flex-[0_1_15rem]"
              categories={categories}
              value={categoryId}
              onChange={setCategoryId}
              counts={categoryCounts}
              totalCount={productCount}
              uncategorizedCount={uncategorizedCount}
              canManage={canManageCategories}
              disabled={isCatalogLoading}
              onCreated={(category) => {
                setCategories((current) => [...current, category]);
                void loadCatalog(true);
              }}
            />
            <div className="relative min-w-56 flex-[1_1_100%] sm:flex-[1_1_20rem]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder="Название, артикул, штрих-код"
                title="Ищет по названию, артикулу, штрих-коду и вариантам"
                aria-label="Поиск товаров"
                maxLength={MAX_SEARCH_QUERY_LENGTH}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <select
              className={cn(filterSelectClass, filterSelectLayout)}
              aria-label="Статус"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">Все статусы</option>
              <option value="active">Активен</option>
              <option value="hidden">Скрыт</option>
              <option value="out_of_stock">Нет в наличии</option>
              <option value="draft">Черновик</option>
            </select>
            <select
              className={cn(filterSelectClass, filterSelectLayout)}
              aria-label="Наличие"
              value={stockFilter}
              onChange={(event) => setStockFilter(event.target.value)}
            >
              <option value="">Любое наличие</option>
              <option value="in_stock">В наличии</option>
              <option value="low_stock">Мало в наличии</option>
              <option value="out_of_stock">Нет в наличии</option>
            </select>
            <select
              className={cn(
                filterSelectClass,
                filterSelectLayout,
                "lg:basis-52",
                textsFilter === "ai_unchecked" && "border-violet-300 text-violet-800",
              )}
              aria-label="Описание"
              value={textsFilter}
              onChange={(event) => setTextsFilter(event.target.value)}
            >
              <option value="">Любое описание</option>
              <option value="ai_unchecked">✦ ИИ · проверить</option>
              <option value="empty">Описание не заполнено</option>
            </select>
            {filterFields.map((field) => (
              <select
                key={field.id}
                className={cn(filterSelectClass, filterSelectLayout)}
                aria-label={field.name}
                value={fieldFilters[field.id] ?? ""}
                onChange={(event) => setFieldFilters((current) => ({ ...current, [field.id]: event.target.value }))}
              >
                <option value="">{field.name}: все</option>
                {fieldOptions(field).map((option) => (
                  <option key={option} value={option}>
                    {field.name}: {option}
                  </option>
                ))}
              </select>
            ))}
            {/* The price range and «Сбросить» stay together, so the button never sits alone on a row. */}
            <div className="flex min-w-0 flex-[1_1_100%] items-center gap-2 sm:flex-[0_1_auto]">
              <div className="flex min-w-0 flex-1 items-center gap-1 sm:w-56 sm:flex-none">
                <Input
                  inputMode="decimal"
                  placeholder="Цена от"
                  aria-label="Цена от"
                  value={priceMin}
                  onChange={(event) => setPriceMin(event.target.value)}
                />
                <span className="text-muted-foreground">–</span>
                <Input
                  inputMode="decimal"
                  placeholder="до"
                  aria-label="Цена до"
                  value={priceMax}
                  onChange={(event) => setPriceMax(event.target.value)}
                />
              </div>
              <Button variant="outline" disabled={!isFiltered} onClick={resetFilters}>
                <RotateCcw />
                Сбросить
              </Button>
            </div>
          </div>

          {selectedCategory ? (
            <CategoryStrip
              category={selectedCategory}
              categories={categories}
              customFields={customFields}
              canManage={permissions.structure}
              onCategoryUpdated={(updated) => {
                setCategories((current) => current.map((item) => (item.id === updated.id ? updated : item)));
                setReloadCount((current) => current + 1);
              }}
              onFieldSaved={(field) =>
                setCustomFields((current) =>
                  current.some((item) => item.id === field.id)
                    ? current.map((item) => (item.id === field.id ? field : item))
                    : [...current, field],
                )
              }
            />
          ) : null}

          {isPartial && total > 0 ? (
            <p className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Товаров, где есть все слова запроса, нет. Показаны товары, где совпала часть слов.
            </p>
          ) : null}

          <div className="mt-4 overflow-hidden rounded-lg border">
            <div className="overflow-x-auto">
              {/* Narrower windows fold columns into the name cell, so the table never scrolls sideways:
                  the category and the date first, then the status (below 1024), on a phone the photo,
                  the stock (under the price) and two of the three row buttons (into the «⋯» menu). */}
              <table className="w-full table-fixed border-collapse bg-white text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="w-8 py-2.5 pl-2.5 pr-0 sm:w-10 sm:pl-3">
                      <input
                        type="checkbox"
                        className="size-4 cursor-pointer align-middle accent-blue-600"
                        aria-label="Выбрать все товары на странице"
                        disabled={products.length === 0}
                        checked={allPageChosen}
                        ref={(element) => {
                          if (element) element.indeterminate = pageChosenCount > 0 && !allPageChosen;
                        }}
                        onChange={togglePage}
                      />
                    </th>
                    <th className="hidden w-[68px] px-3 py-2.5 font-medium sm:table-cell">Фото</th>
                    <th className="px-2 py-2.5 font-medium sm:px-3">Товар</th>
                    {showCategoryColumn ? (
                      <th className="hidden w-36 px-3 py-2.5 font-medium xl:table-cell">Категория</th>
                    ) : null}
                    <th className="w-[84px] px-2 py-2.5 text-right font-medium sm:w-[92px] sm:px-3 sm:text-left">Цена</th>
                    <th className="hidden w-20 px-3 py-2.5 font-medium sm:table-cell">Остаток</th>
                    <th className="hidden w-36 px-3 py-2.5 font-medium lg:table-cell">Статус</th>
                    <th className="hidden w-36 px-3 py-2.5 font-medium min-[1440px]:table-cell">Обновлено</th>
                    <th className="w-11 px-0 py-2.5 text-right font-medium sm:w-[120px] sm:px-3">
                      <span className="sr-only sm:not-sr-only">Действия</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {products.length > 0
                    ? products.map((product) => {
                        const statusView = statusMap[product.status];
                        const productMedia = mediaByProductId.get(product.id) ?? [];
                        const firstPhoto = productMedia.find((item) => item.media_type === "photo");
                        const firstPhotoUrl =
                          firstPhoto?.thumbnail_url ??
                          firstPhoto?.processed_url ??
                          firstPhoto?.original_url;
                        const hasVideo = productMedia.some((item) => item.media_type === "video");
                        const variantSummary = variantsByProductId.get(product.id);
                        const apiToggleDisabled = product.status === "hidden" || product.status === "draft";
                        const botVisible = product.is_visible_in_api && !apiToggleDisabled;
                        const isService = product.kind === "service";
                        const stockClassName = isService
                          ? "text-muted-foreground"
                          : product.stock === 0
                            ? "text-red-700"
                            : product.stock > 0 && product.stock <= 3
                              ? "text-amber-700"
                              : undefined;
                        const aiState = aiWriting.has(product.id)
                          ? ("writing" as const)
                          : aiQueued.has(product.id)
                            ? ("queued" as const)
                            : product.ai_unchecked_at
                              ? ("unchecked" as const)
                              : null;

                        return (
                          <tr
                            key={product.id}
                            className={cn(
                              "cursor-pointer border-t align-middle transition-colors",
                              getRowClassName(product),
                              (chosen.all || chosen.ids.has(product.id)) && "bg-blue-50/70 hover:bg-blue-50",
                            )}
                            onClick={() => router.push(`/dashboard/products/${product.id}/edit`)}
                          >
                            <td className="cursor-default py-2.5 pl-2.5 pr-0 sm:pl-3" onClick={(event) => event.stopPropagation()}>
                              <input
                                type="checkbox"
                                className="size-4 cursor-pointer align-middle accent-blue-600"
                                aria-label={`Выбрать «${product.name}»`}
                                checked={chosen.all || chosen.ids.has(product.id)}
                                onChange={() => toggleRow(product.id)}
                              />
                            </td>
                            <td className="hidden px-3 py-2.5 sm:table-cell">
                              <div className="relative flex size-11 items-center justify-center overflow-hidden rounded-md bg-blue-50 text-blue-700">
                                {firstPhotoUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img alt={product.name} className="size-full object-cover" src={firstPhotoUrl} />
                                ) : (
                                  <ImageIcon className="size-5" />
                                )}
                                {hasVideo ? (
                                  <span
                                    className="absolute bottom-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-slate-900/70 text-white"
                                    title="Есть видео"
                                  >
                                    <Play className="size-2.5 fill-current" />
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-2 py-2.5 sm:px-3">
                              <Link
                                href={`/dashboard/products/${product.id}/edit`}
                                className="line-clamp-2 font-medium [overflow-wrap:anywhere] hover:text-primary"
                                title={product.name}
                                onClick={(event) => event.stopPropagation()}
                              >
                                {product.name}
                                {isService ? (
                                  <span className="ml-1.5 inline-block whitespace-nowrap rounded bg-violet-50 px-1.5 align-middle text-[11px] font-medium leading-5 text-violet-700">
                                    услуга
                                  </span>
                                ) : null}
                              </Link>
                              <p
                                className="mt-1 truncate whitespace-nowrap text-xs text-muted-foreground"
                                title={
                                  [
                                    showCategoryColumn ? categoryText(product.category_id) : "",
                                    variantSummary && variantSummary.count > 0
                                      ? variantSummary.labels.join(", ")
                                      : product.keywords.join(", "),
                                  ]
                                    .filter(Boolean)
                                    .join(" · ") || undefined
                                }
                              >
                                <span className="font-mono">{product.sku}</span>
                                {showCategoryColumn ? (
                                  <span className="xl:hidden"> · {categoryText(product.category_id)}</span>
                                ) : null}
                                {variantSummary && variantSummary.count > 0 ? (
                                  <>
                                    {" · "}
                                    <span className="font-medium text-primary">Вариантов: {variantSummary.count}</span>
                                    {" · "}
                                    {variantSummary.labels.join(", ")}
                                  </>
                                ) : product.keywords.length > 0 ? (
                                  ` · ${product.keywords.join(", ")}`
                                ) : null}
                              </p>
                              {/* Below 1024 the status column is hidden: its badges sit under the name. */}
                              <div className="mt-1.5 flex flex-wrap items-center gap-1 lg:hidden">
                                <Badge className={statusView.className}>{statusView.label}</Badge>
                                {aiState ? <AiTextMark state={aiState} /> : null}
                              </div>
                            </td>
                            {showCategoryColumn ? (
                              <td className="hidden px-3 py-2.5 xl:table-cell">
                                <span
                                  className="line-clamp-2"
                                  title={product.category_id ? categoryMap.get(product.category_id) : undefined}
                                >
                                  {categoryText(product.category_id)}
                                </span>
                              </td>
                            ) : null}
                            <td className="whitespace-nowrap px-2 py-2.5 text-right font-medium tabular-nums sm:px-3 sm:text-left">
                              {isService && product.price_at_sale ? (
                                <span className="text-xs font-normal text-muted-foreground" title="Цену каждый раз вводит кассир">
                                  вводит кассир
                                </span>
                              ) : (
                                formatPrice(product.price)
                              )}
                              {/* On a phone the stock column is hidden: the stock sits under the price. */}
                              {isService ? null : (
                                <span className={cn("mt-0.5 block text-xs sm:hidden", stockClassName)}>
                                  {formatQuantity(product.stock)} шт
                                </span>
                              )}
                            </td>
                            <td className="hidden px-3 py-2.5 sm:table-cell">
                              <span className={cn("font-medium", stockClassName)} title={isService ? "У услуги нет остатка" : undefined}>
                                {isService ? "—" : formatQuantity(product.stock)}
                              </span>
                            </td>
                            <td className="hidden px-3 py-2.5 lg:table-cell">
                              <Badge className={statusView.className}>{statusView.label}</Badge>
                              {aiState ? (
                                <div className="mt-1">
                                  <AiTextMark state={aiState} />
                                </div>
                              ) : null}
                            </td>
                            <td className="hidden px-3 py-2.5 text-muted-foreground min-[1440px]:table-cell">
                              {formatDate(product.updated_at)}
                            </td>
                            <td className="px-1 py-2.5 sm:px-2">
                              <div className="flex justify-end gap-1 [&>*]:size-9 sm:[&>*]:size-8">
                                {/* A service is not on a shelf: no label. */}
                                {product.kind !== "service" ? (
                                  <Button
                                    asChild
                                    variant="ghost"
                                    size="icon"
                                    className="hidden sm:inline-flex"
                                    aria-label="Печать этикеток"
                                    title="Печать этикеток"
                                  >
                                    <Link
                                      href={`/print/labels?products=${product.id}`}
                                      target="_blank"
                                      rel="noopener"
                                      onClick={(event) => event.stopPropagation()}
                                    >
                                      <Printer />
                                    </Link>
                                  </Button>
                                ) : null}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={botVisible ? "Бот видит товар" : "Бот не видит товар"}
                                  aria-pressed={botVisible}
                                  title={
                                    apiToggleDisabled
                                      ? "Черновик и скрытый товар бот не видит. Сначала активируйте товар"
                                      : botVisible
                                        ? "Бот видит товар. Нажмите, чтобы скрыть от бота"
                                        : "Бот не видит товар. Нажмите, чтобы показать боту"
                                  }
                                  disabled={apiToggleDisabled}
                                  className={cn(
                                    "hidden sm:inline-flex",
                                    botVisible
                                      ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800"
                                      : "text-muted-foreground",
                                  )}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void toggleProductApiVisibility(product);
                                  }}
                                >
                                  <Bot />
                                </Button>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`Ещё действия: ${product.name}`}
                                      title="Ещё"
                                      onClick={(event) => event.stopPropagation()}
                                    >
                                      <MoreHorizontal />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  {/* The menu is portaled, but React still passes its clicks up to the row. */}
                                  <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                                    {/* Phone only: the two buttons that are hidden in the row. */}
                                    {product.kind !== "service" ? (
                                      <DropdownMenuItem asChild className="sm:hidden">
                                        <Link href={`/print/labels?products=${product.id}`} target="_blank" rel="noopener">
                                          <Printer />
                                          Печать этикеток
                                        </Link>
                                      </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem
                                      className="sm:hidden"
                                      disabled={apiToggleDisabled}
                                      onSelect={() => void toggleProductApiVisibility(product)}
                                    >
                                      <Bot />
                                      <span>
                                        {botVisible ? "Скрыть от бота" : "Показать боту"}
                                        {apiToggleDisabled ? <small className="block text-xs">сначала активируйте товар</small> : null}
                                      </span>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      disabled={product.status !== "active" && product.status !== "hidden"}
                                      onSelect={() => void toggleProductVisibility(product)}
                                    >
                                      {product.status === "hidden" ? <Eye /> : <EyeOff />}
                                      {product.status === "hidden" ? "Показать товар" : "Скрыть товар"}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem destructive onSelect={() => setProductPendingDelete(product)}>
                                      <Trash2 />
                                      Удалить
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    : null}
                </tbody>
              </table>
            </div>
            {/* Outside the table: a cell spanning hidden columns would add empty ones to the fixed layout. */}
            {isLoading && products.length === 0 ? (
              <p className="flex items-center justify-center gap-2 border-t bg-white px-4 py-10 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Загрузка товаров
              </p>
            ) : null}
            {!isLoading && products.length === 0 ? (
              <div className="border-t bg-white px-4 py-10">
                <EmptyState
                  icon={PackageOpen}
                  title={productCount === 0 && !isFiltered ? "Товары пока не добавлены" : "Товары не найдены"}
                  description="Измените поиск или фильтры, либо добавьте первый товар."
                />
              </div>
            ) : null}
          </div>

          <div className="mt-4 flex flex-col gap-3 border-t pt-4 md:flex-row md:items-center md:justify-between">
            <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
              {isLoading ? <Loader2 className="size-4 animate-spin" /> : null}
              {total > 0
                ? `Показано ${(page - 1) * PRODUCTS_PAGE_SIZE + 1}–${(page - 1) * PRODUCTS_PAGE_SIZE + products.length} из ${total.toLocaleString("ru-RU")}` +
                  (isFiltered ? ` (всего товаров: ${productCount.toLocaleString("ru-RU")})` : "")
                : isLoading
                  ? "Загрузка"
                  : "Ничего не найдено"}
            </p>
            {pageCount > 1 ? (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1 || isLoading} onClick={() => goToPage(page - 1)}>
                  Назад
                </Button>
                <span className="text-sm text-muted-foreground">
                  Страница {page} из {pageCount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pageCount || isLoading}
                  onClick={() => goToPage(page + 1)}
                >
                  Вперёд
                </Button>
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {chosenCount > 0 ? (
        <BulkActionsBar
          count={chosenCount}
          total={total}
          allMatching={chosen.all}
          selection={bulkSelection}
          samples={products.filter((product) => chosen.all || chosen.ids.has(product.id))}
          categories={categories}
          customFields={customFields}
          permissions={permissions}
          isExporting={isExporting}
          onSelectAll={() => setChosenState({ filtersKey, ids: new Set(chosen.ids), all: true })}
          onClear={clearChosen}
          onPrintLabels={printChosenLabels}
          onExport={() => void exportProducts("xlsx", chosen.all ? undefined : [...chosen.ids])}
          onCategoryCreated={(category) => {
            setCategories((current) => [...current, category]);
            void loadCatalog(true);
          }}
          onAiStarted={aiStarted}
          onDone={finishBulk}
        />
      ) : null}

      {productPendingDelete ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-product-title"
        >
          <div className="w-full max-w-sm rounded-lg border bg-white p-5 shadow-soft">
            <h2 id="delete-product-title" className="text-lg font-semibold">
              Удалить товар?
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">Это действие нельзя отменить.</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={isDeletingProduct}
                onClick={() => setProductPendingDelete(null)}
              >
                Отмена
              </Button>
              <Button
                type="button"
                className="bg-red-600 text-white hover:bg-red-700"
                disabled={isDeletingProduct}
                onClick={() => void deleteProduct(productPendingDelete)}
              >
                {isDeletingProduct ? <Loader2 className="animate-spin" /> : null}
                Удалить
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
