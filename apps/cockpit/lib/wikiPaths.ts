/**
 * Normalize wiki markdown / relative source links to repo-relative paths.
 * Rec log uses `[brief](../briefs/foo.md)` — DB activities store
 * `(internal design doc)`.
 */

/** Markdown links: [label](../briefs/slug.md) or [label]((internal design doc)) */
const MD_LINK_RE = /\[([^\]]*)\]\(([^)]+)\)/g;

export function normalizeWikiSourcePath(
  raw: string | null | undefined,
): string | null {
  if (!raw || typeof raw !== "string") return null;
  let p = raw.trim().replace(/\\/g, "/");
  // Strip surrounding markdown link if whole string is one link.
  const only = p.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
  if (only) p = only[2].trim();
  p = p.replace(/^\.\//, "");
  while (p.startsWith("../")) p = p.slice(3);
  p = p.replace(/^\/+/, "");
  p = p.split("#")[0] || p;
  if (!p) return null;

  // Shorthand folders used in rec/commitment Source columns.
  if (p.startsWith("briefs/")) p = `(internal design doc)${p}`;
  else if (p.startsWith("architecture/")) p = `(internal design doc)${p}`;
  else if (p.startsWith("recommendations/")) p = `(internal design doc)${p}`;
  else if (p.startsWith("sdr/")) p = `(internal design doc)${p}`;
  else if (p.startsWith("marketing/")) p = `(internal design doc)${p}`;

  if (!/\.md$/i.test(p)) return null;
  return p;
}

export type WikiSourceLink = {
  label: string;
  path: string;
  kind: "brief" | "meeting" | "source";
};

/**
 * Pull normalized source-doc links from free text / markdown cells.
 */
export function extractWikiSourceLinks(
  text: string | null | undefined,
): WikiSourceLink[] {
  if (!text) return [];
  const out: WikiSourceLink[] = [];
  const seen = new Set<string>();

  for (const m of text.matchAll(MD_LINK_RE)) {
    const label = (m[1] || "").trim();
    const path = normalizeWikiSourcePath(m[2]);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({
      label: label || path.split("/").pop()?.replace(/\.md$/i, "") || path,
      path,
      kind: path.startsWith("(internal design doc)")
        ? "brief"
        : path.startsWith("meeting-minutes/")
          ? "meeting"
          : "source",
    });
  }

  // Bare path fallback (no markdown).
  if (!out.length) {
    const path = normalizeWikiSourcePath(text);
    if (path && !seen.has(path)) {
      out.push({
        label: path.split("/").pop()?.replace(/\.md$/i, "") || path,
        path,
        kind: path.startsWith("(internal design doc)")
          ? "brief"
          : path.startsWith("meeting-minutes/")
            ? "meeting"
            : "source",
      });
    }
  }

  return out;
}
