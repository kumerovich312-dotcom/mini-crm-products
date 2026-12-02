import { resolve, sep } from "node:path";

export function getUploadRoot() {
  return resolve(process.env.UPLOAD_DIR || resolve(process.cwd(), "uploads"), "product-media");
}

export function resolveMediaPath(relativePath: string) {
  const root = getUploadRoot();
  const target = resolve(root, relativePath);
  if (target !== root && !target.startsWith(`${root}${sep}`)) throw new Error("Invalid media path.");
  return target;
}

export function publicMediaUrl(relativePath: string) {
  const path = relativePath.split("/").map(encodeURIComponent).join("/");
  const base = (process.env.PUBLIC_APP_URL || "").replace(/\/$/, "");
  return `${base}/media/${path}`;
}
