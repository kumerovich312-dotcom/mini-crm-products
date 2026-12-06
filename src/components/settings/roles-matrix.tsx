"use client";

import { Fragment, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Info, Loader2, Lock, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { selectClassName } from "@/components/ui/select-style";
import { cn } from "@/lib/utils";
import { resetRoleRights, saveRoleRights, type RoleRightChange } from "@/modules/company/roles.actions";
import {
  PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_INFO,
  ROLES,
  ROLE_LABELS,
  allowedByDefault,
  type Permission,
  type PermissionGroup,
  type Role,
} from "@/server/permissions";

const key = (role: Role, permission: Permission) => `${role}:${permission}`;

/** The «Действие» column stays in place while the role columns scroll sideways (a tablet held upright). */
const STICKY = "md:sticky md:left-0 md:z-10 md:shadow-[1px_0_0_hsl(var(--border))] lg:shadow-none";

function Tick({
  checked,
  locked,
  disabled,
  onClick,
  label,
}: {
  checked: boolean;
  locked?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={locked ? "У владельца все права" : undefined}
      disabled={disabled || locked}
      onClick={onClick}
      className={cn(
        // The invisible ::before makes the 18-px box a 38-px target for a finger.
        "relative inline-flex size-[18px] items-center justify-center rounded-[5px] border-2 transition-colors before:absolute before:-inset-2.5 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        checked ? "border-primary bg-primary text-white" : "border-slate-300 bg-white",
        locked && "border-slate-400 bg-slate-400",
        disabled && !locked && "cursor-not-allowed opacity-60",
        !disabled && !locked && "hover:border-primary",
      )}
    >
      {checked ? <Check className="size-3" strokeWidth={3.5} /> : null}
    </button>
  );
}

export function RolesMatrix({ canEdit, overrides }: { canEdit: boolean; overrides: RoleRightChange[] }) {
  const router = useRouter();
  const [group, setGroup] = useState<PermissionGroup>("stock");
  // Eight role columns do not fit a phone: it shows one role at a time, picked from a list.
  const [phoneRole, setPhoneRole] = useState<Role>("admin");
  const [pending, setPending] = useState<Map<string, boolean>>(new Map());
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, startTransition] = useTransition();

  const saved = useMemo(() => new Map(overrides.map((item) => [key(item.role, item.permission), item.allowed])), [overrides]);
  const savedValue = (role: Role, permission: Permission) =>
    saved.get(key(role, permission)) ?? allowedByDefault(role, permission);
  const value = (role: Role, permission: Permission) =>
    pending.get(key(role, permission)) ?? savedValue(role, permission);

  const rows = PERMISSIONS.filter((permission) => PERMISSION_INFO[permission].group === group);
  const counts = Object.fromEntries(
    PERMISSION_GROUPS.map((item) => [item.id, PERMISSIONS.filter((p) => PERMISSION_INFO[p].group === item.id).length]),
  );

  function toggle(role: Role, permission: Permission) {
    setMessage(null);
    setPending((current) => {
      const next = new Map(current);
      const wanted = !value(role, permission);
      if (wanted === savedValue(role, permission)) next.delete(key(role, permission));
      else next.set(key(role, permission), wanted);
      return next;
    });
  }

  const changes: RoleRightChange[] = [...pending.entries()].map(([itemKey, allowed]) => {
    const [role, permission] = itemKey.split(":") as [Role, Permission];
    return { role, permission, allowed };
  });

  function save() {
    startTransition(async () => {
      const result = await saveRoleRights(changes);
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      setPending(new Map());
      setMessage({ tone: "ok", text: "Права сохранены. Сотрудники увидят их при следующем действии." });
      router.refresh();
    });
  }

  function reset() {
    startTransition(async () => {
      const result = await resetRoleRights();
      setConfirmReset(false);
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      setPending(new Map());
      setMessage({
        tone: "ok",
        text: result.data.changed ? "Все роли снова с правами по умолчанию." : "Права и так были по умолчанию.",
      });
      router.refresh();
    });
  }

  let lastSection = "";
  const pendingText = changes
    .slice(0, 2)
    .map((change) => `${ROLE_LABELS[change.role]} — «${PERMISSION_INFO[change.permission].label}»`)
    .join(", ");

  return (
    <div className="space-y-3">
      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {confirmReset ? (
            <>
              <span className="text-sm text-muted-foreground">Вернуть всем ролям права по умолчанию?</span>
              <Button variant="outline" size="sm" onClick={() => setConfirmReset(false)} disabled={busy}>
                Нет
              </Button>
              <Button size="sm" className="bg-red-600 hover:bg-red-700" onClick={reset} disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                Да, сбросить
              </Button>
            </>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmReset(true)} disabled={busy || overrides.length === 0}>
              <RotateCcw />
              Сбросить к умолчанию
            </Button>
          )}
        </div>
      ) : null}

      {message ? (
        <div
          className={cn(
            "rounded-lg border px-4 py-3 text-sm",
            message.tone === "ok" ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-red-100 bg-red-50 text-red-700",
          )}
        >
          {message.text}
        </div>
      ) : null}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap gap-1 border-b px-2 py-2 sm:px-4 sm:py-2.5">
          {PERMISSION_GROUPS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setGroup(item.id)}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm transition-colors",
                group === item.id ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {item.label}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">{counts[item.id]}</span>
            </button>
          ))}
        </div>
        <label className="flex items-center gap-3 border-b px-4 py-2.5 md:hidden">
          <span className="shrink-0 text-sm font-medium text-muted-foreground">Роль</span>
          <select className={selectClassName} value={phoneRole} onChange={(event) => setPhoneRole(event.target.value as Role)} aria-label="Роль">
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
                {role === "owner" ? " — все права" : ""}
              </option>
            ))}
          </select>
        </label>
        {/* From a tablet up all roles are columns. On a tablet held upright they scroll past the action names,
            which stay in place; from 1024 px the table fits. */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm md:min-w-[860px] lg:min-w-0">
            <thead>
              <tr className="border-b bg-slate-50 text-xs text-muted-foreground">
                <th className={cn("px-4 py-2.5 text-left font-semibold uppercase tracking-wide md:bg-slate-50", STICKY)}>Действие</th>
                {ROLES.map((role) => (
                  <th
                    key={role}
                    className={cn(
                      "w-[112px] px-1 py-2.5 text-center text-[12.5px] font-medium leading-tight text-slate-700 md:w-[72px] md:px-1.5 xl:w-[82px] min-[1400px]:w-[92px]",
                      role !== phoneRole && "hidden md:table-cell",
                    )}
                  >
                    {ROLE_LABELS[role]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((permission) => {
                const info = PERMISSION_INFO[permission];
                const sectionRow =
                  info.section !== lastSection ? (
                    <tr className="border-b bg-slate-50/70">
                      <td
                        colSpan={ROLES.length + 1}
                        className="px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400"
                      >
                        <span className="inline-block md:sticky md:left-4">{info.section}</span>
                      </td>
                    </tr>
                  ) : null;
                lastSection = info.section;
                return (
                  <Fragment key={permission}>
                    {sectionRow}
                    <tr className="border-b last:border-b-0">
                      <td className={cn("px-4 py-2.5 md:bg-white", STICKY)}>
                        <p className="font-medium">
                          {info.label}
                          {info.ownerOnly ? <Lock className="ml-1.5 inline size-3.5 text-muted-foreground" /> : null}
                        </p>
                        <p className="text-xs text-muted-foreground">{info.hint}</p>
                      </td>
                      {ROLES.map((role) => {
                        const isOwner = role === "owner";
                        const checked = isOwner || value(role, permission);
                        const changed = pending.has(key(role, permission));
                        const notDefault = !isOwner && !info.ownerOnly && checked !== allowedByDefault(role, permission);
                        return (
                          <td
                            key={role}
                            className={cn(
                              "px-1 py-2 text-center align-middle md:px-1.5",
                              changed ? "bg-amber-50" : notDefault && "bg-blue-50/60",
                              role !== phoneRole && "hidden md:table-cell",
                            )}
                          >
                            <Tick
                              checked={checked}
                              locked={isOwner}
                              disabled={!canEdit || busy || !!info.ownerOnly}
                              onClick={() => toggle(role, permission)}
                              label={`${ROLE_LABELS[role]}: ${info.label}`}
                            />
                            {changed ? (
                              <span className="block text-[10.5px] text-amber-700">изменено</span>
                            ) : notDefault ? (
                              <span className="block text-[10.5px] text-blue-700">не по умолчанию</span>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {changes.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-amber-50 px-4 py-3">
            <Info className="size-4 shrink-0 text-amber-600" />
            {/* basis-48: on a phone the buttons go under the text instead of squeezing it into a narrow column. */}
            <span className="min-w-0 flex-1 basis-48 text-sm text-amber-900">
              {changes.length === 1 ? "1 изменение" : `Изменений: ${changes.length}`}: {pendingText}
              {changes.length > 2 ? " и другие" : ""}
            </span>
            <div className="ml-auto flex gap-3">
              <Button variant="outline" onClick={() => setPending(new Map())} disabled={busy}>
                Отменить
              </Button>
              <Button onClick={save} disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                Сохранить
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50 px-3.5 py-3 text-sm text-blue-950">
          <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
          <p>
            <b>Галочки по умолчанию ставим мы</b>, владелец меняет их под свою компанию. У владельца всегда все права — их
            не снять. Каждое изменение прав попадает в журнал действий.
            {canEdit ? null : " Менять права может только владелец."}
          </p>
        </div>
        <div className="flex gap-2.5 rounded-lg border border-blue-100 bg-blue-50 px-3.5 py-3 text-sm text-blue-950">
          <Info className="mt-0.5 size-4 shrink-0 text-blue-600" />
          <p>
            <b>Продавец</b> работает в магазине, <b>HR</b> ведёт сотрудников и зарплату — их разделы появятся на следующих
            этапах. Роль сотруднику и его точку назначат в разделе «Сотрудники».
          </p>
        </div>
      </div>
    </div>
  );
}
