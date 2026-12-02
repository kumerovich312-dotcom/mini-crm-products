// Browser helpers for product media files. The file itself goes through the explicit
// upload route (/api/media/upload) and is served from /media/<path>; the product_media
// rows that point to it are written by server actions.
//
// No "use client" directive: mediaPublicUrl is a pure function that server code may import too.

export type MediaUploadResult = { path: string; error: null } | { path: null; error: string };

/**
 * Stores `file` at `path` (relative to the company's media folder, `<companyId>/...`).
 * Returns an error message when the server rejects the upload; throws only when the
 * request itself cannot be sent.
 */
export async function uploadMediaFile(
  path: string,
  file: Blob,
  options: { contentType?: string; upsert?: boolean } = {},
): Promise<MediaUploadResult> {
  const form = new FormData();
  form.set("path", path);
  form.set("file", file);
  if (options.contentType) form.set("contentType", options.contentType);
  form.set("upsert", String(options.upsert === true));

  const response = await fetch("/api/media/upload", { method: "POST", body: form });
  const payload = (await response.json().catch(() => ({}))) as { path?: unknown; error?: unknown };

  if (!response.ok) {
    return { path: null, error: typeof payload.error === "string" ? payload.error : "File upload failed." };
  }

  return { path: typeof payload.path === "string" ? payload.path : path, error: null };
}

/** Public URL of a stored media file, e.g. `/media/<companyId>/<productId>/<file>`. */
export function mediaPublicUrl(path: string) {
  return `/media/${path.split("/").map(encodeURIComponent).join("/")}`;
}
