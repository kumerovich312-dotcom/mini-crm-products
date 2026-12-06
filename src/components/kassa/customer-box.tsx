"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search, User, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { cn } from "@/lib/utils";
import type { PosCustomer } from "@/modules/pos/types";

import { fmt, initialsOf, searchCustomers } from "./logic";
import { newId, type TillCustomerChoice } from "./store";

const COLORS = ["bg-blue-500", "bg-pink-500", "bg-emerald-500", "bg-amber-500", "bg-violet-500", "bg-sky-500", "bg-rose-500", "bg-teal-500"];

function Avatar({ name }: { name: string }) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white", COLORS[hash % COLORS.length])}>
      {initialsOf(name)}
    </span>
  );
}

/** «Розничный покупатель» by default; a named customer by name or phone, or a new one: name and phone. */
export function CustomerBox({
  customers,
  value,
  onChange,
  retailId,
}: {
  customers: PosCustomer[];
  value: TillCustomerChoice;
  onChange: (value: TillCustomerChoice) => void;
  retailId: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const named = useMemo(() => customers.filter((customer) => customer.id !== retailId), [customers, retailId]);
  const hits = useMemo(() => searchCustomers(named, query), [named, query]);
  const digits = query.replace(/\D/g, "");

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const reset = () => {
    setQuery("");
    setAdding(false);
    setName("");
    setPhone("");
    setError(null);
  };

  const add = () => {
    const normalized = normalizePhone(phone);
    if (!name.trim()) return setError("Напишите имя.");
    if (!normalized) return setError("Телефон в формате 0555 123 456.");
    const same = named.find((customer) => customer.phone === normalized);
    if (same) {
      onChange({ kind: "existing", id: same.id, name: same.name, phone: same.phone, debt: same.debt });
    } else {
      onChange({ kind: "new", id: newId(), name: name.trim().slice(0, 120), phone: normalized });
    }
    setOpen(false);
    reset();
  };

  const choose = (customer: PosCustomer) => {
    onChange({ kind: "existing", id: customer.id, name: customer.name, phone: customer.phone, debt: customer.debt });
    setOpen(false);
    reset();
  };

  return (
    <div ref={boxRef} className="relative">
      <div className="flex items-center gap-2.5 rounded-xl border bg-slate-50 p-2.5 lg:gap-3 lg:p-3">
        {value.kind === "retail" ? (
          // The receipt is 320 px wide on a tablet upright and a phone: the name needs the room more than the empty picture.
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-400 text-white max-lg:hidden">
            <User className="size-4" />
          </span>
        ) : (
          <Avatar name={value.name} />
        )}
        <div className="min-w-0 flex-1">
          <b className="block text-sm leading-tight">{value.kind === "retail" ? "Розничный покупатель" : value.name}</b>
          <small className="block text-xs text-muted-foreground">
            {value.kind === "retail" ? "без имени и телефона" : value.phone ? formatPhone(value.phone) : "без телефона"}
            {value.kind === "new" ? " · новый клиент" : ""}
            {value.kind === "existing" && value.debt > 0 ? <span className="font-semibold text-red-600"> · должен {fmt(value.debt)}</span> : null}
          </small>
        </div>
        {value.kind !== "retail" ? (
          <button type="button" aria-label="Розничный покупатель" title="Вернуть «Розничный покупатель»" className="rounded p-1 text-muted-foreground hover:bg-white" onClick={() => onChange({ kind: "retail" })}>
            <X className="size-4" />
          </button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          className="h-8 shrink-0 bg-white max-lg:px-2.5 max-lg:[&>svg]:hidden"
          onClick={() => {
            setOpen((current) => !current);
            reset();
          }}
        >
          <Search />
          {value.kind === "retail" ? "Указать" : "Сменить"}
        </Button>
      </div>
      {open ? (
        <div className="absolute inset-x-0 top-0 z-30 overflow-hidden rounded-xl border bg-white shadow-xl">
          <div className="border-b p-2">
            <div className="flex h-10 items-center gap-2 rounded-lg border-2 border-primary px-3">
              <Search className="size-4 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setAdding(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setOpen(false);
                  if (event.key === "Enter" && hits[0]) choose(hits[0]);
                }}
                placeholder="Имя или телефон"
                className="flex-1 bg-transparent text-sm outline-none"
              />
            </div>
          </div>
          <div className="max-h-72 overflow-y-auto">
            {hits.map((customer) => (
              <button key={customer.id} type="button" onClick={() => choose(customer)} className="flex w-full items-center gap-3 border-b px-3 py-2.5 text-left hover:bg-slate-50">
                <Avatar name={customer.name} />
                <span className="min-w-0 flex-1">
                  <b className="flex items-center gap-1.5 truncate text-sm">
                    {customer.name}
                    {customer.vip ? <span className="rounded bg-amber-100 px-1.5 text-[10px] font-bold text-amber-800">VIP</span> : null}
                  </b>
                  <small className="text-xs text-muted-foreground">{customer.phone ? formatPhone(customer.phone) : "без телефона"}</small>
                </span>
                {customer.debt > 0 ? (
                  <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700">должен {fmt(customer.debt)}</span>
                ) : customer.purchases > 0 ? (
                  <small className="text-right text-[11px] text-muted-foreground">{customer.purchases} покуп.</small>
                ) : null}
              </button>
            ))}
            {hits.length === 0 && query.trim() ? <p className="px-3 py-3 text-sm text-muted-foreground">Такого клиента нет.</p> : null}
          </div>
          {adding ? (
            <div className="space-y-2 border-t bg-slate-50 p-3">
              <div className="grid grid-cols-2 gap-2">
                <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Имя" autoFocus className="bg-white" />
                <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="0555 123 456" className="bg-white" inputMode="tel" />
              </div>
              {error ? <p className="text-xs text-red-600">{error}</p> : null}
              <Button className="w-full" onClick={add}>
                Добавить
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAdding(true);
                if (digits.length >= 3) setPhone(query.trim());
                else if (query.trim()) setName(query.trim());
              }}
              className="flex w-full items-center gap-2 border-t px-3 py-2.5 text-left text-sm font-medium text-primary hover:bg-blue-50"
            >
              <Plus className="size-4" />
              {digits.length >= 3 ? `Новый клиент с номером ${query.trim()}` : query.trim() ? `Новый клиент «${query.trim()}»` : "Новый клиент"}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
