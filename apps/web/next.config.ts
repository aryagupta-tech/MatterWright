import path from "node:path";
import type { NextConfig } from "next";

const root = path.join(import.meta.dirname, "../..");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@matterwright/ir", "@matterwright/emulator", "three"],
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The API is proxied by src/app/api/v1/[...path]/route.ts rather than by
  // `rewrites()`: rewrites are frozen at build time, so one image could not be
  // pointed at a different MW_API_URL.
};
export default config;
