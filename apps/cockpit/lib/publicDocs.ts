import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SLUG = /^[a-z0-9-]+$/;

export type DocNavEntry = {
  section: string;
  slug: string;
  title: string;
  status: string;
  unlisted: boolean;
  order: number;
  sectionTitle: string;
  sectionOrder: number;
};

export type LoadedDoc = {
  section: string;
  slug: string;
  title: string;
  description: string;
  html: string;
};

type NavFile = {
  sections?: Array<{
    id?: string;
    title?: string;
    order?: number;
    pages?: Array<{
      slug?: string;
      title?: string;
      order?: number;
      status?: string;
      unlisted?: boolean;
    }>;
  }>;
};

export function resolveDocsRoot(start = process.cwd()): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(start, "content", "cockpit-docs"),
    path.join(here, "../content/cockpit-docs"),
    path.join(start, "docs", "public", "cockpit"),
    path.resolve(start, "../../docs/public/cockpit"),
    path.resolve(here, "../../../docs/public/cockpit"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "_nav.json"))) return candidate;
  }
  throw new Error("Cockpit public docs root not found");
}

export function loadNav(root: string): DocNavEntry[] {
  const nav = JSON.parse(fs.readFileSync(path.join(root, "_nav.json"), "utf8")) as NavFile;
  const out: DocNavEntry[] = [];
  for (const section of nav.sections ?? []) {
    const sectionId = String(section.id ?? "");
    if (!SLUG.test(sectionId)) continue;
    for (const page of section.pages ?? []) {
      const slug = String(page.slug ?? "");
      if (!SLUG.test(slug)) continue;
      out.push({
        section: sectionId,
        slug,
        title: String(page.title ?? slug),
        status: String(page.status ?? ""),
        unlisted: page.unlisted === true,
        order: typeof page.order === "number" ? page.order : 0,
        sectionTitle: String(section.title ?? sectionId),
        sectionOrder: typeof section.order === "number" ? section.order : 0,
      });
    }
  }
  return out;
}

export function docStaticParams(root: string): { section: string; slug: string }[] {
  return loadNav(root)
    .filter((page) => page.status === "published")
    .map((page) => ({ section: page.section, slug: page.slug }));
}

/** Published nav row only. A file on disk or a draft entry does not qualify. */
export function publishedNavEntry(
  root: string,
  section: string,
  slug: string,
): DocNavEntry | null {
  if (!SLUG.test(section) || !SLUG.test(slug)) return null;
  const hit = loadNav(root).find((page) => page.section === section && page.slug === slug);
  if (!hit || hit.status !== "published") return null;
  return hit;
}

export function resolveDocFile(root: string, section: string, slug: string): string | null {
  if (!SLUG.test(section) || !SLUG.test(slug)) return null;
  const rootResolved = path.resolve(root);
  const fileResolved = path.resolve(rootResolved, section, `${slug}.md`);
  if (!fileResolved.startsWith(rootResolved + path.sep)) return null;
  if (!fs.existsSync(fileResolved)) return null;
  return fileResolved;
}

function frontmatter(text: string): { data: Record<string, string>; body: string } {
  if (!text.startsWith("---\n")) return { data: {}, body: text };
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) return { data: {}, body: text };
  const data: Record<string, string> = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    data[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return { data, body: text.slice(end + 5) };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  if (/^https?:\/\//i.test(href)) return href;
  return null;
}

function inline(value: string): string {
  let out = escapeHtml(value);
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => `<code>${code}</code>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, text: string, href: string) => {
    const safe = safeHref(href);
    if (!safe) return text;
    return `<a href="${escapeHtml(safe)}">${text}</a>`;
  });
  return out;
}

function isTableSep(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

/** The id GitHub gives the same heading, so `page#section` links work in both places. */
function headingId(text: string, seen: Map<string, number>): string {
  const base = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

/** GitHub-flavored subset used by the public docs. HTML in the source is escaped. */
export function renderDocMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  const seen = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    if (line.startsWith("```")) {
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        buf.push(lines[i]);
        i += 1;
      }
      i += 1;
      html.push(`<pre><code>${escapeHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level} id="${headingId(heading[2], seen)}">${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      const head = header.map((cell) => `<th>${inline(cell)}</th>`).join("");
      const body = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`)
        .join("");
      html.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
        i += 1;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    html.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return html.join("\n");
}

export function loadPublishedDoc(root: string, section: string, slug: string): LoadedDoc | null {
  if (!publishedNavEntry(root, section, slug)) return null;
  return loadDoc(root, section, slug);
}

export function loadDoc(root: string, section: string, slug: string): LoadedDoc | null {
  const file = resolveDocFile(root, section, slug);
  if (!file) return null;
  const text = fs.readFileSync(file, "utf8");
  const parsed = frontmatter(text);
  const title = parsed.data.title || slug;
  return {
    section,
    slug,
    title,
    description: parsed.data.description || "",
    html: renderDocMarkdown(parsed.body),
  };
}
