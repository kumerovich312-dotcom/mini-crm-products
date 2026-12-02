import Link from "next/link";
import { ChevronLeft } from "lucide-react";

type PageHeaderProps = {
  title: string;
  description?: React.ReactNode;
  /** Link back to the parent list, e.g. from a product card to the products. */
  back?: { href: string; label: string };
  action?: React.ReactNode;
};

// The page title is the only h1 on the page: one short line of description, actions wrap under it when narrow.
export function PageHeader({ title, description, back, action }: PageHeaderProps) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-72">
        {back ? (
          <Link
            href={back.href}
            className="mb-1 inline-flex items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-primary"
          >
            <ChevronLeft className="size-4" />
            {back.label}
          </Link>
        ) : null}
        <h1 className="text-xl font-semibold leading-tight md:text-2xl">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}
