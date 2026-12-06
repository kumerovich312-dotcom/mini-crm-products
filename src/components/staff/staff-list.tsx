"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, MoreHorizontal, Phone, Search, UserRound } from "lucide-react";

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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Switch } from "@/components/ui/switch";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { ROLE_LABELS, type Role } from "@/server/permissions";
import {
  changeEmployeeRole,
  closeEmployeeAccess,
  fireEmployee,
  makeEmployeeLink,
  openEmployeeAccess,
  rehireEmployee,
  saveEmployee,
  type StaffPageData,
} from "@/modules/staff/staff.actions";
import type { EmployeeInput, EmployeeRow, InviteLink, PointOption } from "@/modules/staff/types";
import {
  AccessBadge,
  Avatar,
  Field,
  FireDialog,
  InviteDialog,
  RoleBadge,
  RoleDialog,
  RoleSelect,
  accessNote,
} from "@/components/staff/staff-parts";

type Tab = "working" | "fired" | "all";

type Pending =
  | { kind: "invite"; employee: { fullName: string; phone: string | null }; invite: InviteLink; passwordOnly: boolean; title?: string }
  | { kind: "fire"; employee: EmployeeRow }
  | { kind: "role"; employee: EmployeeRow; mode: "change" | "grant" }
  | null;

