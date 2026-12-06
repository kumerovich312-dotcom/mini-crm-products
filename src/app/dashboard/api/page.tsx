"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Copy, PlayCircle, ShieldCheck } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { logAppError } from "@/lib/errors";

const baseEndpoint = "http://localhost:3001/api/public/products";

const endpoints = [
  { method: "GET", path: "/api/public/products", description: "активные товары в наличии и услуги" },
  {
    method: "GET",
    path: "/api/public/products?query=балгарка макита",
    description: "поиск: формы слов, опечатки, синонимы магазина, артикул и штрих-код; лучшие совпадения первыми",
  },
  { method: "GET", path: "/api/public/products?category=инструменты", description: "категория по названию или коду, с подкатегориями" },
  { method: "GET", path: "/api/public/products?price_min=1000&price_max=5000", description: "цена от и до" },
  {
    method: "GET",
    path: "/api/public/products?field.memory=256&field.color=черный",
    description: "характеристики по ключу; значения вариантов — только в наличии",
  },
  { method: "GET", path: "/api/public/products?sku=JWL-00124", description: "точный артикул товара или варианта" },
  { method: "GET", path: "/api/public/products?barcode=2000000000015", description: "точный штрих-код" },
  { method: "GET", path: "/api/public/products/[id]", description: "один товар по ID" },
];

const curlExample = `curl -X GET "${baseEndpoint}" \\
  -H "Accept: application/json"`;

const responseJson = `{
  "products": [
    {
      "id": "...",
      "sku": "JWL-00124",
      "name": "Золотое кольцо",
      "kind": "goods",
      "category": {
        "id": "...",
        "name": "Кольца",
        "code": "001"
      },
      "price": 24500,
      "price_at_sale": false,
      "stock": 2,
      "available": true,
      "status": "active",
      "description": "...",
      "keywords": ["кольцо", "золото"],
      "custom_fields": {
        "proba": "585",
        "weight": "3.2",
        "stone": "Фианит"
      },
      "media": [
        {
          "type": "photo",
          "url": "...",
          "thumbnail_url": "..."
        }
      ],
      "barcode": null,
      "variants": [
        {
          "sku": "JWL-00124-17",
          "barcode": "2000000000015",
          "title": "17",
          "options": { "size": "17" },
          "price": 24500,
          "stock": 1
        },
        {
          "sku": "JWL-00124-18",
          "barcode": "2000000000022",
          "title": "18",
          "options": { "size": "18" },
          "price": 25500,
          "stock": 1
        }
      ]
    }
  ]
}`;

function CodeBlock({ children }: { children: string }) {
  return (
    // Long lines wrap inside the block (a URL may break anywhere): on a phone nothing is hidden behind a sideways scroll.
    <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border bg-slate-950 p-3 text-[13px] leading-6 text-slate-100 [overflow-wrap:anywhere] sm:p-4 sm:text-sm">
      <code>{children}</code>
    </pre>
  );
}

