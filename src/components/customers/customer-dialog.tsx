"use client";

import { useRef, useState, useTransition } from "react";
import { Loader2, MapPin, Plus, Trash2, UserRound } from "lucide-react";

import { Field } from "@/components/money/money-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { saveCustomer } from "@/modules/customers/customers.actions";
import { CUSTOMER_SOURCES, CUSTOMER_SOURCE_LABELS, type CustomerCard } from "@/modules/customers/types";

const MAX_ADDRESSES = 10;

type AddressRow = { key: number; address: string; label: string };

/** Add a customer (from the list) or change one (from the card). */
export function CustomerDialog({
  customer,
  managers,
  onClose,
  onDone,
}: {
  customer: CustomerCard | null;
  /** People to pick as the manager; without them the field is not shown. */
  managers?: Array<{ id: string; name: string }>;
  onClose: () => void;
  onDone: (id: string, text: string) => void;
}) {
  const nextKey = useRef(0);
  const row = (address = "", label = ""): AddressRow => ({ key: nextKey.current++, address, label });

  const [name, setName] = useState(customer?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ? formatPhone(customer.phone) : "");
  const [instagram, setInstagram] = useState(customer?.instagram ? `@${customer.instagram}` : "");
  const [telegram, setTelegram] = useState(customer?.telegram ? `@${customer.telegram}` : "");
  const [birthday, setBirthday] = useState(customer?.birthday ?? "");
  const [vip, setVip] = useState(customer?.vip ?? false);
  const [source, setSource] = useState<string>(customer?.source ?? "");
  const [managerId, setManagerId] = useState(customer?.managerId ?? "");
  const [addresses, setAddresses] = useState<AddressRow[]>(() =>
    (customer?.addresses ?? []).map((item) => row(item.address, item.label ?? "")),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();

  // The current manager stays in the list even when they no longer have access.
  const managerOptions =
    managers && customer?.managerId && !managers.some((person) => person.id === customer.managerId)
      ? [...managers, { id: customer.managerId, name: customer.managerName ?? "Прежний менеджер" }]
      : (managers ?? []);
  // A new customer needs a phone; a saved one keeps the phone it has.
  const phoneRequired = !customer || Boolean(customer.phone);

  function changeAddress(key: number, patch: Partial<AddressRow>) {
    setAddresses((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  function submit() {
    setError(null);
    if (!name.trim()) return setError("Укажите имя клиента.");
    if (!phone.trim() && phoneRequired) return setError("Укажите телефон клиента.");
    if (phone.trim() && !normalizePhone(phone)) return setError("Телефон: например 0555 123 456 или +996 555 123 456.");
    startTransition(async () => {
      const result = await saveCustomer({
        id: customer?.id ?? null,
        name,
        phone,
        instagram: instagram.trim() || null,
        telegram: telegram.trim() || null,
        birthday: birthday || null,
        vip,
        source: source || null,
        managerId: managers ? managerId || null : (customer?.managerId ?? null),
        addresses: addresses
          .filter((item) => item.address.trim())
          .map((item) => ({ address: item.address, label: item.label.trim() || null })),
      });
      if (!result.ok) return setError(result.error);
      onDone(result.data.id, customer ? `Клиент «${name.trim()}» сохранён.` : `Клиент «${name.trim()}» добавлен.`);
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <UserRound className="size-5 text-primary" />
            {customer ? "Клиент" : "Новый клиент"}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">Один телефон — один клиент. Покупки, заказы и долг собираются в карточке сами.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            className="space-y-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Field label="Имя">
              <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Жылдыз Абдыкадырова" autoFocus aria-label="Имя" maxLength={120} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={phoneRequired ? "Телефон" : "Телефон (необязательно)"}>
                <Input
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  onBlur={() => {
                    const normalized = normalizePhone(phone);
                    if (normalized) setPhone(formatPhone(normalized));
                  }}
                  inputMode="tel"
                  placeholder="0700 551 203"
                  aria-label="Телефон"
                />
              </Field>
              <Field label="День рождения">
                <Input type="date" value={birthday} onChange={(event) => setBirthday(event.target.value)} aria-label="День рождения" />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Instagram">
                <Input value={instagram} onChange={(event) => setInstagram(event.target.value)} placeholder="@jyldyz.a" aria-label="Instagram" maxLength={61} />
              </Field>
              <Field label="Telegram">
                <Input value={telegram} onChange={(event) => setTelegram(event.target.value)} placeholder="@jyldyz" aria-label="Telegram" maxLength={61} />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Откуда пришёл">
                <select value={source} onChange={(event) => setSource(event.target.value)} className={selectClassName} aria-label="Откуда пришёл">
                  <option value="">Не указано</option>
                  {CUSTOMER_SOURCES.map((item) => (
                    <option key={item} value={item}>
                      {CUSTOMER_SOURCE_LABELS[item]}
                    </option>
                  ))}
                </select>
              </Field>
              {managers ? (
                <Field label="Менеджер">
                  <select value={managerId} onChange={(event) => setManagerId(event.target.value)} className={selectClassName} aria-label="Менеджер">
                    <option value="">Без менеджера</option>
                    {managerOptions.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border bg-slate-50 px-3 py-2.5">
              <div>
                <span className="block font-medium">VIP-клиент</span>
                <span className="block text-xs text-muted-foreground">Отмечен в списке и в заказах, есть отдельный фильтр.</span>
              </div>
              <Switch checked={vip} onCheckedChange={setVip} aria-label="VIP-клиент" />
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">Адреса доставки</span>
              {addresses.length === 0 ? <p className="text-xs text-muted-foreground">Адресов нет — добавьте, если клиент заказывает доставку.</p> : null}
              {addresses.map((item, index) => (
                // A phone: the address takes the whole row, its label and the bin go under it.
                <div key={item.key} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-2 sm:flex">
                  <MapPin className="mt-3 size-4 shrink-0 text-muted-foreground" />
                  <Input
                    value={item.address}
                    onChange={(event) => changeAddress(item.key, { address: event.target.value })}
                    placeholder="мкр. Восток-5, д. 14, кв. 22"
                    aria-label={`Адрес ${index + 1}`}
                    maxLength={300}
                    className="col-span-2 min-w-0 sm:flex-1"
                  />
                  <Input
                    value={item.label}
                    onChange={(event) => changeAddress(item.key, { label: event.target.value })}
                    placeholder="дом, работа"
                    aria-label={`Подпись адреса ${index + 1}`}
                    maxLength={40}
                    className="col-start-2 sm:w-32"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0 text-muted-foreground hover:text-red-600"
                    onClick={() => setAddresses((current) => current.filter((other) => other.key !== item.key))}
                    aria-label={`Убрать адрес ${index + 1}`}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
              {addresses.length < MAX_ADDRESSES ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setAddresses((current) => [...current, row()])}>
                  <Plus />
                  Адрес
                </Button>
              ) : null}
            </div>

            {error ? (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                {error}
              </p>
            ) : null}
            <button type="submit" className="hidden" />
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {customer ? "Сохранить" : "Добавить"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
