import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

function uploadRoot() {
  return resolve(process.env.UPLOAD_DIR || resolve(process.cwd(), "..", "..", "uploads"), "product-media");
}

function filePath(relativePath: string) {
  const root = uploadRoot();
  const target = resolve(root, relativePath);
  if (target !== root && !target.startsWith(`${root}${sep}`)) throw new Error("Invalid media path.");
  return target;
}

export async function saveMedia(relativePath: string, data: ArrayBuffer) {
  const target = filePath(relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, Buffer.from(data), { flag: "wx" });
}

export function mediaUrl(relativePath: string) {
  const base = (process.env.PUBLIC_APP_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("PUBLIC_APP_URL is missing.");
  return `${base}/media/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}
