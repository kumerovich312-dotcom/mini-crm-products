import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// The development server keeps its files in `.next-dev`, the build and `next start` — in `.next`.
// So a build never breaks a running dev server, and a built copy can be served next to it.
export default function config(phase: string): NextConfig {
  return {
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next",
  };
}
