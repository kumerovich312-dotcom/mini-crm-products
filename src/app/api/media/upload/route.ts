import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { resolveMediaPath } from "@/lib/media";
import { has, isRole } from "@/server/permissions";
import { loadPermissions } from "@/server/rights";

const MAX_SIZE = 300 * 1024 * 1024;

export async function POST(request: Request) {
  const session = await getSession();
  if (!session?.companyId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isRole(session.role) || !has({ permissions: await loadPermissions(session.companyId, session.role) }, "catalog.edit")) {
    return NextResponse.json({ error: "Недостаточно прав для этого действия." }, { status: 403 });
  }

  const form = await request.formData();
  const path = form.get("path");
  const file = form.get("file");
  const upsert = form.get("upsert") === "true";
  if (typeof path !== "string" || !(file instanceof File)) return NextResponse.json({ error: "Invalid upload." }, { status: 400 });
  if (!path.startsWith(`${session.companyId}/`)) return NextResponse.json({ error: "Invalid company path." }, { status: 403 });
  if (file.size > MAX_SIZE) return NextResponse.json({ error: "File is too large." }, { status: 413 });

  const target = resolveMediaPath(path);
  if (!upsert) {
    try {
      await stat(target);
      return NextResponse.json({ error: "File already exists." }, { status: 409 });
    } catch {
      // The target is available.
    }
  }

  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, Buffer.from(await file.arrayBuffer()), { flag: upsert ? "w" : "wx" });
  return NextResponse.json({ path });
}
