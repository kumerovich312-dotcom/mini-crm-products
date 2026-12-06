"use server";

// «Настройки → Кассы и экран покупателя»: the shop's payment QR for the customer display. Every function
// is a public entry point: it checks the rights, validates the input and runs in runAction().

import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { PoolClient } from "pg";
import sharp from "sharp";

import { resolveMediaPath } from "@/lib/media";
import { mediaPublicUrl } from "@/lib/media-client";
import { runAction, withTransaction, type ActionResult } from "@/server/action";
import { recordAudit } from "@/server/audit";
import { ActionError, requirePermission } from "@/server/context";

/** The browser shrinks the picture before sending; a bigger one is not a QR snapshot. */
const QR_MAX_BYTES = 900 * 1024;
const QR_SIDE = 1000;

/** The company's display row locked for the change (made when there is none yet); returns the QR it holds. */
async function lockDisplay(client: PoolClient, companyId: string): Promise<string | null> {
  await client.query("insert into pos_displays (company_id) values ($1) on conflict do nothing", [companyId]);
  const row = await client.query<{ qr_path: string | null }>("select qr_path from pos_displays where company_id = $1 for update", [companyId]);
  return row.rows[0]?.qr_path ?? null;
}

const removeFile = (path: string | null) => (path ? unlink(resolveMediaPath(path)).catch(() => undefined) : Promise.resolve());

/** The form holds `file`: a snapshot of the shop's payment QR from the bank's app. */
export async function uploadDisplayQr(form: FormData): Promise<ActionResult<{ qrUrl: string }>> {
  return runAction("Customer display QR upload error", async () => {
    const context = await requirePermission("pos.registers");
    const file = form?.get("file");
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

    const path = `${context.companyId}/pos/qr-${randomBytes(8).toString("hex")}.webp`;
    const target = resolveMediaPath(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, picture);
    try {
      const before = await withTransaction(async (client) => {
        const old = await lockDisplay(client, context.companyId);
        await client.query("update pos_displays set qr_path = $2, updated_by = $3 where company_id = $1", [context.companyId, path, context.userId]);
        await recordAudit(
          context,
          {
            action: "pos_display.update",
            entityType: "pos_display",
            entityId: context.companyId,
            summary: `Экран покупателя: ${old ? "заменён" : "загружен"} QR для оплаты`,
            details: { changes: { qr: { from: old, to: path } } },
          },
          client,
        );
        return old;
      });
      await removeFile(before);
    } catch (error) {
      await removeFile(path);
      throw error;
    }
    return { qrUrl: mediaPublicUrl(path) };
  });
}

export async function removeDisplayQr(): Promise<ActionResult<null>> {
  return runAction("Customer display QR remove error", async () => {
    const context = await requirePermission("pos.registers");
    const before = await withTransaction(async (client) => {
      const old = await lockDisplay(client, context.companyId);
      if (!old) return null;
      await client.query("update pos_displays set qr_path = null, updated_by = $2 where company_id = $1", [context.companyId, context.userId]);
      await recordAudit(
        context,
        {
          action: "pos_display.update",
          entityType: "pos_display",
          entityId: context.companyId,
          summary: "Экран покупателя: убран QR для оплаты",
          details: { changes: { qr: { from: old, to: null } } },
        },
        client,
      );
      return old;
    });
    await removeFile(before);
    return null;
  });
}
