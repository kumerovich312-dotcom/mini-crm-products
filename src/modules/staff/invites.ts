// One-time links on which an employee sets the password: «Добавить и пригласить», «Новая ссылка для пароля».
// Only the hash of a link is stored; the link itself is shown once to whoever made it.
// No "use server": acceptInvite() is called from the public route /api/auth/accept-invite.

import { createHash, randomBytes } from "node:crypto";

import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";

import { createSession, deleteUserSessions } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { recordAudit } from "@/server/audit";
import { withTransaction } from "@/server/action";
import { ActionError } from "@/server/context";
import { isRole, type Role } from "@/server/permissions";
import { INVITE_HOURS, type InviteLink } from "@/modules/staff/types";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * A new link for the employee; the previous open link stops working.
 * `role` — the role of a new login; null when the link only sets a new password.
 */
export async function createInvite(
  client: PoolClient,
  invite: { companyId: string; employeeId: string; role: Role | null; createdBy: string },
): Promise<InviteLink> {
  await client.query(
    `update staff_invites set revoked_at = now()
     where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null`,
    [invite.companyId, invite.employeeId],
  );
  const token = randomBytes(32).toString("base64url");
  const result = await client.query<{ expiresAt: string }>(
    `insert into staff_invites (company_id, employee_id, role, token_hash, expires_at, created_by)
     values ($1, $2, $3, $4, now() + make_interval(hours => $5), $6)
     returning expires_at as "expiresAt"`,
    [invite.companyId, invite.employeeId, invite.role, hashToken(token), INVITE_HOURS, invite.createdBy],
  );
  return { token, expiresAt: result.rows[0].expiresAt };
}

/** Stops the employee's open link, if any. Returns whether there was one. */
export async function revokeInvites(client: PoolClient, companyId: string, employeeId: string): Promise<boolean> {
  const result = await client.query(
    `update staff_invites set revoked_at = now()
     where company_id = $1 and employee_id = $2 and used_at is null and revoked_at is null`,
    [companyId, employeeId],
  );
  return (result.rowCount ?? 0) > 0;
}

type InviteRow = {
  id: string;
  companyId: string;
  employeeId: string;
  role: Role | null;
  expiresAt: string;
  expired: boolean;
  usedAt: string | null;
  revokedAt: string | null;
  fullName: string;
  phone: string | null;
  firedOn: string | null;
  userId: string | null;
  companyName: string;
  warehouseName: string | null;
  currentRole: Role | null;
  disabledAt: string | null;
};

async function findInvite(token: string, runner: PoolClient | null, lock: boolean): Promise<InviteRow | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const result = await (runner ?? getPool()).query<InviteRow>(
    `select
       si.id, si.company_id as "companyId", si.employee_id as "employeeId", si.role,
       si.expires_at as "expiresAt", si.expires_at <= now() as expired,
       si.used_at as "usedAt", si.revoked_at as "revokedAt",
       e.full_name as "fullName", e.phone, e.fired_on as "firedOn", e.user_id as "userId",
       c.name as "companyName", w.name as "warehouseName",
       p.role as "currentRole", p.disabled_at as "disabledAt"
     from staff_invites si
     join employees e on e.company_id = si.company_id and e.id = si.employee_id
     join companies c on c.id = si.company_id
     left join warehouses w on w.company_id = e.company_id and w.id = e.warehouse_id
     left join profiles p on p.company_id = e.company_id and p.user_id = e.user_id
     where si.token_hash = $1
     ${lock ? "for update of si, e" : ""}`,
    [hashToken(token)],
  );
  return result.rows[0] ?? null;
}

