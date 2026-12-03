import type { Metadata } from "next";
import Link from "next/link";
import { LinkIcon } from "lucide-react";

import { AcceptInviteForm } from "@/components/staff/accept-invite-form";
import { previewInvite } from "@/modules/staff/invites";

export const dynamic = "force-dynamic";

// The link is a one-time secret: no search engines, and it never leaves in a Referer header.
export const metadata: Metadata = {
  title: "Приглашение",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const preview = await previewInvite(token);
  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-b from-blue-50/80 to-slate-50 px-4 py-10">
      <div className="w-full max-w-[420px] rounded-2xl border bg-white p-7 shadow-[0_10px_40px_rgba(15,23,42,0.08)]">
        {preview.ok ? (
          <AcceptInviteForm token={token} preview={preview} />
        ) : (
          <div className="text-center">
            <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
              <LinkIcon className="size-5" />
            </div>
            <h1 className="text-lg font-semibold">Ссылка не работает</h1>
            <p className="mt-2 text-sm text-muted-foreground">{preview.problem}</p>
            <Link href="/login" className="mt-5 inline-block text-sm font-medium text-primary hover:underline">
              Перейти ко входу
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}