export function StaffList({ data, today, openNew }: { data: StaffPageData; today: string; openNew: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("working");
  const [query, setQuery] = useState("");
  const [point, setPoint] = useState("");
  const [role, setRole] = useState("");
  const [creating, setCreating] = useState(openNew && data.canManage);
  const [pending, setPending] = useState<Pending>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  // «Добавить сотрудника» in the page header is a link to ?new=1.
  useEffect(() => {
    if (openNew && data.canManage) setCreating(true);
  }, [openNew, data.canManage]);

  function closeCreating() {
    setCreating(false);
    router.replace("/dashboard/staff", { scroll: false });
  }

  const working = data.rows.filter((row) => !row.firedOn);
  const fired = data.rows.length - working.length;

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const digits = query.replace(/\D/g, "");
    return data.rows.filter((row) => {
      if (tab === "working" && row.firedOn) return false;
      if (tab === "fired" && !row.firedOn) return false;
      if (point === "none" ? row.warehouseId !== null : point && row.warehouseId !== point) return false;
      if (role === "none" ? row.role !== null : role && row.role !== role) return false;
      if (words.length) {
        const name = `${row.fullName} ${row.position ?? ""}`.toLowerCase();
        const byName = words.every((word) => name.includes(word));
        const byPhone = digits.length >= 3 && (row.phone ?? "").includes(digits);
        if (!byName && !byPhone) return false;
      }
      return true;
    });
  }, [data.rows, tab, query, point, role]);

  async function act(run: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string): Promise<string | null> {
    const result = await run();
    if (!result.ok) return result.error;
    if (done) setNotice({ text: done });
    router.refresh();
    return null;
  }

  async function quick(run: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    const problem = await act(run, done);
    if (problem) setNotice({ text: problem, error: true });
  }

  async function link(employee: EmployeeRow, role?: Role): Promise<string | null> {
    const result = await makeEmployeeLink(employee.id, role);
    if (!result.ok) return result.error;
    setPending({
      kind: "invite",
      employee,
      invite: result.data,
      passwordOnly: employee.userId !== null,
      title: employee.userId ? `${employee.fullName} — ссылка для нового пароля` : undefined,
    });
    router.refresh();
    return null;
  }

  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: "working", label: "Работают", count: working.length },
    { id: "fired", label: "Уволенные", count: fired },
    { id: "all", label: "Все" },
  ];

  return (
    <>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <div className="flex w-full rounded-lg bg-slate-100 p-1 sm:inline-flex sm:w-auto" role="tablist">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={cn(
                  "flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] font-medium text-slate-600 transition-colors sm:flex-none",
                  tab === item.id && "bg-white text-primary shadow-sm",
                )}
              >
                {item.label}
                {item.count !== undefined ? <span className="ml-1 tabular-nums">{item.count}</span> : null}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-auto sm:min-w-52 sm:flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Имя или телефон" className="pl-9" />
          </div>
          {/* The two filters share a row at equal width until they fit beside the search (from 1024 px). */}
          <div className="grid w-full grid-cols-2 gap-2 lg:flex lg:w-auto">
          <select aria-label="Точка" className={cn(selectClassName, "lg:w-48")} value={point} onChange={(event) => setPoint(event.target.value)}>
            <option value="">Все точки</option>
            {data.points.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.archived ? " (архив)" : ""}
              </option>
            ))}
            <option value="none">Без своей точки</option>
          </select>
          <select aria-label="Роль" className={cn(selectClassName, "lg:w-44")} value={role} onChange={(event) => setRole(event.target.value)}>
            <option value="">Любая роль</option>
            {(Object.keys(ROLE_LABELS) as Role[]).map((item) => (
              <option key={item} value={item}>
                {ROLE_LABELS[item]}
              </option>
            ))}
            <option value="none">Без входа</option>
          </select>
          </div>
        </div>

        {notice ? (
          <div className={cn("border-b px-4 py-2.5 text-sm", notice.error ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800")}>
            {notice.text}
          </div>
        ) : null}

        <div className="overflow-x-auto">
          {/* Below 768 px a row is the name with the position, the point and the access under it; the point gets its
              own column from 1024 px. */}
          <table className="w-full text-sm">
            <thead>
              <tr className="whitespace-nowrap border-b bg-slate-50/60 text-left text-[11.5px] font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5">Сотрудник</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Должность</th>
                <th className="hidden px-3 py-2.5 md:table-cell">
                  Роль<span className="hidden lg:inline"> в системе</span>
                </th>
                <th className="hidden px-3 py-2.5 lg:table-cell">Точка</th>
                <th className="hidden px-3 py-2.5 md:table-cell">Доступ</th>
                <th className="w-12 px-2 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                    {data.rows.length === 0 ? "Сотрудников пока нет." : tab === "fired" && !query && !point && !role ? "Уволенных нет." : "Никого не нашли."}
                  </td>
                </tr>
              ) : null}
              {shown.map((row) => {
                const shownRole = row.access === "none" || row.access === "expired" ? null : row.role;
                const pointText = row.warehouseName ? `${row.warehouseName}${row.ownPointOnly ? " (своя)" : ""}` : "Все точки";
                return (
                <tr key={row.id} className={cn("border-b last:border-b-0 hover:bg-slate-50/70", row.firedOn && "text-slate-500")}>
                  <td className="px-4 py-2.5">
                    <Link href={`/dashboard/staff/${row.id}`} className="group flex items-start gap-3 md:items-center">
                      <Avatar name={row.fullName} seed={row.id} className={row.firedOn ? "opacity-50" : undefined} />
                      <span className="min-w-0">
                        <span className="line-clamp-2 font-semibold text-foreground [overflow-wrap:anywhere] group-hover:text-primary">{row.fullName}</span>
                        <span className="hidden text-xs text-muted-foreground md:block">{row.phone ? formatPhone(row.phone) : (row.email ?? "нет телефона")}</span>
                        <span className="block text-xs text-muted-foreground md:hidden">{[row.position, pointText].filter(Boolean).join(" · ")}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 md:hidden">
                          <AccessBadge access={row.access} />
                          {shownRole ? <RoleBadge role={shownRole} /> : null}
                          <span className="text-xs text-muted-foreground">{accessNote(row, today)}</span>
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="hidden px-3 py-2.5 md:table-cell">
                    {row.position ?? <span className="text-muted-foreground">—</span>}
                    <span className="block text-xs text-muted-foreground lg:hidden">{pointText}</span>
                  </td>
                  <td className="hidden px-3 py-2.5 md:table-cell">
                    <RoleBadge role={shownRole} />
                  </td>
                  <td className="hidden px-3 py-2.5 lg:table-cell">
                    {row.warehouseName ? (
                      <span className="inline-flex items-center gap-1.5">
                        {row.warehouseName}
                        {row.ownPointOnly ? (
                          <span className="rounded bg-violet-50 px-1.5 py-px text-[10.5px] font-semibold text-violet-700" title="Работает только со своей точкой">
                            своя
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Все точки</span>
                    )}
                  </td>
                  <td className="hidden px-3 py-2.5 md:table-cell">
                    <AccessBadge access={row.access} />
                    <span className="mt-0.5 block text-xs text-muted-foreground">{accessNote(row, today)}</span>
                  </td>
                  <td className="px-2 py-2.5 text-right align-top md:align-middle">
                    <RowMenu
                      row={row}
                      data={data}
                      onLink={(employee) => void link(employee).then((problem) => problem && setNotice({ text: problem, error: true }))}
                      onRole={(employee, mode) => setPending({ kind: "role", employee, mode })}
                      onClose={(employee) =>
                        void quick(
                          () => closeEmployeeAccess(employee.id),
                          employee.userId ? `${employee.fullName}: доступ закрыт.` : `${employee.fullName}: ссылка отменена.`,
                        )
                      }
                      onOpen={(employee) => void quick(() => openEmployeeAccess(employee.id), `${employee.fullName}: доступ открыт.`)}
                      onFire={(employee) => setPending({ kind: "fire", employee })}
                      onRehire={(employee) =>
                        void quick(() => rehireEmployee(employee.id), `${employee.fullName} снова в «Работают». Доступ в систему откройте отдельно.`)
                      }
                    />
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {creating ? (
        <NewEmployeeDialog
          points={data.points}
          canAccess={data.canAccess}
          isOwner={data.isOwner}
          today={today}
          onClose={closeCreating}
          onCreated={(employee, invite) => {
            closeCreating();
            if (invite) setPending({ kind: "invite", employee, invite, passwordOnly: false, title: `${employee.fullName}: карточка создана` });
            else setNotice({ text: `${employee.fullName}: карточка создана.` });
            router.refresh();
          }}
        />
      ) : null}

      {pending?.kind === "invite" ? (
        <InviteDialog
          employee={pending.employee}
          invite={pending.invite}
          passwordOnly={pending.passwordOnly}
          title={pending.title}
          onClose={() => setPending(null)}
        />
      ) : null}
      {pending?.kind === "fire" ? (
        <FireDialog
          employee={pending.employee}
          drafts={null}
          today={today}
          onClose={() => setPending(null)}
          onConfirm={async (date) => {
            const problem = await act(() => fireEmployee(pending.employee.id, date), `${pending.employee.fullName}: увольнение оформлено. Карточка — в «Уволенные».`);
            if (!problem) setPending(null);
            return problem;
          }}
        />
      ) : null}
      {pending?.kind === "role" ? (
        <RoleDialog
          employee={pending.employee}
          isOwner={data.isOwner}
          mode={pending.mode}
          onClose={() => setPending(null)}
          onConfirm={async (next) => {
            if (pending.mode === "grant") return link(pending.employee, next);
            const problem = await act(() => changeEmployeeRole(pending.employee.id, next), `${pending.employee.fullName}: роль «${ROLE_LABELS[next]}».`);
            if (!problem) setPending(null);
            return problem;
          }}
        />
      ) : null}
    </>
  );
}

function RowMenu({
  row,
  data,
  onLink,
  onRole,
  onClose,
  onOpen,
  onFire,
  onRehire,
}: {
  row: EmployeeRow;
  data: StaffPageData;
  onLink: (row: EmployeeRow) => void;
  onRole: (row: EmployeeRow, mode: "change" | "grant") => void;
  onClose: (row: EmployeeRow) => void;
  onOpen: (row: EmployeeRow) => void;
  onFire: (row: EmployeeRow) => void;
  onRehire: (row: EmployeeRow) => void;
}) {
  const router = useRouter();
  // The owner's row and your own row have no menu: nobody changes the owner's or their own access.
  if (row.isOwner || row.userId === data.selfUserId) return null;
  const adminLocked = row.role === "admin" && row.userId !== null && !data.isOwner;
  const canAccess = data.canAccess && !adminLocked && !row.firedOn;
  const items: React.ReactNode[] = [];
  if (canAccess) {
    if (row.access === "active") {
      items.push(
        <DropdownMenuItem key="role" onSelect={() => onRole(row, "change")}>Сменить роль</DropdownMenuItem>,
        <DropdownMenuItem key="link" onSelect={() => onLink(row)}>Новая ссылка для пароля</DropdownMenuItem>,
        <DropdownMenuItem key="close" onSelect={() => onClose(row)} className="text-red-700">Закрыть доступ</DropdownMenuItem>,
      );
    } else if (row.access === "closed") {
      items.push(<DropdownMenuItem key="open" onSelect={() => onOpen(row)}>Открыть доступ</DropdownMenuItem>);
    } else if (row.access === "invited") {
      items.push(
        <DropdownMenuItem key="role" onSelect={() => onRole(row, "change")}>Сменить роль</DropdownMenuItem>,
        <DropdownMenuItem key="link" onSelect={() => onLink(row)}>Новая ссылка</DropdownMenuItem>,
        <DropdownMenuItem key="close" onSelect={() => onClose(row)} className="text-red-700">Отменить ссылку</DropdownMenuItem>,
      );
    } else {
      items.push(<DropdownMenuItem key="grant" onSelect={() => onRole(row, "grant")}>Дать доступ в систему</DropdownMenuItem>);
    }
  }
  if (data.canManage && !adminLocked) {
    if (row.firedOn) items.push(<DropdownMenuItem key="rehire" onSelect={() => onRehire(row)}>Вернуть на работу</DropdownMenuItem>);
    else {
      if (items.length) items.push(<DropdownMenuSeparator key="sep" />);
      items.push(<DropdownMenuItem key="fire" onSelect={() => onFire(row)} className="text-red-700">Уволить</DropdownMenuItem>);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-9 md:size-8" aria-label={`Действия: ${row.fullName}`}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => router.push(`/dashboard/staff/${row.id}`)}>Открыть карточку</DropdownMenuItem>
        {items.length ? <DropdownMenuSeparator /> : null}
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const EMPTY: EmployeeInput = {
  fullName: "",
  phone: "",
  position: "",
  hiredOn: "",
  warehouseId: null,
  ownPointOnly: false,
  comment: "",
  accessRole: null,
};

function NewEmployeeDialog({
  points,
  canAccess,
  isOwner,
  today,
  onClose,
  onCreated,
}: {
  points: PointOption[];
  canAccess: boolean;
  isOwner: boolean;
  today: string;
  onClose: () => void;
  onCreated: (employee: { fullName: string; phone: string | null }, invite: InviteLink | null) => void;
}) {
  const [form, setForm] = useState<EmployeeInput>({ ...EMPTY, hiredOn: today });
  const [withAccess, setWithAccess] = useState(canAccess);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof EmployeeInput>(field: K, value: EmployeeInput[K]) => setForm((current) => ({ ...current, [field]: value }));
  const active = points.filter((point) => !point.archived);

  async function submit() {
    setError(null);
    if (!form.fullName.trim()) return setError("Укажите имя сотрудника.");
    if (form.phone.trim() && !normalizePhone(form.phone)) return setError("Телефон: например +996 555 123 456.");
    if (withAccess && !form.phone.trim()) return setError("Для входа в систему нужен телефон.");
    if (withAccess && !form.accessRole) return setError("Выберите роль в системе.");
    setBusy(true);
    const result = await saveEmployee({ ...form, accessRole: withAccess ? form.accessRole : null });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onCreated({ fullName: form.fullName.trim(), phone: normalizePhone(form.phone) }, result.data.invite);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <UserRound className="size-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-semibold">Новый сотрудник</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">Вход в систему можно дать сразу или позже.</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="ФИО" id="new-name">
                <Input id="new-name" autoFocus maxLength={120} value={form.fullName} onChange={(event) => set("fullName", event.target.value)} />
              </Field>
              <Field label="Телефон" id="new-phone">
                <div className="relative">
                  <Phone className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="new-phone"
                    inputMode="tel"
                    className="pl-9"
                    placeholder="+996 555 123 456"
                    value={form.phone}
                    onChange={(event) => set("phone", event.target.value)}
                    onBlur={() => {
                      const phone = normalizePhone(form.phone);
                      if (phone) set("phone", formatPhone(phone));
                    }}
                  />
                </div>
              </Field>
              <Field label="Должность" id="new-position">
                <Input id="new-position" maxLength={80} placeholder="Например, Продавец-консультант" value={form.position} onChange={(event) => set("position", event.target.value)} />
              </Field>
              <Field label="Дата приёма" id="new-hired">
                <Input id="new-hired" type="date" value={form.hiredOn} onChange={(event) => set("hiredOn", event.target.value)} />
              </Field>
              <Field label="Своя точка" id="new-point">
                <select
                  id="new-point"
                  className={selectClassName}
                  value={form.warehouseId ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, warehouseId: event.target.value || null, ownPointOnly: event.target.value ? current.ownPointOnly : false }))
                  }
                >
                  <option value="">Все точки</option>
                  {active.map((point) => (
                    <option key={point.id} value={point.id}>
                      {point.name}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="flex items-end">
                <label
                  className={cn(
                    "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-md border px-3 text-sm font-medium",
                    form.ownPointOnly ? "border-blue-300 bg-blue-50/70" : "border-input",
                    !form.warehouseId && "cursor-not-allowed opacity-50",
                  )}
                  title="Видит остатки всех точек, но документы и продажи — только на своей"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-blue-600"
                    disabled={!form.warehouseId}
                    checked={form.ownPointOnly}
                    onChange={(event) => set("ownPointOnly", event.target.checked)}
                  />
                  Только своя точка
                </label>
              </div>
            </div>

            {canAccess ? (
              <div className={cn("rounded-lg border p-3.5", withAccess ? "border-blue-200 bg-blue-50/50" : "border-input")}>
                <div className="flex items-start gap-3">
                  <Switch checked={withAccess} onCheckedChange={setWithAccess} aria-label="Дать доступ в систему" />
                  <div>
                    <p className="text-sm font-semibold">Дать доступ в систему</p>
                    <p className="text-xs text-muted-foreground">Получит ссылку, по ней сам задаст пароль. Входить будет по телефону.</p>
                  </div>
                </div>
                {withAccess ? (
                  <div className="mt-3 space-y-1.5 sm:pl-14">
                    <label className="text-xs font-medium text-slate-600" htmlFor="new-role">
                      Роль
                    </label>
                    <RoleSelect id="new-role" value={form.accessRole ?? null} onChange={(next) => set("accessRole", next)} isOwner={isOwner} />
                  </div>
                ) : null}
              </div>
            ) : null}
            {error ? <p className="rounded-md bg-red-50 p-2.5 text-sm text-red-700">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {withAccess ? "Добавить и пригласить" : "Добавить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
