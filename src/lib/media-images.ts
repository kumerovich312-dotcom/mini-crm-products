import { stat } from "node:fs/promises";

import sharp from "sharp";

import { resolveMediaPath } from "@/lib/media";

const LARGE_SIDE = 1600;
const THUMBNAIL_SIDE = 480;

export type WebpCopies = { processedPath: string; thumbnailPath: string; size: number };

/**
 * Light WebP copies of an uploaded photo next to the original: up to 1600 px for the card and the
 * site, up to 480 px for lists and the bot. The photo is turned as the camera held it.
 * Returns null when the file is not an image sharp can read (the original is then shown as is).
 */
export async function makeWebpCopies(relativePath: string): Promise<WebpCopies | null> {
  const dot = relativePath.lastIndexOf(".");
  const base = dot > relativePath.lastIndexOf("/") ? relativePath.slice(0, dot) : relativePath;
  const processedPath = `${base}.webp`;
  const thumbnailPath = `${base}.thumb.webp`;
  try {
    const source = resolveMediaPath(relativePath);
    // Huge panoramas and broken files must not hang the server: sharp's pixel limit stays on.
    await sharp(source)
      .rotate()
      .resize({ width: LARGE_SIDE, height: LARGE_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(resolveMediaPath(processedPath));
    await sharp(source)
      .rotate()
      .resize({ width: THUMBNAIL_SIDE, height: THUMBNAIL_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 })
      .toFile(resolveMediaPath(thumbnailPath));
    const info = await stat(resolveMediaPath(processedPath));
    return { processedPath, thumbnailPath, size: info.size };
  } catch (error) {
    console.warn("WebP copy failed", { path: relativePath, error: error instanceof Error ? error.message : error });
    return null;
  }
}
