"use client";

import { useState } from "react";
import { AlertTriangle, Check, Copy, Info, Link2, Loader2, Send } from "lucide-react";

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
import { Input } from "@/components/ui/input";
import { selectClassName } from "@/components/ui/select-style";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { ROLE_LABELS, type Role } from "@/server/permissions";
import { ACCESS_LABELS, ASSIGNABLE_ROLES, INVITE_HOURS, type AccessState, type EmployeeRow, type InviteLink } from "@/modules/staff/types";

export const TIME_ZONE = "Asia/Bishkek";

const AVATAR_COLORS = ["bg-blue-500", "bg-violet-500", "bg-sky-500", "bg-amber-500", "bg-emerald-600", "bg-pink-500", "bg-slate-500"];

function initials(name: string) {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function Avatar({ name, seed, className }: { name: string; seed: string; className?: string }) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold text-white",
        AVATAR_COLORS[hash % AVATAR_COLORS.length],
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

const ACCESS_STYLES: Record<AccessState, { badge: string; dot: string }> = {
  active: { badge: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
  invited: { badge: "bg-amber-50 text-amber-700", dot: "bg-amber-500" },
  expired: { badge: "bg-red-50 text-red-700", dot: "bg-red-500" },
  closed: { badge: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
  none: { badge: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
};

export function AccessBadge({ access }: { access: AccessState }) {
  const style = ACCESS_STYLES[access];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2 py-0.5 text-[12.5px] font-semibold", style.badge)}>
      <span className={cn("size-1.5 rounded-full", style.dot)} />
      {ACCESS_LABELS[access]}
    </span>
  );
}

export function RoleBadge({ role }: { role: Role | null }) {
  if (!role) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-block whitespace-nowrap rounded-[5px] bg-blue-50 px-2 py-0.5 text-[12.5px] font-semibold text-blue-700">{ROLE_LABELS[role]}</span>
  );
}

/** "сегодня, 08:41", "вчера, 18:20", "01.12, 11:05", "01.12.2025" for another year. */
export function shortMoment(iso: string, today: string): string {
  const date = new Date(iso);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });
  const yesterday = new Date(`${today}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === today) return `сегодня, ${time}`;
  if (day === yesterday.toISOString().slice(0, 10)) return `вчера, ${time}`;
  const [year, month, dayOfMonth] = day.split("-");
  return year === today.slice(0, 4) ? `${dayOfMonth}.${month}, ${time}` : `${dayOfMonth}.${month}.${year}`;
}

/** "2025-03-12" → "12.03.2025" */
export function dateLabel(value: string | null): string {
  return value ? value.split("-").reverse().join(".") : "";
}

/** The second line under the access badge in the list. */
export function accessNote(employee: EmployeeRow, today: string): string {
  switch (employee.access) {
    case "active":
      return employee.lastLoginAt ? shortMoment(employee.lastLoginAt, today) : "входов ещё не было";
    case "invited":
      return employee.inviteExpiresAt ? `ссылка до ${shortMoment(employee.inviteExpiresAt, today).replace("сегодня, ", "сегодня ")}` : "";
    case "expired":
      return "дайте новую ссылку";
    case "closed":
      return employee.firedOn ? `увольнение ${dateLabel(employee.firedOn)}` : "вход закрыт";
    default:
      return employee.firedOn ? `увольнение ${dateLabel(employee.firedOn)}` : "только карточка";
  }
}

/** Roles the signed-in user may give: «Администратор» only the owner gives. */
export function grantableRoles(isOwner: boolean): readonly Role[] {
  return isOwner ? ASSIGNABLE_ROLES : ASSIGNABLE_ROLES.filter((role) => role !== "admin");
}

export function RoleSelect({
  value,
  onChange,
  isOwner,
  id,
  disabled,
}: {
  value: Role | null;
  onChange: (role: Role) => void;
  isOwner: boolean;
  id?: string;
  disabled?: boolean;
}) {
  const roles = grantableRoles(isOwner);
  const options = value && !roles.includes(value) ? [value, ...roles] : roles;
  return (
    <select
      id={id}
      className={selectClassName}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as Role)}
    >
      {value ? null : (
        <option value="" disabled>
          Выберите роль
        </option>
      )}
      {options.map((role) => (
        <option key={role} value={role} disabled={!roles.includes(role)}>
          {ROLE_LABELS[role]}
        </option>
      ))}
    </select>
  );
}

function inviteText(name: string, url: string, passwordOnly: boolean) {
  const first = name.split(/\s+/)[0] ?? name;
  return passwordOnly
    ? `${first}, здравствуйте! Ссылка, чтобы задать новый пароль: ${url}\nОна работает ${INVITE_HOURS} часов и один раз. Вход — по вашему номеру телефона.`
    : `${first}, здравствуйте! Вас пригласили в систему учёта. Задайте пароль по ссылке: ${url}\nОна работает ${INVITE_HOURS} часов и один раз. Вход — по вашему номеру телефона.`;
}

/** The link right after it is made: copy it or send it to the employee's WhatsApp or Telegram. */
export function InviteDialog({
  employee,
  invite,
  passwordOnly,
  title,
  onClose,
}: {
  employee: { fullName: string; phone: string | null };
  invite: InviteLink;
  passwordOnly: boolean;
  title?: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const url = `${typeof window === "undefined" ? "" : window.location.origin}/invite/${invite.token}`;
  const message = inviteText(employee.fullName, url, passwordOnly);
  const whatsapp = employee.phone
    ? `https://wa.me/${phoneDigits(employee.phone)}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;
  const telegram = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(message.replace(url, "").trim())}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const area = document.getElementById("invite-url") as HTMLInputElement | null;
      area?.select();
      document.execCommand("copy");
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <Check className="size-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-semibold">{title ?? `${employee.fullName} — ссылка готова`}</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                {passwordOnly ? "Отправьте ссылку — сотрудник задаст новый пароль." : "Отправьте ссылку — сотрудник сам задаст пароль."}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Link2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input id="invite-url" readOnly value={url} className="pl-9 font-mono text-[13px]" onFocus={(event) => event.target.select()} />
            </div>
            <Button type="button" variant="outline" onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}
              {copied ? "Скопировано" : "Скопировать"}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild className="bg-emerald-600 hover:bg-emerald-700">
              <a href={whatsapp} target="_blank" rel="noreferrer">
                <Send />
                Отправить в WhatsApp
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href={telegram} target="_blank" rel="noreferrer">
                <Send />
                Telegram
              </a>
            </Button>
          </div>
          <div className="flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50/70 p-3 text-[13px] text-slate-700">
            <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
            <ul className="space-y-0.5">
              <li>Ссылка работает {INVITE_HOURS} часов и только один раз.</li>
              <li>Вход — по номеру {employee.phone ? formatPhone(employee.phone) : "телефона"} и своему паролю.</li>
              <li>Ссылку видно только сейчас. Потеряли — дайте новую, старая перестанет работать.</li>
            </ul>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Готово
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, id, children, hint }: { label: string; id: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-slate-600" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** «Уволить …?»: date, what happens, the employee's drafts. */
export function FireDialog({
  employee,
  drafts,
  today,
  onClose,
  onConfirm,
}: {
  employee: EmployeeRow;
  drafts: number | null;
  today: string;
  onClose: () => void;
  onConfirm: (date: string) => Promise<string | null>;
}) {
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLogin = employee.access === "active" || employee.access === "closed" || employee.access === "invited";

  async function submit() {
    setBusy(true);
    setError(null);
    const problem = await onConfirm(date);
    setBusy(false);
    if (problem) setError(problem);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Уволить сотрудника?</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {employee.fullName}
            {employee.position ? ` · ${employee.position}` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="fired-on">
                Дата увольнения
              </label>
              <Input id="fired-on" type="date" value={date} min={employee.hiredOn ?? undefined} onChange={(event) => setDate(event.target.value)} className="w-48" />
            </div>
            <ul className="space-y-1.5 text-sm text-slate-700">
              {hasLogin ? <li>• Вход в систему закроется сразу на всех устройствах.</li> : null}
              <li>• Документы, история и выплаты останутся.</li>
              <li>• Карточка уйдёт в «Уволенные». Вернуть можно в любой момент.</li>
            </ul>
            {drafts ? (
              <div className="flex gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <span>
                  Черновиков документов: {drafts}. Они останутся — их сможет провести или удалить другой сотрудник.
                </span>
              </div>
            ) : null}
            {error ? <p className="rounded-md bg-red-50 p-2.5 text-sm text-red-700">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Назад
            </Button>
            <Button type="submit" className="bg-red-600 text-white hover:bg-red-700" disabled={busy || !date}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              Уволить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Сменить роль» or «Дать доступ»: pick a role, then save or make a link. */
export function RoleDialog({
  employee,
  isOwner,
  mode,
  onClose,
  onConfirm,
}: {
  employee: EmployeeRow;
  isOwner: boolean;
  mode: "change" | "grant";
  onClose: () => void;
  onConfirm: (role: Role) => Promise<string | null>;
}) {
  const [role, setRole] = useState<Role | null>(employee.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!role) {
      setError("Выберите роль.");
      return;
    }
    setBusy(true);
    setError(null);
    const problem = await onConfirm(role);
    setBusy(false);
    if (problem) setError(problem);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">{mode === "change" ? "Сменить роль" : "Дать доступ в систему"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {employee.fullName}
            {mode === "grant" && employee.phone ? ` · вход по номеру ${formatPhone(employee.phone)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogBody className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="role-select">
                Роль в системе
              </label>
              <RoleSelect id="role-select" value={role} onChange={setRole} isOwner={isOwner} />
              <p className="text-xs text-muted-foreground">Что может каждая роль — в «Настройки → Роли и права».</p>
            </div>
            {mode === "grant" && !employee.phone ? (
              <p className="rounded-md bg-amber-50 p-2.5 text-sm text-amber-800">
                В карточке нет телефона. Укажите его — по нему сотрудник будет входить.
              </p>
            ) : null}
            {error ? <p className="rounded-md bg-red-50 p-2.5 text-sm text-red-700">{error}</p> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !role}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {mode === "change" ? "Сохранить" : "Сделать ссылку"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
