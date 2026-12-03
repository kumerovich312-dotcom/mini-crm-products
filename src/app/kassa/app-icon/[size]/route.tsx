import { ImageResponse } from "next/og";

// The app icon: a blue square with the letter, like the logo of the panel.

export async function GET(_request: Request, { params }: { params: Promise<{ size: string }> }) {
  const { size } = await params;
  const px = size === "512" ? 512 : 192;
  return new ImageResponse(
    (
      <div
        style={{
          width: px,
          height: px,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#3b82f6",
          color: "#ffffff",
          fontSize: Math.round(px * 0.56),
          fontWeight: 700,
        }}
      >
        C
      </div>
    ),
    { width: px, height: px, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
