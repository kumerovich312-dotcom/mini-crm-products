import { stat } from "node:fs/promises";

import { resolveMediaPath } from "@/lib/media";
import { ActionError } from "@/server/context";

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp)$/i;

/**
 * Checks a file already stored through /api/media/upload before a record points to it:
 * it must sit in `<companyId>/<folder>/`, be a PNG, JPEG or WebP image and fit the size limit.
 * SVG is not accepted: it can carry scripts and is served from the app's own origin.
 * Returns the checked path. `label` starts the error text, e.g. "Логотип" or "Картинка категории".
 */
export async function assertStoredImage(
  companyId: string,
  path: unknown,
  options: { folder: string; maxBytes: number; label: string },
): Promise<string> {
  const value = String(path ?? "");
  const prefix = `${companyId}/${options.folder}/`;
  const fileName = value.startsWith(prefix) ? value.slice(prefix.length) : "";
  if (!fileName || fileName.length > 200 || /[/\\\0]/.test(fileName) || !IMAGE_EXTENSIONS.test(fileName)) {
    throw new ActionError(`${options.label}: нужен файл PNG, JPG или WebP.`);
  }

  let size: number;
  try {
    const info = await stat(resolveMediaPath(value));
    if (!info.isFile()) throw new Error("not a file");
    size = info.size;
  } catch {
    throw new ActionError(`${options.label}: файл не найден, загрузите его ещё раз.`, 404);
  }
  if (size > options.maxBytes) {
    throw new ActionError(`${options.label}: файл больше ${Math.round(options.maxBytes / 1024 / 1024)} МБ.`);
  }
  return value;
}
