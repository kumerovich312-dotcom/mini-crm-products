import { readFile } from "node:fs/promises";
import { extname } from "node:path";

import { resolveMediaPath } from "@/lib/media";

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

export async function GET(_request: Request, context: { params: Promise<{ path: string[] }> }) {
  try {
    const { path } = await context.params;
    const relativePath = path.join("/");
    const file = await readFile(resolveMediaPath(relativePath));
    return new Response(file, {
      headers: {
        "content-type": CONTENT_TYPES[extname(relativePath).toLowerCase()] || "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
