"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  Clock,
  Info,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  MoreHorizontal,
  Phone,
  Store,
  UserRound,
  XCircle,
} from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { Textarea } from "@/components/ui/textarea";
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
  type EmployeeCardData,
} from "@/modules/staff/staff.actions";
import type { EmployeeInput, EmployeeRow, InviteLink } from "@/modules/staff/types";
import { SalaryTab } from "@/components/payroll/scheme-dialog";
import { TelegramSection } from "@/components/staff/telegram-section";
import type { TelegramPanelData } from "@/modules/telegram/types";
import type { SalaryTabData } from "@/modules/payroll/types";
import { Field, FireDialog, InviteDialog, RoleDialog, RoleSelect, TIME_ZONE, dateLabel, shortMoment } from "@/components/staff/staff-parts";

type Tab = "card" | "salary" | "history";

function formOf(employee: EmployeeRow): EmployeeInput {
  return {
    id: employee.id,
    fullName: employee.fullName,
    phone: employee.phone ? formatPhone(employee.phone) : "",
    position: employee.position ?? "",
    hiredOn: employee.hiredOn ?? "",
    warehouseId: employee.warehouseId,
    ownPointOnly: employee.ownPointOnly,
    comment: employee.comment ?? "",
  };
}

function sameForm(a: EmployeeInput, b: EmployeeInput) {
  const phone = (value: string) => normalizePhone(value) ?? value.trim();
  return (
    a.fullName.trim() === b.fullName.trim() &&
    phone(a.phone) === phone(b.phone) &&
    a.position.trim() === b.position.trim() &&
    a.hiredOn === b.hiredOn &&
    a.warehouseId === b.warehouseId &&
    a.ownPointOnly === b.ownPointOnly &&
    a.comment.trim() === b.comment.trim()
  );
}

