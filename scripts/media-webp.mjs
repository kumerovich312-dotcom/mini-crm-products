// Makes light WebP copies for photos uploaded before the copies existed (migration 0010).
// Same sizes as src/lib/media-images.ts: up to 1600 px for the card, up to 480 px for lists.
// Safe to run again: photos that already have copies are skipped.
//
//   npm run media:webp
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { loadEnvFile } from "node:process";
import pg from "pg";
import sharp from "sharp";

if (!process.env.DATABASE_URL) {
  try {
    loadEnvFile(resolve(process.cwd(), ".env.local"));
  } catch {
    // DATABASE_URL validation below provides the actionable error.
  }
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing.");

const root = resolve(process.env.UPLOAD_DIR || resolve(process.cwd(), "uploads"), "product-media");

/** "/media/<company>/<product>/<file>" → path under the upload root, or null outside it. */
function filePath(url) {
  if (!url?.startsWith("/media/")) return null;
  const relative = url.slice("/media/".length).split("/").map(decodeURIComponent).join("/");
  const target = resolve(root, relative);
  return target.startsWith(`${root}${sep}`) ? { relative, target } : null;
}

const publicUrl = (relative) => `/media/${relative.split("/").map(encodeURIComponent).join("/")}`;

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
let done = 0;
let failed = 0;
try {
  const photos = await client.query(
    `select id, original_url from product_media
     where media_type = 'photo' and (thumbnail_url is null or thumbnail_url = original_url)
     order by created_at`,
  );
  for (const photo of photos.rows) {
    const source = filePath(photo.original_url);
    if (!source) {
      failed += 1;
      continue;
    }
    const base = source.relative.replace(/\.[^./]+$/, "");
    try {
      await stat(source.target);
      await sharp(source.target).rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 }).toFile(resolve(root, `${base}.webp`));
      await sharp(source.target).rotate()
        .resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 76 }).toFile(resolve(root, `${base}.thumb.webp`));
      await client.query("update product_media set processed_url = $2, thumbnail_url = $3 where id = $1", [
        photo.id,
        publicUrl(`${base}.webp`),
        publicUrl(`${base}.thumb.webp`),
      ]);
      done += 1;
    } catch (error) {
      failed += 1;
      console.warn(`Skipped ${photo.original_url}: ${error instanceof Error ? error.message : error}`);
    }
  }
  console.log(`WebP copies made: ${done}; skipped: ${failed}.`);
} finally {
  await client.end();
}
