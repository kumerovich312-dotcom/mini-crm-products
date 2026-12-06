"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  Clock3,
  FileSpreadsheet,
  KeyRound,
  Layers3,
  Loader2,
  PackageMinus,
  PackageX,
  PlusCircle,
} from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { Product } from "@/types/database";

import {
  getDashboardSummary,
  type DashboardImport,
  type DashboardProduct,
  type DashboardStats,
} from "@/modules/dashboard/summary.actions";

const emptyStats: DashboardStats = {
  totalProducts: 0,
  inStock: 0,
  lowStock: 0,
  outOfStock: 0,
  lastUpdatedAt: null,
};

const quickActions = [
  {
    title: "Добавить товар",
    description: "Создать карточку товара вручную",
    href: "/dashboard/products/new",
    icon: PlusCircle,
  },
  {
    title: "Импорт товаров",
    description: "Загрузить Excel или CSV",
    href: "/dashboard/import",
    icon: FileSpreadsheet,
  },
  {
    title: "Категории",
    description: "Настроить категории и коды",
    href: "/dashboard/categories",
    icon: Layers3,
  },
  {
    title: "API для ИИ",
    description: "Проверить read-only доступ",
    href: "/dashboard/api",
    icon: KeyRound,
  },
];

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
  }).format(new Date(value));
}

function statusClass(status: string) {
  if (status === "completed" || status === "active") {
    return "bg-emerald-50 text-emerald-700";
  }

  if (status === "failed" || status === "validating") {
    return "bg-amber-50 text-amber-700";
  }

  if (status === "out_of_stock") {
    return "bg-red-50 text-red-700";
  }

  return "bg-slate-100 text-slate-700";
}

function importStatusLabel(status: string) {
  if (status === "completed") {
    return "Готово";
  }

  if (status === "failed") {
    return "С ошибками";
  }

  if (status === "validating") {
    return "Проверка";
  }

  return status;
}

function productStatusLabel(status: Product["status"]) {
  if (status === "active") {
    return "Активен";
  }

  if (status === "hidden") {
    return "Скрыт";
  }

  if (status === "draft") {
    return "Черновик";
  }

  return "Нет в наличии";
}

