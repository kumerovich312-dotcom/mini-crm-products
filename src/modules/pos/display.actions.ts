"use server";

// «Настройки → Кассы → Экран покупателя»: the payment QR of a point, the payee's name and the line for
// the idle screen. Every function is a public entry point: it checks the rights, validates the input
// and runs in runAction().

import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { PoolClient } from "pg";
import sharp from "sharp";

import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { NOTE_MAX, PAYEE_MAX } from "@/modules/pos/display";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The browser shrinks the picture before sending; a bigger one is not a QR snapshot. */
const QR_MAX_BYTES = 900 * 1024;
const QR_SIDE = 1000;

type LockedPoint = { name: string; qr_path: string | null; payee: string | null; note: string | null };

function requirePoint(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new ActionError("Точка не найдена.", 404);
  return value;
}

function cleanLine(value: unknown, max: number, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ActionError(`Проверьте поле «${label}».`);
  const text = value.trim().replace(/\s+/g, " ");
  if (text.length > max) throw new ActionError(`«${label}» — не больше ${max} символов.`);
  return text || null;
}

/** The point with its display row locked for the change (the row is made when there is none yet). */
async function lockPoint(client: PoolClient, companyId: string, warehouseId: string): Promise<LockedPoint> {
  const point = await client.query<{ name: string }>(
    "select name from warehouses where company_id = $1 and id = $2 and archived_at is null for share",
    [companyId, warehouseId],
  );
  if (!point.rows[0]) throw new ActionError("Точка не найдена или в архиве.", 404);
  await client.query("insert into pos_displays (company_id, warehouse_id) values ($1, $2) on conflict do nothing", [companyId, warehouseId]);
  const row = await client.query<{ qr_path: string | null; payee: string | null; note: string | null }>(
    "select qr_path, payee, note from pos_displays where company_id = $1 and warehouse_id = $2 for update",
    [companyId, warehouseId],
  );
  return { name: point.rows[0].name, ...row.rows[0] };
}

const removeFile = (path: string | null) => (path ? unlink(resolveMediaPath(path)).catch(() => undefined) : Promise.resolve());

export async function savePointDisplay(input: { warehouseId: string; payee?: string | null; note?: string | null }): Promise<ActionResult<null>> {
  return runAction("Customer display save error", async () => {
    const context = await requirePermission("pos.registers");
    const warehouseId = requirePoint(input?.warehouseId);
    const payee = cleanLine(input?.payee, PAYEE_MAX, "Получатель");
    const note = cleanLine(input?.note, NOTE_MAX, "Строка объявления");
    return withTransaction(async (client) => {
      const point = await lockPoint(client, context.companyId, warehouseId);
      const changes: Record<string, { from: string | null; to: string | null }> = {};
      if (point.payee !== payee) changes.payee = { from: point.payee, to: payee };
      if (point.note !== note) changes.note = { from: point.note, to: note };
      if (Object.keys(changes).length === 0) return null;
      await client.query("update pos_displays set payee = $3, note = $4, updated_by = $5 where company_id = $1 and warehouse_id = $2", [
        context.companyId,
        warehouseId,
        payee,
        note,
        context.userId,
      ]);
      await recordAudit(
        context,
        {
          action: "pos_display.update",
          entityType: "pos_display",
          entityId: warehouseId,
          summary: `Экран покупателя точки «${point.name}»: изменены надписи`,
          details: { point: point.name, changes },
        },
        client,
      );
      return null;
    });
  });
}

/** The form holds `warehouseId` and `file`: a snapshot of the shop's payment QR from the bank's app. */
export async function uploadPointDisplayQr(form: FormData): Promise<ActionResult<{ qrUrl: string }>> {
  return runAction("Customer display QR upload error", async () => {
    const context = await requirePermission("pos.registers");
    const warehouseId = requirePoint(form?.get("warehouseId"));
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ActionError("Выберите картинку с QR.");
    if (file.size > QR_MAX_BYTES) throw new ActionError("Картинка слишком большая. Нужен снимок экрана с QR из приложения банка.");

    // sharp reads only real pictures; the copy is turned as the camera held it and kept light.
    let picture: Buffer;
    try {
      picture = await sharp(Buffer.from(await file.arrayBuffer()))
        .rotate()
        .resize({ width: QR_SIDE, height: QR_SIDE, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 92 })
        .toBuffer();
    } catch {
      throw new ActionError("Не получилось прочитать картинку. Подойдёт снимок экрана с QR: PNG или JPG.");
    }

    const path = `${context.companyId}/pos/qr-${warehouseId}-${randomBytes(6).toString("hex")}.webp`;
    const target = resolveMediaPath(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, picture);
    try {
      const before = await withTransaction(async (client) => {
        const point = await lockPoint(client, context.companyId, warehouseId);
        await client.query("update pos_displays set qr_path = $3, updated_by = $4 where company_id = $1 and warehouse_id = $2", [
          context.companyId,
          warehouseId,
          path,
          context.userId,
        ]);
        await recordAudit(
          context,
          {
            action: "pos_display.update",
            entityType: "pos_display",
            entityId: warehouseId,
            summary: `Экран покупателя точки «${point.name}»: ${point.qr_path ? "заменён" : "загружен"} QR для оплаты`,
            details: { point: point.name, changes: { qr: { from: point.qr_path, to: path } } },
          },
          client,
        );
        return point.qr_path;
      });
      await removeFile(before);
    } catch (error) {
      await removeFile(path);
      throw error;
    }
    return { qrUrl: mediaPublicUrl(path) };
  });
}

export async function removePointDisplayQr(warehouseId: string): Promise<ActionResult<null>> {
  return runAction("Customer display QR remove error", async () => {
    const context = await requirePermission("pos.registers");
    const pointId = requirePoint(warehouseId);
    const before = await withTransaction(async (client) => {
      const point = await lockPoint(client, context.companyId, pointId);
      if (!point.qr_path) return null;
      await client.query("update pos_displays set qr_path = null, updated_by = $3 where company_id = $1 and warehouse_id = $2", [
        context.companyId,
        pointId,
        context.userId,
      ]);
      await recordAudit(
        context,
        {
          action: "pos_display.update",
          entityType: "pos_display",
          entityId: pointId,
          summary: `Экран покупателя точки «${point.name}»: убран QR для оплаты`,
          details: { point: point.name, changes: { qr: { from: point.qr_path, to: null } } },
        },
        client,
      );
      return point.qr_path;
    });
    await removeFile(before);
    return null;
  });
}
