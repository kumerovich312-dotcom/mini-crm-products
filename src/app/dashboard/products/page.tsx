"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ExcelJS from "exceljs";
import { unparse } from "papaparse";
import {
  Bot,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderTree,
  ImageIcon,
  Loader2,
  MoreHorizontal,
  PackageOpen,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { CategoryTreePanel } from "@/components/products/category-tree-panel";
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
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { NO_CATEGORY, categorySelectOptions, fieldAppliesToCategory } from "@/modules/catalog/category-tree";
import { MAX_LABEL_PRODUCTS } from "@/modules/catalog/label-templates";
import { MAX_SEARCH_QUERY_LENGTH, PRODUCTS_PAGE_SIZE } from "@/modules/catalog/search-limits";
import { formatQuantity } from "@/modules/catalog/variant-helpers";
import type { Category, CustomField, Product, ProductCustomValue, ProductMedia, ProductStatus } from "@/types/database";

import {
  deleteProduct as deleteProductAction,
  listProductIdsForLabels,
  loadProductsCatalog,
  loadProductsExport,
  searchProductsList,
  setProductApiVisibility,
  setProductHidden,
  type ProductsListFilters,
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

type ExportFormat = "csv" | "xlsx";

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

function getExportDate() {
  return new Date().toISOString().slice(0, 10);
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function getCustomFieldValue(field: CustomField, value: ProductCustomValue) {
  if (field.field_type === "number") {
    return value.value_number ?? "";
  }

  if (field.field_type === "boolean") {
    return value.value_boolean === null ? "" : value.value_boolean ? "Да" : "Нет";
  }

  return value.value_text ?? "";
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

  if (product.stock <= 0) {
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
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [uncategorizedCount, setUncategorizedCount] = useState(0);
  const [canManageCategories, setCanManageCategories] = useState(false);
  const [isTreeOpen, setIsTreeOpen] = useState(false);
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [mediaByProductId, setMediaByProductId] = useState<Map<string, ProductMedia[]>>(new Map());
  const [variantsByProductId, setVariantsByProductId] = useState<Map<string, ProductVariantSummary>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [isCatalogLoading, setIsCatalogLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("");
  const [stockFilter, setStockFilter] = useState("");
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
      setCategoryCounts(result.data.categoryCounts);
      setUncategorizedCount(result.data.uncategorizedCount);
      setCanManageCategories(result.data.canManageCategories);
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
      stock: stockFilter,
      priceMin: parsePriceFilter(searchedPriceMin),
      priceMax: parsePriceFilter(searchedPriceMax),
      fields: filterFields
        .filter((field) => fieldFilters[field.id])
        .map((field) => ({ fieldId: field.id, values: [fieldFilters[field.id]] })),
    }),
    [categoryId, fieldFilters, filterFields, searchedPriceMax, searchedPriceMin, searchedQuery, status, stockFilter],
  );
  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);
  // Other filters start again from the first page.
  const page = pageState.filtersKey === filtersKey ? pageState.page : 1;
  const pageCount = Math.max(1, Math.ceil(total / PRODUCTS_PAGE_SIZE));
  const isFiltered =
    Boolean(query.trim() || categoryId || status || stockFilter || priceMin || priceMax) ||
    filterFields.some((field) => fieldFilters[field.id]);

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
    setStockFilter("");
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

  function buildExportRows(exportProducts: Product[], media: ProductMedia[], customValues: ProductCustomValue[]) {
    const mediaByProduct = new Map<string, ProductMedia[]>();
    media.forEach((item) => mediaByProduct.set(item.product_id, [...(mediaByProduct.get(item.product_id) ?? []), item]));
    const valuesByProduct = new Map<string, ProductCustomValue[]>();
    customValues.forEach((value) =>
      valuesByProduct.set(value.product_id, [...(valuesByProduct.get(value.product_id) ?? []), value]),
    );

    return exportProducts.map((product) => {
      const productMedia = mediaByProduct.get(product.id) ?? [];
      const firstPhoto = productMedia.find((item) => item.media_type === "photo");
      const customValuesByFieldId = new Map(
        (valuesByProduct.get(product.id) ?? []).map((value) => [value.custom_field_id, value]),
      );
      const row: Record<string, string | number | boolean> = {
        SKU: product.sku,
        Название: product.name,
        Категория: product.category_id ? categoryMap.get(product.category_id) ?? "" : "",
        Цена: product.price,
        Остаток: product.stock,
        Статус: statusMap[product.status].label,
        Описание: product.description ?? "",
        Keywords: product.keywords.join(", "),
        "Показывать в API": product.is_visible_in_api ? "Да" : "Нет",
        "Дата создания": formatDate(product.created_at),
        "Дата обновления": formatDate(product.updated_at),
      };

      // Values of characteristics the product's category doesn't have stay hidden here too.
      customFields.forEach((field) => {
        const value = fieldAppliesToCategory(field, product.category_id, categories)
          ? customValuesByFieldId.get(field.id)
          : undefined;
        row[field.name || field.key] = value ? getCustomFieldValue(field, value) : "";
      });

      row.main_image_url = firstPhoto?.processed_url ?? firstPhoto?.original_url ?? "";
      row.media_count = productMedia.length;

      return row;
    });
  }

  /** Opens the label page for the products in the list as filtered now (every page of it). */
  async function printFilteredLabels() {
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
      window.open(`/print/labels?products=${products.map((product) => product.id).join(",")}`, "_blank", "noopener");
      return;
    }

    // Opened at once, while the click still counts, so that the browser doesn't block it.
    const labelsWindow = window.open("about:blank", "_blank");
    const result = await listProductIdsForLabels(currentFilters());
    if (!result.ok || result.data.total > MAX_LABEL_PRODUCTS || result.data.ids.length === 0) {
      labelsWindow?.close();
      setPageError(
        !result.ok
          ? result.error
          : result.data.ids.length === 0
            ? "В списке нет товаров."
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

  async function exportProducts(format: ExportFormat) {
    setPageError(null);
    setIsExporting(true);
    const result = await loadProductsExport(currentFilters());
    setIsExporting(false);

    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    if (result.data.products.length === 0) {
      setPageError("Нет товаров для экспорта");
      return;
    }

    const rows = buildExportRows(result.data.products, result.data.media, result.data.customValues);
    const fileDate = getExportDate();

    if (format === "csv") {
      const csv = unparse(rows);
      const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
      downloadBlob(blob, `products-export-${fileDate}.csv`);
      return;
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Products");
    const headers = Object.keys(rows[0] ?? {});
    worksheet.addRow(headers);
    rows.forEach((row) => {
      worksheet.addRow(headers.map((header) => row[header] ?? ""));
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    downloadBlob(blob, `products-export-${fileDate}.xlsx`);
  }

  const selectedCategory =
    categoryId && categoryId !== NO_CATEGORY ? (categories.find((category) => category.id === categoryId) ?? null) : null;
  const categoryLabel =
    categoryId === NO_CATEGORY ? "Без категории" : (selectedCategory?.name ?? "Все категории");
  // A category without subcategories: every row would repeat it.
  const showCategoryColumn =
    categoryId === "" ||
    (selectedCategory !== null && categories.some((category) => category.parent_id === selectedCategory.id));
  const columnCount = showCategoryColumn ? 8 : 7;
  const selectedPath = selectedCategory ? categoryMap.get(selectedCategory.id) : undefined;
  const categoryText = (id: string | null) => {
    const path = id ? categoryMap.get(id) : undefined;
    if (!path) return "Без категории";
    return selectedPath && path.startsWith(`${selectedPath} › `) ? path.slice(selectedPath.length + 3) : path;
  };
  const treePanel = (showHeader: boolean, onPick: (id: string) => void) => (
    <CategoryTreePanel
      categories={categories}
      counts={categoryCounts}
      uncategorizedCount={uncategorizedCount}
      totalCount={productCount}
      selectedId={categoryId}
      canManage={canManageCategories}
      showHeader={showHeader}
      onSelect={onPick}
    />
  );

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
            <Button asChild variant="outline">
              <Link href="/dashboard/import">
                <FileSpreadsheet />
                Импорт
              </Link>
            </Button>
            <Button variant="outline" disabled={isExporting} onClick={() => void exportProducts("csv")}>
              {isExporting ? <Loader2 className="animate-spin" /> : <Download />}
              Экспорт CSV
            </Button>
            <Button variant="outline" disabled={isExporting} onClick={() => void exportProducts("xlsx")}>
              {isExporting ? <Loader2 className="animate-spin" /> : <Download />}
              Экспорт Excel
            </Button>
            <Button
              variant="outline"
              disabled={isLoading || total === 0}
              title="Этикетки со штрих-кодом для товаров в списке (с учётом фильтров)"
              onClick={() => void printFilteredLabels()}
            >
              <Printer />
              Этикетки
            </Button>
          </div>
        }
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      <div className="flex items-start gap-4">
        {/* The category tree: on wide screens beside the list, on narrow ones behind the category button. */}
        <Card className="hidden w-56 shrink-0 p-2 xl:sticky xl:top-4 xl:block xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
          {isCatalogLoading ? (
            <p className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Категории…
            </p>
          ) : (
            treePanel(true, setCategoryId)
          )}
        </Card>

        <Card className="min-w-0 flex-1">
          <CardContent className="p-4">
            {/* Filters wrap instead of shrinking, so the select labels are never cut off. */}
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-56 flex-[1_1_16rem]">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="pl-9"
                  placeholder="Название, артикул, штрих-код, размер или цвет"
                  aria-label="Поиск товаров"
                  maxLength={MAX_SEARCH_QUERY_LENGTH}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                className="h-10 min-w-40 flex-[1_1_12rem] justify-between bg-white px-3 font-normal shadow-sm hover:bg-white sm:flex-[0_1_14rem] xl:hidden"
                disabled={isCatalogLoading}
                aria-label={`Категория: ${categoryLabel}`}
                onClick={() => setIsTreeOpen(true)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FolderTree className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{categoryLabel}</span>
                </span>
                <ChevronDown className="shrink-0 text-muted-foreground" />
              </Button>
              <select
                className={cn(filterSelectClass, "w-auto min-w-40 flex-[1_1_12rem] sm:flex-[0_1_12rem]")}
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
                className={cn(filterSelectClass, "w-auto min-w-40 flex-[1_1_12rem] sm:flex-[0_1_12rem]")}
                aria-label="Наличие"
                value={stockFilter}
                onChange={(event) => setStockFilter(event.target.value)}
              >
                <option value="">Любое наличие</option>
                <option value="in_stock">В наличии</option>
                <option value="low_stock">Мало в наличии</option>
                <option value="out_of_stock">Нет в наличии</option>
              </select>
              <div className="flex flex-[1_1_12rem] items-center gap-1 sm:flex-[0_1_14rem]">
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
              {filterFields.map((field) => (
                <select
                  key={field.id}
                  className={cn(filterSelectClass, "w-auto min-w-40 flex-[1_1_12rem] sm:flex-[0_1_12rem]")}
                  aria-label={field.name}
                  value={fieldFilters[field.id] ?? ""}
                  onChange={(event) => setFieldFilters((current) => ({ ...current, [field.id]: event.target.value }))}
                >
                  <option value="">{field.name}: любой</option>
                  {fieldOptions(field).map((option) => (
                    <option key={option} value={option}>
                      {field.name}: {option}
                    </option>
                  ))}
                </select>
              ))}
              <Button variant="outline" disabled={!isFiltered} onClick={resetFilters}>
                <RotateCcw />
                Сбросить
              </Button>
            </div>

            {isPartial && total > 0 ? (
              <p className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Товаров, где есть все слова запроса, нет. Показаны товары, где совпала часть слов.
              </p>
            ) : null}

            <div className="mt-4 overflow-hidden rounded-lg border">
              <div className="overflow-x-auto">
                {/* Narrower screens move the category under the name and drop the date, so the table rarely scrolls. */}
                <table className="w-full min-w-[690px] table-fixed border-collapse bg-white text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="w-[68px] px-3 py-2.5 font-medium">Фото</th>
                      <th className="px-3 py-2.5 font-medium">Товар</th>
                      {showCategoryColumn ? (
                        <th className="hidden w-36 px-3 py-2.5 font-medium min-[1440px]:table-cell">Категория</th>
                      ) : null}
                      <th className="w-[92px] px-3 py-2.5 font-medium">Цена</th>
                      <th className="w-20 px-3 py-2.5 font-medium">Остаток</th>
                      <th className="w-32 px-3 py-2.5 font-medium">Статус</th>
                      <th className="hidden w-36 px-3 py-2.5 font-medium min-[1700px]:table-cell">Обновлено</th>
                      <th className="w-[120px] px-3 py-2.5 text-right font-medium">Действия</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isLoading && products.length === 0 ? (
                      <tr>
                        <td className="px-4 py-10 text-center text-muted-foreground" colSpan={columnCount}>
                          <span className="inline-flex items-center gap-2">
                            <Loader2 className="size-4 animate-spin" />
                            Загрузка товаров
                          </span>
                        </td>
                      </tr>
                    ) : null}
                    {!isLoading && products.length === 0 ? (
                      <tr>
                        <td className="px-4 py-10" colSpan={columnCount}>
                          <EmptyState
                            icon={PackageOpen}
                            title={productCount === 0 && !isFiltered ? "Товары пока не добавлены" : "Товары не найдены"}
                            description="Измените поиск или фильтры, либо добавьте первый товар."
                          />
                        </td>
                      </tr>
                    ) : null}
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

                          return (
                            <tr
                              key={product.id}
                              className={cn("cursor-pointer border-t align-middle transition-colors", getRowClassName(product))}
                              onClick={() => router.push(`/dashboard/products/${product.id}/edit`)}
                            >
                              <td className="px-3 py-2.5">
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
                              <td className="px-3 py-2.5">
                                <Link
                                  href={`/dashboard/products/${product.id}/edit`}
                                  className="block truncate font-medium hover:text-primary"
                                  title={product.name}
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  {product.name}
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
                                    <span className="min-[1440px]:hidden"> · {categoryText(product.category_id)}</span>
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
                              </td>
                              {showCategoryColumn ? (
                                <td className="hidden px-3 py-2.5 min-[1440px]:table-cell">
                                  <span
                                    className="line-clamp-2"
                                    title={product.category_id ? categoryMap.get(product.category_id) : undefined}
                                  >
                                    {categoryText(product.category_id)}
                                  </span>
                                </td>
                              ) : null}
                              <td className="px-3 py-2.5 font-medium">{formatPrice(product.price)}</td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={cn(
                                    "font-medium",
                                    product.stock === 0 && "text-red-700",
                                    product.stock > 0 && product.stock <= 3 && "text-amber-700",
                                  )}
                                >
                                  {formatQuantity(product.stock)}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                <Badge className={statusView.className}>{statusView.label}</Badge>
                              </td>
                              <td className="hidden px-3 py-2.5 text-muted-foreground min-[1700px]:table-cell">
                                {formatDate(product.updated_at)}
                              </td>
                              <td className="px-2 py-2.5">
                                <div className="flex justify-end gap-1 [&>*]:size-8">
                                  <Button
                                    asChild
                                    variant="ghost"
                                    size="icon"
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
                                    className={
                                      botVisible
                                        ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800"
                                        : "text-muted-foreground"
                                    }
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
      </div>

      <Sheet open={isTreeOpen} onOpenChange={setIsTreeOpen}>
        <SheetContent className="w-80 overflow-y-auto p-3 pt-4" closeLabel="Закрыть категории">
          <div className="mb-2 flex min-h-8 items-center gap-3 pl-2 pr-10">
            <SheetTitle className="text-base font-semibold">Категории</SheetTitle>
            {canManageCategories ? (
              <Link href="/dashboard/categories" className="ml-auto text-xs text-primary hover:underline">
                Настроить
              </Link>
            ) : null}
          </div>
          {treePanel(false, (id) => {
            setCategoryId(id);
            setIsTreeOpen(false);
          })}
        </SheetContent>
      </Sheet>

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
