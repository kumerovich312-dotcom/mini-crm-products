import { Sidebar } from "@/components/layout/sidebar";
import { TopHeader } from "@/components/layout/top-header";
import type { Role } from "@/server/permissions";

// Access is checked on the server in app/dashboard/layout.tsx before this renders.
export function DashboardShell({
  children,
  companyName,
  role,
}: {
  children: React.ReactNode;
  companyName: string | null;
  role: Role | null;
}) {
  return (
    <div className="min-h-screen bg-slate-50">
      <div className="flex min-h-screen">
        <Sidebar role={role} />
        <div className="min-w-0 flex-1">
          <TopHeader companyName={companyName ?? "Компания"} role={role} />
          <main className="mx-auto w-full max-w-7xl px-4 py-6 md:px-6">{children}</main>
        </div>
      </div>
    </div>
  );
}
