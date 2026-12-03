// The till as an installable app: its own window and desktop icon, opens at /kassa.

export const dynamic = "force-static";

export function GET() {
  const manifest = {
    name: "Касса",
    short_name: "Касса",
    description: "Продажи в магазине: работает и без интернета",
    id: "/kassa",
    start_url: "/kassa",
    scope: "/kassa",
    display: "standalone",
    background_color: "#f8fafc",
    theme_color: "#3b82f6",
    lang: "ru",
    icons: [
      { src: "/kassa/app-icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/kassa/app-icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/kassa/app-icon/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
