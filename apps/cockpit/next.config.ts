import type { NextConfig } from "next";
import path from "node:path";
import { copyCockpitDocs } from "./lib/copyCockpitDocs";

const docs = copyCockpitDocs(__dirname);
if (!docs.copied) {
  throw new Error(`Cockpit docs were not copied into ${docs.dest}`);
}

// Security headers for every route (M1). Cockpit is never embedded in a frame,
// so framing is denied outright. CSP carries ONLY frame-ancestors on purpose —
// script/style directives would need a nonce pass over the whole app first.
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Standalone app under monorepo — don't inherit repo-root lockfile as turbopack root
  turbopack: {
    root: path.join(__dirname),
  },
  // Layout reads cookies, so the docs page is rendered on request. Trace the
  // copied markdown or /docs/cockpit/* 404s inside the serverless bundle.
  outputFileTracingIncludes: {
    "/docs/cockpit/[section]/[slug]": ["./content/cockpit-docs/**/*"],
  },
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  async redirects() {
    return [
      {
        // /marketing was renamed to /campaigns (2026-09-24) — keep old
        // bookmarks/links working.
        source: "/marketing",
        destination: "/campaigns",
        permanent: true,
      },
      {
        // /csuite retired (T#######, the operator 2026-10-02) — /goals is the sole
        // accountability home.
        source: "/csuite",
        destination: "/goals",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
