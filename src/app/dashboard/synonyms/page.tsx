"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Edit3, Loader2, Plus, Search, Trash2, X } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatQuantity } from "@/modules/catalog/variant-helpers";
import {
  checkProductSearch,
  deleteSynonymGroup,
  loadSynonymGroups,
  saveSynonymGroup,
  type SearchCheckResult,
  type SynonymGroup,
} from "@/modules/catalog/synonyms.actions";

// A brand in two alphabets and folk names for the proper word, from different trades.
const EXAMPLES = ["самсунг, samsung", "болгарка, УШМ", "памперсы, подгузники"];

export default function SynonymsPage() {
  const [groups, setGroups] = useState<SynonymGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [newWords, setNewWords] = useState("");
  const [isSavingNew, setIsSavingNew] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editWords, setEditWords] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [checkQuery, setCheckQuery] = useState("");
  const [checkResult, setCheckResult] = useState<SearchCheckResult | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  const loadGroups = useCallback(async () => {
    setIsLoading(true);
    const result = await loadSynonymGroups();
    if (result.ok) {
      setGroups(result.data);
      setPageError(null);
    } else {
      setPageError(result.error);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  async function addGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSavingNew(true);
    setPageError(null);
    const result = await saveSynonymGroup({ words: newWords });
    setIsSavingNew(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setGroups((current) => [...current, result.data]);
    setNewWords("");
  }

  function startEdit(group: SynonymGroup) {
    setEditingId(group.id);
    setEditWords(group.words.join(", "));
    setDeletingId(null);
    setPageError(null);
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingId) return;
    setIsSavingEdit(true);
    setPageError(null);
    const result = await saveSynonymGroup({ groupId: editingId, words: editWords });
    setIsSavingEdit(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setGroups((current) => current.map((group) => (group.id === result.data.id ? result.data : group)));
    setEditingId(null);
  }

  async function removeGroup(group: SynonymGroup) {
    setPageError(null);
    const result = await deleteSynonymGroup(group.id);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setGroups((current) => current.filter((item) => item.id !== group.id));
    setDeletingId(null);
  }

  async function runCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsChecking(true);
    const result = await checkProductSearch(checkQuery);
    setIsChecking(false);
    if (!result.ok) {
      setPageError(result.error);
      return;
    }
    setCheckResult(result.data);
  }

  return (
    <>
      <PageHeader
        title="Синонимы поиска"
        back={{ href: "/dashboard/products", label: "Товары" }}
        description="Слова, которые покупатели пишут по-разному. Поиск в панели, боты и API находят товар по любому слову группы."
      />

      {pageError ? (
        <Card className="mb-6 border-red-100 bg-red-50">
          <CardContent className="p-5 text-sm text-red-700" role="alert">
            {pageError}
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <Card>
          <CardHeader>
            <CardTitle>Группы синонимов</CardTitle>
            <CardDescription>
              Формы слов («чайник», «чайники») и опечатки («чяйник») поиск понимает сам — их добавлять не нужно.
              Сюда — разные слова об одном: бренд по-русски и по-английски, народные названия.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* On a phone the button takes its own full row: beside the input it would cut the hint in the field. */}
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={addGroup}>
              <Input
                className="sm:min-w-0 sm:flex-1"
                placeholder="Через запятую: самсунг, samsung"
                aria-label="Новая группа синонимов"
                value={newWords}
                onChange={(event) => setNewWords(event.target.value)}
              />
              <Button type="submit" disabled={isSavingNew || !newWords.trim()}>
                {isSavingNew ? <Loader2 className="animate-spin" /> : <Plus />}
                Добавить
              </Button>
            </form>

            {isLoading ? (
              <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Загрузка
              </p>
            ) : groups.length === 0 ? (
              <div className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
                <p>Синонимов пока нет. Например:</p>
                <ul className="mt-2 sm:space-y-1">
                  {EXAMPLES.map((example) => (
                    <li key={example}>
                      <button
                        type="button"
                        className="py-1.5 text-left text-primary underline-offset-2 hover:underline sm:py-0"
                        onClick={() => setNewWords(example)}
                      >
                        {example}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <ul className="divide-y rounded-lg border">
                {groups.map((group) => (
                  <li key={group.id} className="px-4 py-3">
                    {editingId === group.id ? (
                      <form className="flex flex-wrap items-center gap-2" onSubmit={saveEdit}>
                        <Input
                          className="w-full sm:w-auto sm:min-w-56 sm:flex-1"
                          aria-label="Слова группы через запятую"
                          autoFocus
                          value={editWords}
                          onChange={(event) => setEditWords(event.target.value)}
                        />
                        <Button type="submit" size="sm" className="flex-1 sm:flex-none" disabled={isSavingEdit}>
                          {isSavingEdit ? <Loader2 className="animate-spin" /> : <Check />}
                          Сохранить
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="flex-1 sm:flex-none"
                          onClick={() => setEditingId(null)}
                        >
                          <X />
                          Отмена
                        </Button>
                      </form>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                          {group.words.map((word) => (
                            <Badge key={word} className="max-w-full break-words bg-blue-50 text-blue-700">
                              {word}
                            </Badge>
                          ))}
                        </div>
                        {deletingId === group.id ? (
                          // Its own row on a phone: beside the words it would leave them no room.
                          <div className="flex w-full items-center justify-end gap-2 text-sm sm:w-auto">
                            <span className="text-muted-foreground">Удалить группу?</span>
                            <Button
                              size="sm"
                              className="bg-red-600 text-white hover:bg-red-700"
                              onClick={() => void removeGroup(group)}
                            >
                              Удалить
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setDeletingId(null)}>
                              Нет
                            </Button>
                          </div>
                        ) : (
                          <div className="flex gap-1 [&>*]:size-9 sm:[&>*]:size-8">
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Изменить: ${group.words.join(", ")}`}
                              title="Изменить"
                              onClick={() => startEdit(group)}
                            >
                              <Edit3 />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Удалить: ${group.words.join(", ")}`}
                              title="Удалить"
                              onClick={() => {
                                setDeletingId(group.id);
                                setEditingId(null);
                              }}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Проверить поиск</CardTitle>
            <CardDescription>Что найдут список товаров, бот и API по такому запросу.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <form className="flex gap-2" onSubmit={runCheck}>
              <Input
                placeholder="балгарка макита 125"
                aria-label="Запрос для проверки"
                value={checkQuery}
                onChange={(event) => setCheckQuery(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={isChecking || !checkQuery.trim()}>
                {isChecking ? <Loader2 className="animate-spin" /> : <Search />}
                Найти
              </Button>
            </form>
            {checkResult ? (
              <div className="space-y-2 text-sm" aria-live="polite">
                <p className="text-muted-foreground">
                  {checkResult.total === 0
                    ? "Ничего не найдено."
                    : `Найдено: ${checkResult.total}${checkResult.total > checkResult.products.length ? `, первые ${checkResult.products.length}` : ""}.`}
                  {checkResult.partial ? " Товаров со всеми словами нет — показаны те, где совпала часть." : ""}
                </p>
                {checkResult.products.length > 0 ? (
                  <ol className="divide-y rounded-lg border">
                    {checkResult.products.map((product) => (
                      <li key={product.id} className="flex items-center justify-between gap-3 px-3 py-2">
                        <Link className="line-clamp-2 min-w-0 break-words hover:underline" href={`/dashboard/products/${product.id}/edit`}>
                          {product.name}
                        </Link>
                        <span className="shrink-0 whitespace-nowrap font-mono text-xs text-muted-foreground">
                          {/* A service has no stock: not «0 шт.». */}
                          {product.sku} · {product.kind === "service" ? "услуга" : `${formatQuantity(product.stock)} шт.`}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
