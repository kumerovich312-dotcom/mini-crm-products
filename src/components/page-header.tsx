import Link from "next/link";
import { ChevronLeft } from "lucide-react";

import { PageHint } from "@/components/page-hint";

type PageHeaderProps = {
  title: string;
  /** What the page is for. Shown with the notes under the "!" next to the title, not on the page. */
  description?: React.ReactNode;
  /** More notes about the page: limits, rules, what to keep in mind. Paragraphs. */
  hint?: React.ReactNode;
  /** Link back to the parent list, e.g. from a product card to the products. */
  back?: { href: string; label: string };
  action?: React.ReactNode;
  /** Small status next to the title, e.g. «Черновик». */
  badge?: React.ReactNode;
};

// One compact row: the title (the only h1 on the page) with a "!" for the explanations, actions on the right.
export function PageHeader({ title, description, hint, back, action, badge }: PageHeaderProps) {
  const notes =
    description || hint ? (
      <>
        {description ? <p>{description}</p> : null}
        {hint}
      </>
    ) : null;

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <div className="relative min-w-0 flex-1 basis-60">
        {back ? (
          <Link
            href={back.href}
            className="inline-flex items-center text-xs text-muted-foreground transition-colors hover:text-primary"
          >
            <ChevronLeft className="size-3.5" />
            {back.label}
          </Link>
        ) : null}
        {/* A long title takes two lines and the badge drops under it: on a phone neither is cut to a few letters. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-1">
            <h1 className="line-clamp-2 min-w-0 text-lg font-semibold leading-tight [overflow-wrap:anywhere] md:text-xl" title={title}>
              {title}
            </h1>
            {notes ? <PageHint>{notes}</PageHint> : null}
          </div>
          {badge ? <div className="flex min-w-0 flex-wrap items-center gap-2">{badge}</div> : null}
        </div>
      </div>
      {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}
