import path from "node:path";
import type { NextConfig } from "next";

const root = path.join(import.meta.dirname, "../..");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@matterwright/ir", "@matterwright/emulator", "three"],
  poweredByHeader: false,
  // Old links to the sign-in page still lead somewhere.
  async redirects() { return [{ source: "/login", destination: "/", permanent: false }]; },
  async headers() {
    // The API sends its own, stricter headers with each file; a second policy here would replace them.
    return [{ source: "/((?!api/).*)", headers: [
      { key: "x-content-type-options", value: "nosniff" },
      { key: "x-frame-options", value: "DENY" },
      { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
      { key: "permissions-policy", value: "camera=(), geolocation=(), microphone=(self)" },
      { key: "content-security-policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
    ] }, { source: "/devices/:file*", headers: [{ key: "cache-control", value: "public, max-age=86400" }] }];
  },
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The API is proxied by src/app/api/v1/[...path]/route.ts rather than by
  // `rewrites()`: rewrites are frozen at build time, so one image could not be
  // pointed at a different MW_API_URL.
};
export default config;
