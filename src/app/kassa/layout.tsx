import type { Metadata, Viewport } from "next";

// The till app lives apart from the CRM: no side menu, its own manifest and service worker (/kassa/sw.js).

export const metadata: Metadata = {
  title: "Касса",
  description: "Продажи в магазине: работает и без интернета",
  manifest: "/kassa/manifest.webmanifest",
  icons: { icon: "/kassa/app-icon/192", apple: "/kassa/app-icon/192" },
  appleWebApp: { capable: true, title: "Касса" },
};

export const viewport: Viewport = { themeColor: "#3b82f6" };

// Only the receipt goes to the printer (80 mm tape).
const PRINT_CSS = `
@media print {
  @page { size: 80mm auto; margin: 3mm; }
  body * { visibility: hidden !important; }
  #kassa-print, #kassa-print * { visibility: visible !important; }
  #kassa-print { display: block !important; position: absolute; left: 0; top: 0; width: 74mm; }
}`;

export default function KassaLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <style>{PRINT_CSS}</style>
    </>
  );
}
