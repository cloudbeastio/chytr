import fs from "node:fs";
import path from "node:path";

/**
 * Copies repo docs into the app so a Vercel root of apps/cockpit still has them.
 * Source repo layout: docs/public/cockpit. Published OSS layout: docs/cockpit (the
 * exporter maps one to the other), so both are tried, first match wins.
 */
export const COCKPIT_DOCS_SOURCES = ["../../docs/public/cockpit", "../../docs/cockpit"];

export function copyCockpitDocs(appDir: string): { copied: boolean; dest: string } {
  const dest = path.join(appDir, "content/cockpit-docs");
  const src = COCKPIT_DOCS_SOURCES.map((rel) => path.resolve(appDir, rel)).find((dir) =>
    fs.existsSync(path.join(dir, "_nav.json")),
  );
  if (!src) return { copied: false, dest };
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
  return { copied: true, dest };
}