export default function ApiPage() {
  const [testResponse, setTestResponse] = useState("");
  const [isTesting, setIsTesting] = useState(false);

  const endpointList = useMemo(() => endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`).join("\n"), []);

  async function copyText(value: string, message: string) {
    await navigator.clipboard.writeText(value);
    alert(message);
  }

  async function testApi() {
    setIsTesting(true);
    setTestResponse("");

    try {
      const response = await fetch("/api/public/products");
      const data = await response.json();

      setTestResponse(JSON.stringify(data, null, 2));
    } catch (error) {
      logAppError("Dashboard API test error", error);
      setTestResponse(JSON.stringify({ error: "Не удалось проверить API" }, null, 2));
    } finally {
      setIsTesting(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Боты и API"
        description="Доступ к каталогу для внешнего бота: только чтение."
        hint={
          <>
            <p>API пока работает без API key и авторизации. Доступ только на чтение.</p>
            <p>API отдаёт только товары со status = active и is_visible_in_api = true.</p>
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
        <Card>
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <CardTitle>Базовый endpoint</CardTitle>
                <CardDescription>Используйте этот адрес для подключения внешнего AI-бота.</CardDescription>
              </div>
              <Badge className="shrink-0 gap-1 bg-emerald-50 text-emerald-700">
                <CheckCircle2 className="size-3" />
                GET
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col gap-3 rounded-lg border bg-white p-4 md:flex-row md:items-center md:justify-between">
              {/* The whole address is readable: it wraps instead of being cut with «…». */}
              <code className="min-w-0 break-all text-sm">{baseEndpoint}</code>
              <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copyText(baseEndpoint, "Endpoint скопирован.")}>
                <Copy />
                Скопировать
              </Button>
            </div>
            <Button onClick={() => void testApi()} disabled={isTesting}>
              <PlayCircle />
              {isTesting ? "Проверяем" : "Проверить API"}
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Ограничения ответа</CardTitle>
            <CardDescription>Что именно видит внешний AI-бот.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="rounded-lg border bg-blue-50 p-4 text-blue-700">
              <div className="flex items-center gap-2 text-sm font-medium">
                <ShieldCheck className="size-4" />
                Только чтение
              </div>
              <p className="mt-1 text-sm">API не создает, не изменяет и не удаляет товары.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                ["Статус", "active"],
                ["Видимость API", "is_visible_in_api = true"],
                ["Auth", "не используется"],
                ["API key", "пока не нужен"],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border bg-white p-3 sm:p-4">
                  <p className="text-sm text-muted-foreground">{label}</p>
                  <p className="mt-1 text-sm font-semibold [overflow-wrap:anywhere]">{value}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card>
          <CardHeader>
            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
              <div>
                <CardTitle>Endpoint’ы</CardTitle>
                <CardDescription>Реальные GET endpoints публичного каталога.</CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={() => void copyText(endpointList, "Endpoint’ы скопированы.")}>
                <Copy />
                Скопировать
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {endpoints.map((endpoint) => (
              // The address wraps instead of being cut; it stands beside its note only where the card is wide enough for both.
              <div
                key={endpoint.path}
                className="flex flex-col gap-2 rounded-lg border bg-white p-3 sm:p-4 md:flex-row md:items-start md:justify-between md:gap-4 xl:flex-col xl:gap-2 2xl:flex-row 2xl:gap-4"
              >
                <div className="flex min-w-0 items-start gap-3 md:basis-1/2 xl:basis-auto 2xl:basis-1/2">
                  <Badge className="shrink-0 bg-emerald-50 text-emerald-700">{endpoint.method}</Badge>
                  <code className="min-w-0 break-all text-sm">{endpoint.path}</code>
                </div>
                <p className="text-sm text-muted-foreground md:basis-1/2 xl:basis-auto 2xl:basis-1/2">{endpoint.description}</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
              <div>
                <CardTitle>Curl пример</CardTitle>
                <CardDescription>Минимальная проверка из терминала.</CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={() => void copyText(curlExample, "Curl пример скопирован.")}>
                <Copy />
                Скопировать
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <CodeBlock>{curlExample}</CodeBlock>
          </CardContent>
        </Card>
      </div>

      {testResponse ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Ответ проверки API</CardTitle>
            <CardDescription>
              Результат <code>fetch(&quot;/api/public/products&quot;)</code>.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CodeBlock>{testResponse}</CodeBlock>
          </CardContent>
        </Card>
      ) : null}

      <Card className="mt-6">
        <CardHeader>
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <CardTitle>Пример ответа JSON</CardTitle>
              <CardDescription>
                Товар с keywords, custom_fields, media и variants. У товара без вариантов variants пустой,
                а штрих-код — в поле barcode; у товара с вариантами штрих-код у каждого варианта. Поиск по sku и
                barcode находит товар и по коду варианта. Поле kind: goods — товар, service — услуга (доставка,
                установка, ремонт). У услуги остатка нет: stock = null, available = true, barcode = null, variants
                пустой. price_at_sale = true — цену услуги называют при продаже, price тогда только ориентир.
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => void copyText(responseJson, "JSON пример скопирован.")}>
              <Copy />
              Скопировать
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <CodeBlock>{responseJson}</CodeBlock>
        </CardContent>
      </Card>
    </>
  );
}