export default function DashboardPage() {
  const [stats, setStats] = useState<DashboardStats>(emptyStats);
  const [products, setProducts] = useState<DashboardProduct[]>([]);
  const [imports, setImports] = useState<DashboardImport[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);

    const result = await getDashboardSummary();

    if (!result.ok) {
      setPageError(result.error);
      setStats(emptyStats);
      setProducts([]);
      setImports([]);
      setIsLoading(false);
      return;
    }

    setStats(result.data.stats);
    setProducts(result.data.recentProducts);
    setImports(result.data.recentImports);
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const kpis = useMemo(
    () => [
      {
        label: "Всего товаров",
        value: String(stats.totalProducts),
        description: "В каталоге компании",
        icon: Boxes,
      },
      {
        label: "В наличии",
        value: String(stats.inStock),
        description: "Товары с остатком больше 0",
        icon: CheckCircle2,
      },
      {
        label: "Мало в наличии",
        value: String(stats.lowStock),
        description: "На минимуме или 1–3 шт.",
        icon: PackageMinus,
      },
      {
        label: "Нет в наличии",
        value: String(stats.outOfStock),
        description: "Нужно проверить остатки",
        icon: PackageX,
      },
      {
        label: "Последнее обновление",
        value: stats.lastUpdatedAt ? formatDate(stats.lastUpdatedAt) : "Пока нет",
        description: "Последнее изменение товара",
        icon: Clock3,
      },
    ],
    [stats],
  );

  return (
    <>
      <PageHeader
        title="Главная"
        description="Товары, остатки и последние импорты."
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700">{pageError}</CardContent>
        </Card>
      ) : null}

      {/*
        Five in a row only from 1440 px — narrower, five cards squeeze their text into a column of short lines.
        Before that two per row (three from lg), and the last card takes two cells so the grid has no hole.
      */}
      <section className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 min-[1440px]:grid-cols-5">
        {kpis.map((kpi, index) => {
          const Icon = kpi.icon;

          return (
            <Card key={kpi.label} className={cn(index === kpis.length - 1 && "col-span-2 min-[1440px]:col-span-1")}>
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">{kpi.label}</p>
                    <p className="mt-1 whitespace-nowrap text-2xl font-semibold tracking-normal">{isLoading ? "..." : kpi.value}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{kpi.description}</p>
                  </div>
                  {/* A phone's half-width card has no room for the icon beside the text. */}
                  <div className="hidden size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground sm:flex">
                    <Icon className="size-5" />
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </section>

      <section className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Быстрые действия</CardTitle>
            <CardDescription>Основные действия для ведения товарного каталога.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {quickActions.map((action) => {
              const Icon = action.icon;

              return (
                <Link
                  key={action.href}
                  href={action.href}
                  className="group flex items-center gap-3 rounded-lg border bg-white p-3 transition-colors hover:border-primary/40 hover:bg-blue-50/50 sm:block sm:p-4"
                >
                  {/* A phone: one compact row — icon, text, arrow. From sm: the tile as designed. */}
                  <div className="flex shrink-0 items-start justify-between gap-3">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Icon className="size-5" />
                    </div>
                    <ArrowRight className="hidden size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary sm:block" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold sm:mt-4">{action.title}</h3>
                    <p className="mt-0.5 text-sm text-muted-foreground sm:mt-1">{action.description}</p>
                  </div>
                  <ArrowRight className="size-4 shrink-0 text-muted-foreground sm:hidden" />
                </Link>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="min-w-0">
              <CardTitle>Недавние импорты</CardTitle>
              <CardDescription>Последние загрузки Excel/CSV и результат обработки.</CardDescription>
            </div>
            <Button asChild variant="outline" size="sm" className="shrink-0">
              <Link href="/dashboard/import">Открыть импорт</Link>
            </Button>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-lg border">
              {/*
                The date is a column only where the card is wide (a tablet, or the desktop from 1440 px); in a narrow card
                it goes under the file name. A phone also puts the errors under the count of products.
              */}
              <table className="w-full border-collapse bg-white text-sm">
                <thead className="whitespace-nowrap bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-3 font-medium sm:px-4">Файл</th>
                    <th className="hidden px-4 py-3 font-medium md:table-cell xl:hidden min-[1440px]:table-cell">Дата</th>
                    <th className="px-3 py-3 font-medium sm:px-4">Статус</th>
                    <th className="px-3 py-3 font-medium sm:px-4">Товары</th>
                    <th className="hidden px-4 py-3 font-medium sm:table-cell">Ошибки</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td className="px-4 py-8 text-center text-muted-foreground" colSpan={5}>
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="size-4 animate-spin" />
                          Загрузка
                        </span>
                      </td>
                    </tr>
                  ) : null}
                  {!isLoading && imports.length === 0 ? (
                    <tr>
                      <td className="px-4 py-8 text-center text-muted-foreground" colSpan={5}>
                        Импортов пока нет
                      </td>
                    </tr>
                  ) : null}
                  {!isLoading
                    ? imports.map((item) => (
                        <tr key={item.id} className="border-t">
                          <td className="w-full px-3 py-3 font-medium sm:w-auto sm:px-4">
                            <span className="line-clamp-2 [overflow-wrap:anywhere]">{item.file_name}</span>
                            <span className="block whitespace-nowrap text-xs font-normal text-muted-foreground md:hidden xl:block min-[1440px]:hidden">
                              {formatDate(item.created_at)}
                            </span>
                          </td>
                          <td className="hidden whitespace-nowrap px-4 py-3 text-muted-foreground md:table-cell xl:hidden min-[1440px]:table-cell">
                            {formatDate(item.created_at)}
                          </td>
                          <td className="px-3 py-3 sm:px-4">
                            <Badge className={cn("whitespace-nowrap", statusClass(item.status))}>{importStatusLabel(item.status)}</Badge>
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 sm:px-4">
                            {item.success_rows}
                            {item.error_rows > 0 ? (
                              <span className="flex items-center gap-1 text-xs text-amber-700 sm:hidden">
                                <AlertTriangle className="size-3.5" />
                                ошибок: {item.error_rows}
                              </span>
                            ) : null}
                          </td>
                          <td className="hidden px-4 py-3 sm:table-cell">
                            <span className={cn(item.error_rows > 0 && "inline-flex items-center gap-1 text-amber-700")}>
                              {item.error_rows > 0 ? <AlertTriangle className="size-4" /> : null}
                              {item.error_rows}
                            </span>
                          </td>
                        </tr>
                      ))
                    : null}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </section>

      <Card className="mt-6">
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="min-w-0">
            <CardTitle>Последние товары</CardTitle>
            <CardDescription>Свежие карточки товара с ценой, остатком и статусом видимости.</CardDescription>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0">
            <Link href="/dashboard/products">Все товары</Link>
          </Button>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-lg border">
            {/*
              A phone: the name (SKU, category and status under it) and the price with the stock under it.
              From sm the stock and the status are columns; from lg the SKU and the category too.
            */}
            <table className="w-full border-collapse bg-white text-sm">
              <thead className="whitespace-nowrap bg-slate-50 text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="hidden px-4 py-3 font-medium lg:table-cell">SKU</th>
                  <th className="px-3 py-3 font-medium sm:px-4">Название</th>
                  <th className="hidden px-4 py-3 font-medium lg:table-cell">Категория</th>
                  <th className="px-3 py-3 text-right font-medium sm:px-4 sm:text-left">Цена</th>
                  <th className="hidden px-4 py-3 font-medium sm:table-cell">Остаток</th>
                  <th className="hidden px-4 py-3 font-medium sm:table-cell">Статус</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td className="px-4 py-8 text-center text-muted-foreground" colSpan={6}>
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="size-4 animate-spin" />
                        Загрузка товаров
                      </span>
                    </td>
                  </tr>
                ) : null}
                {!isLoading && products.length === 0 ? (
                  <tr>
                    <td className="px-4 py-8 text-center text-muted-foreground" colSpan={6}>
                      Товары пока не добавлены
                    </td>
                  </tr>
                ) : null}
                {!isLoading
                  ? products.map((product) => (
                      <tr key={product.id} className="border-t">
                        <td className="hidden px-4 py-3 font-mono text-xs text-muted-foreground lg:table-cell">{product.sku}</td>
                        <td className="px-3 py-3 font-medium sm:px-4">
                          <span className="line-clamp-2 [overflow-wrap:anywhere]">{product.name}</span>
                          <span className="block text-xs font-normal text-muted-foreground [overflow-wrap:anywhere] lg:hidden">
                            {product.sku} · {product.category_name ?? "Без категории"}
                          </span>
                          <div className="mt-1 sm:hidden">
                            <Badge className={cn("whitespace-nowrap", statusClass(product.status))}>{productStatusLabel(product.status)}</Badge>
                          </div>
                        </td>
                        <td className="hidden px-4 py-3 lg:table-cell">
                          {product.category_name ?? "Без категории"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right align-top sm:px-4 sm:text-left sm:align-middle">
                          {formatPrice(product.price)} KGS
                          {/* A service has no stock: «услуга» instead of a zero that reads as "none left". */}
                          <span className="block text-xs text-muted-foreground sm:hidden">
                            {product.kind === "service" ? "услуга" : `остаток ${product.stock}`}
                          </span>
                        </td>
                        <td className="hidden px-4 py-3 sm:table-cell">
                          {product.kind === "service" ? <span className="text-muted-foreground">услуга</span> : product.stock}
                        </td>
                        <td className="hidden px-4 py-3 sm:table-cell">
                          <Badge className={cn("whitespace-nowrap", statusClass(product.status))}>{productStatusLabel(product.status)}</Badge>
                        </td>
                      </tr>
                    ))
                  : null}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