/** Why a link does not work, in words for the employee; null when it works. */
function inviteProblem(invite: InviteRow | null): string | null {
  if (!invite) return "Ссылка не найдена. Проверьте, что скопировали её целиком, или попросите новую.";
  if (invite.usedAt) return "По этой ссылке пароль уже задан. Войдите по номеру телефона или попросите новую ссылку.";
  if (invite.revokedAt) return "Эта ссылка больше не работает: руководитель дал новую. Откройте последнюю ссылку.";
  if (invite.expired) return "Ссылка истекла. Попросите руководителя дать новую.";
  if (invite.firedOn) return "Доступ по этой ссылке закрыт. Обратитесь к руководителю.";
  if (invite.role === null && (!invite.userId || invite.disabledAt)) {
    return "Доступ в систему закрыт. Обратитесь к руководителю.";
  }
  if (invite.role !== null && invite.userId) return "Доступ уже открыт. Войдите по номеру телефона.";
  if (invite.role !== null && !invite.phone) return "В карточке сотрудника нет телефона. Попросите руководителя его указать.";
  return null;
}

export type InvitePreview =
  | {
      ok: true;
      companyName: string;
      fullName: string;
      role: Role;
      warehouseName: string | null;
      phone: string | null;
      expiresAt: string;
      /** Only a new password for an existing login. */
      passwordOnly: boolean;
    }
  | { ok: false; problem: string };

/** What the page /invite/[token] shows before the password is set. */
export async function previewInvite(token: string): Promise<InvitePreview> {
  const invite = await findInvite(token, null, false);
  const problem = inviteProblem(invite);
  if (problem || !invite) return { ok: false, problem: problem ?? "Ссылка не найдена." };
  const role = invite.role ?? invite.currentRole;
  if (!isRole(role)) return { ok: false, problem: "Ссылка не найдена." };
  return {
    ok: true,
    companyName: invite.companyName,
    fullName: invite.fullName,
    role,
    warehouseName: invite.warehouseName,
    phone: invite.phone,
    expiresAt: invite.expiresAt,
    passwordOnly: invite.role === null,
  };
}

/**
 * Sets the password on a link and signs the employee in. A new login is created with the phone
 * from the card and the role of the link; for an existing login only the password changes and
 * every other device is signed out.
 */
export async function acceptInvite(token: string, password: string): Promise<void> {
  if (password.length < 8) throw new ActionError("Пароль — не меньше 8 символов.");
  if (password.length > 200) throw new ActionError("Слишком длинный пароль.");
  const passwordHash = await bcrypt.hash(password, 12);

  await withTransaction(async (client) => {
    const invite = await findInvite(token, client, true);
    const problem = inviteProblem(invite);
    if (problem || !invite) throw new ActionError(problem ?? "Ссылка не найдена.", 400);

    let userId: string;
    let role: Role;
    if (invite.role !== null) {
      const phone = invite.phone as string;
      const taken = await client.query("select 1 from users where phone = $1", [phone]);
      if (taken.rowCount) {
        throw new ActionError("Этот номер уже используется для входа. Обратитесь к руководителю.", 409);
      }
      const created = await client.query<{ id: string }>(
        "insert into users (phone, password_hash) values ($1, $2) returning id",
        [phone, passwordHash],
      );
      userId = created.rows[0].id;
      role = invite.role;
      await client.query(
        "insert into profiles (user_id, company_id, email, full_name, role) values ($1, $2, null, $3, $4)",
        [userId, invite.companyId, invite.fullName, role],
      );
      await client.query("update employees set user_id = $3 where company_id = $1 and id = $2", [
        invite.companyId,
        invite.employeeId,
        userId,
      ]);
    } else {
      userId = invite.userId as string;
      role = invite.currentRole as Role;
      await client.query("update users set password_hash = $2 where id = $1", [userId, passwordHash]);
      await deleteUserSessions(userId, client);
    }
    await client.query("update staff_invites set used_at = now() where id = $1", [invite.id]);

    await recordAudit(
      { companyId: invite.companyId, userId, login: invite.phone ?? invite.fullName, fullName: invite.fullName, role },
      {
        action: invite.role !== null ? "employee.join" : "employee.password",
        entityType: "employee",
        entityId: invite.employeeId,
        summary:
          invite.role !== null
            ? `${invite.fullName}: пароль задан по ссылке, вход открыт`
            : `${invite.fullName}: новый пароль задан по ссылке`,
      },
      client,
    );
    await createSession(userId, client);
  });
}