export function EmployeeCard({
  data,
  today,
  salary = null,
  telegram = null,
  initialTab = "card",
}: {
  data: EmployeeCardData;
  today: string;
  /** The «Telegram-бот» block; null when it did not load. */
  telegram?: TelegramPanelData | null;
  /** The «Зарплата» tab, for those who see payroll. */
  salary?: SalaryTabData | null;
  initialTab?: Tab;
}) {
  const router = useRouter();
  const employee = data.employee;
  const isSelf = employee.userId === data.selfUserId;
  const adminLocked = employee.role === "admin" && employee.userId !== null && !data.isOwner;
  const canEdit = data.canManage && (!employee.isOwner || data.isOwner);
  const canAccess = data.canAccess && !employee.isOwner && !isSelf && !adminLocked;
  const roleEditable = canAccess && !employee.firedOn && (employee.access === "active" || employee.access === "invited");

  const [tab, setTab] = useState<Tab>(initialTab === "salary" && !salary ? "card" : initialTab);
  const [form, setForm] = useState<EmployeeInput>(() => formOf(employee));
  const [role, setRole] = useState<Role | null>(employee.role);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [invite, setInvite] = useState<{ link: InviteLink; passwordOnly: boolean } | null>(null);
  const [dialog, setDialog] = useState<"fire" | "grant" | null>(null);

  const initial = formOf(employee);
  const formChanged = !sameForm(form, initial);
  const roleChanged = roleEditable && role !== null && role !== employee.role;
  const dirty = formChanged || roleChanged;
  const set = <K extends keyof EmployeeInput>(field: K, value: EmployeeInput[K]) => setForm((current) => ({ ...current, [field]: value }));
  const points = data.points.filter((point) => !point.archived || point.id === employee.warehouseId);

  async function run(label: string, body: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string) {
    setBusy(label);
    setNotice(null);
    const result = await body();
    setBusy(null);
    if (!result.ok) {
      setNotice({ text: result.error, error: true });
      return false;
    }
    if (done) setNotice({ text: done });
    router.refresh();
    return true;
  }

  async function save() {
    if (!form.fullName.trim()) return setNotice({ text: "Укажите имя сотрудника.", error: true });
    if (form.phone.trim() && !normalizePhone(form.phone)) return setNotice({ text: "Телефон: например +996 555 123 456.", error: true });
    setBusy("save");
    setNotice(null);
    if (formChanged) {
      const result = await saveEmployee(form);
      if (!result.ok) {
        setBusy(null);
        return setNotice({ text: result.error, error: true });
      }
    }
    if (roleChanged && role) {
      const result = await changeEmployeeRole(employee.id, role);
      if (!result.ok) {
        setBusy(null);
        return setNotice({ text: result.error, error: true });
      }
    }
    setBusy(null);
    setNotice({ text: "Сохранено." });
    router.refresh();
  }

  async function makeLink(nextRole?: Role): Promise<string | null> {
    setBusy("link");
    setNotice(null);
    const result = await makeEmployeeLink(employee.id, nextRole);
    setBusy(null);
    if (!result.ok) return result.error;
    setInvite({ link: result.data, passwordOnly: employee.userId !== null });
    setDialog(null);
    router.refresh();
    return null;
  }

  const status = employee.firedOn ? (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-0.5 text-[12.5px] font-semibold text-slate-600">
      <span className="size-1.5 rounded-full bg-slate-400" />
      Не работает с {dateLabel(employee.firedOn)}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-0.5 text-[12.5px] font-semibold text-emerald-700">
      <span className="size-1.5 rounded-full bg-emerald-500" />
      {employee.hiredOn ? `Работает с ${dateLabel(employee.hiredOn)}` : "Работает"}
    </span>
  );

  const canFire = data.canManage && !employee.isOwner && !isSelf && !adminLocked;

  return (
    <>
      <PageHeader
        title={employee.fullName}
        back={{ href: "/dashboard/staff", label: "Сотрудники" }}
        badge={status}
        action={
          <>
            {canEdit || roleEditable ? (
              <Button onClick={() => void save()} disabled={!dirty || busy !== null} variant={dirty ? "default" : "outline"}>
                {busy === "save" ? <Loader2 className="animate-spin" /> : null}
                Сохранить
              </Button>
            ) : null}
            {canFire ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="Ещё">
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {employee.firedOn ? (
                    <DropdownMenuItem
                      onSelect={() =>
                        void run("rehire", () => rehireEmployee(employee.id), "Снова работает. Доступ в систему откройте отдельно.")
                      }
                    >
                      Вернуть на работу
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem className="text-red-700" onSelect={() => setDialog("fire")}>
                      Уволить
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <Card className="mb-4 px-4">
        <div className="flex gap-1" role="tablist">
          {(
            [
              ["card", "Карточка"],
              ...(salary ? ([["salary", "Зарплата"]] as Array<[Tab, string]>) : []),
              ["history", "История"],
            ] as Array<[Tab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "-mb-px border-b-2 px-3 py-3 text-sm font-medium transition-colors",
                tab === id ? "border-primary text-primary" : "border-transparent text-slate-600 hover:text-foreground",
              )}
            >
              {label}
              {id === "history" && data.history.length ? <span className="ml-1.5 text-xs text-muted-foreground">{data.history.length}</span> : null}
            </button>
          ))}
        </div>
      </Card>

      {notice ? (
        <div className={cn("mb-4 rounded-lg px-4 py-2.5 text-sm", notice.error ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-800")}>
          {notice.text}
        </div>
      ) : null}

      {tab === "card" ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div className="space-y-4">
              <Section icon={UserRound} title="Основное">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="ФИО" id="card-name">
                    <Input id="card-name" maxLength={120} disabled={!canEdit} value={form.fullName} onChange={(event) => set("fullName", event.target.value)} />
                  </Field>
                  <Field label="Телефон" id="card-phone">
                    <div className="relative">
                      <Phone className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="card-phone"
                        inputMode="tel"
                        className="pl-9"
                        placeholder="+996 555 123 456"
                        disabled={!canEdit}
                        value={form.phone}
                        onChange={(event) => set("phone", event.target.value)}
                        onBlur={() => {
                          const phone = normalizePhone(form.phone);
                          if (phone) set("phone", formatPhone(phone));
                        }}
                      />
                    </div>
                  </Field>
                  <Field label="Должность" id="card-position">
                    <Input id="card-position" maxLength={80} disabled={!canEdit} value={form.position} onChange={(event) => set("position", event.target.value)} />
                  </Field>
                  <Field label="Дата приёма" id="card-hired">
                    <Input id="card-hired" type="date" disabled={!canEdit} value={form.hiredOn} onChange={(event) => set("hiredOn", event.target.value)} />
                  </Field>
                </div>
                <div className="mt-4">
                  <Field label="Комментарий" id="card-comment">
                    <Textarea
                      id="card-comment"
                      rows={2}
                      className="min-h-[72px]"
                      maxLength={1000}
                      placeholder="Необязательно"
                      disabled={!canEdit}
                      value={form.comment}
                      onChange={(event) => set("comment", event.target.value)}
                    />
                  </Field>
                </div>
              </Section>

              <Section icon={Store} title="Где работает">
                <Field label="Своя точка" id="card-point" hint="Новые документы по умолчанию открываются на этой точке.">
                  <select
                    id="card-point"
                    className={selectClassName}
                    disabled={!canEdit}
                    value={form.warehouseId ?? ""}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, warehouseId: event.target.value || null, ownPointOnly: event.target.value ? current.ownPointOnly : false }))
                    }
                  >
                    <option value="">Все точки</option>
                    {points.map((point) => (
                      <option key={point.id} value={point.id}>
                        {point.name}
                        {point.archived ? " (архив)" : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                <label
                  className={cn(
                    "mt-3 flex cursor-pointer items-start gap-3 rounded-lg border p-3",
                    form.ownPointOnly ? "border-blue-300 bg-blue-50/60" : "border-input",
                    (!canEdit || !form.warehouseId) && "cursor-not-allowed opacity-60",
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-blue-600"
                    disabled={!canEdit || !form.warehouseId}
                    checked={form.ownPointOnly}
                    onChange={(event) => set("ownPointOnly", event.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-semibold">Только своя точка</span>
                    <span className="block text-xs text-muted-foreground">Видит остатки всех точек, но документы — только на своей.</span>
                  </span>
                </label>
              </Section>
            </div>

            <div className="space-y-4">
            <Section icon={KeyRound} title="Доступ в систему">
              <AccessPanel employee={employee} today={today} />
              {employee.userId || employee.phone ? (
                <div className="mt-4">
                  <Field
                    label="Логин"
                    id="card-login"
                    hint={!employee.userId ? "Будет входить по этому телефону." : employee.email && !employee.phone ? "Входит по email и своему паролю." : "Входит по телефону и своему паролю."}
                  >
                    <div className="relative">
                      <Phone className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input id="card-login" readOnly disabled className="pl-9" value={employee.phone ? formatPhone(employee.phone) : (employee.email ?? "")} />
                    </div>
                  </Field>
                </div>
              ) : null}
              {employee.access !== "none" && employee.access !== "expired" ? (
                <div className="mt-4">
                  <Field label="Роль" id="card-role" hint="Что может каждая роль — в «Настройки → Роли и права».">
                    {roleEditable ? (
                      <RoleSelect id="card-role" value={role} onChange={setRole} isOwner={data.isOwner} />
                    ) : (
                      <Input id="card-role" readOnly disabled value={employee.role ? ROLE_LABELS[employee.role] : "—"} />
                    )}
                  </Field>
                </div>
              ) : null}

              {canAccess && !employee.firedOn ? (
                <div className="mt-4 flex flex-wrap gap-2">
                  {employee.access === "active" ? (
                    <>
                      <Button variant="outline" onClick={() => void makeLink().then((problem) => problem && setNotice({ text: problem, error: true }))} disabled={busy !== null}>
                        {busy === "link" ? <Loader2 className="animate-spin" /> : <KeyRound />}
                        Новая ссылка для пароля
                      </Button>
                      <Button
                        variant="outline"
                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                        disabled={busy !== null}
                        onClick={() => void run("close", () => closeEmployeeAccess(employee.id), "Доступ закрыт на всех устройствах.")}
                      >
                        {busy === "close" ? <Loader2 className="animate-spin" /> : <Lock />}
                        Закрыть доступ
                      </Button>
                    </>
                  ) : null}
                  {employee.access === "closed" ? (
                    <Button variant="outline" disabled={busy !== null} onClick={() => void run("open", () => openEmployeeAccess(employee.id), "Доступ открыт: входит с прежним паролем.")}>
                      {busy === "open" ? <Loader2 className="animate-spin" /> : <LockOpen />}
                      Открыть доступ
                    </Button>
                  ) : null}
                  {employee.access === "invited" || employee.access === "expired" ? (
                    <>
                      <Button variant="outline" disabled={busy !== null} onClick={() => void makeLink().then((problem) => problem && setNotice({ text: problem, error: true }))}>
                        {busy === "link" ? <Loader2 className="animate-spin" /> : <KeyRound />}
                        Новая ссылка
                      </Button>
                      <Button
                        variant="outline"
                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800"
                        disabled={busy !== null}
                        onClick={() => void run("close", () => closeEmployeeAccess(employee.id), "Ссылка отменена.")}
                      >
                        <XCircle />
                        Отменить ссылку
                      </Button>
                    </>
                  ) : null}
                  {employee.access === "none" ? (
                    <Button onClick={() => setDialog("grant")} disabled={busy !== null}>
                      <KeyRound />
                      Дать доступ в систему
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-4 flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50/70 p-3 text-[13px] text-slate-700">
                <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
                <span>
                  {employee.isOwner
                    ? "Владелец компании: его доступ и роль не меняются."
                    : isSelf
                      ? "Это вы. Свой доступ и свою роль изменить нельзя."
                      : adminLocked
                        ? "Доступ администратора меняет только владелец."
                        : "Пароль сотрудника не видит никто, даже владелец. Забыл пароль — дайте новую ссылку."}
                </span>
              </div>
            </Section>
            {telegram ? <TelegramSection employee={employee} data={telegram} /> : null}
          </div>
        </div>
      ) : tab === "salary" && salary ? (
        <SalaryTab employeeId={employee.id} data={salary} />
      ) : (
        <History items={data.history} />
      )}

      {invite ? (
        <InviteDialog
          employee={employee}
          invite={invite.link}
          passwordOnly={invite.passwordOnly}
          title={invite.passwordOnly ? `${employee.fullName} — ссылка для нового пароля` : undefined}
          onClose={() => setInvite(null)}
        />
      ) : null}
      {dialog === "fire" ? (
        <FireDialog
          employee={employee}
          drafts={data.drafts}
          today={today}
          onClose={() => setDialog(null)}
          onConfirm={async (date) => {
            const result = await fireEmployee(employee.id, date);
            if (!result.ok) return result.error;
            setDialog(null);
            setNotice({ text: "Увольнение оформлено. Вход закрыт, карточка — в «Уволенные»." });
            router.refresh();
            return null;
          }}
        />
      ) : null}
      {dialog === "grant" ? (
        <RoleDialog employee={employee} isOwner={data.isOwner} mode="grant" onClose={() => setDialog(null)} onConfirm={(next) => makeLink(next)} />
      ) : null}
    </>
  );
}

function Section({ icon: Icon, title, children }: { icon: typeof UserRound; title: string; children: React.ReactNode }) {
  return (
    <Card className="p-5">
      <h2 className="mb-4 flex items-center gap-2 text-[15px] font-semibold">
        <Icon className="size-4 text-primary" />
        {title}
      </h2>
      {children}
    </Card>
  );
}

function AccessPanel({ employee, today }: { employee: EmployeeRow; today: string }) {
  const styles = {
    green: "border-emerald-100 bg-emerald-50 text-emerald-900",
    amber: "border-amber-200 bg-amber-50 text-amber-900",
    red: "border-red-100 bg-red-50 text-red-900",
    grey: "border-slate-200 bg-slate-50 text-slate-800",
  };
  let tone: keyof typeof styles = "grey";
  let icon = <Lock className="size-4 text-slate-500" />;
  let title = "";
  let note = "";
  switch (employee.access) {
    case "active":
      tone = "green";
      icon = <Check className="size-4 text-emerald-600" />;
      title = "Входит в систему";
      note = employee.lastLoginAt ? `последний вход ${shortMoment(employee.lastLoginAt, today)}` : "входов ещё не было";
      if (employee.inviteExpiresAt) note += ` · есть ссылка для нового пароля до ${shortMoment(employee.inviteExpiresAt, today)}`;
      break;
    case "invited":
      tone = "amber";
      icon = <Clock className="size-4 text-amber-600" />;
      title = "Приглашение отправлено — пароль ещё не задан";
      note = employee.inviteExpiresAt ? `ссылка работает до ${shortMoment(employee.inviteExpiresAt, today)}` : "";
      break;
    case "expired":
      tone = "red";
      icon = <AlertTriangle className="size-4 text-red-600" />;
      title = "Ссылка истекла";
      note = "Пароль не задан. Дайте новую ссылку.";
      break;
    case "closed":
      title = "Доступ закрыт";
      note = employee.firedOn ? "Увольнение оформлено." : "Войти не может. Пароль и роль сохранены.";
      break;
    default:
      title = "Без входа в систему";
      note = "Только карточка: для зарплаты и смен вход не нужен.";
  }
  return (
    <div className={cn("flex gap-3 rounded-lg border p-3", styles[tone])}>
      <span className="mt-0.5">{icon}</span>
      <div>
        <p className="text-sm font-semibold">{title}</p>
        {note ? <p className="text-xs opacity-80">{note}</p> : null}
      </div>
    </div>
  );
}

const momentFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: TIME_ZONE,
});

function History({ items }: { items: EmployeeCardData["history"] }) {
  if (items.length === 0) {
    return <Card className="p-10 text-center text-sm text-muted-foreground">Изменений пока нет.</Card>;
  }
  return (
    <Card className="divide-y">
      {items.map((item) => (
        // On a phone: when and who on the first line, what happened under them at full width.
        <div key={item.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-3 text-sm sm:px-5">
          <span className="shrink-0 tabular-nums text-muted-foreground max-sm:text-xs sm:w-36">{momentFormat.format(new Date(item.createdAt))}</span>
          <span className="order-last basis-full [overflow-wrap:anywhere] sm:order-none sm:min-w-0 sm:flex-1 sm:basis-0">{item.summary}</span>
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground sm:ml-0">{item.actorName}</span>
        </div>
      ))}
    </Card>
  );
}
