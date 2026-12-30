/** Minimal Notion REST client for marketing bridge (no SDK). */

const NOTION_VERSION = "2022-06-28";
// NOTION_API_BASE_URL points the client at a stand-in Notion server for a test on a
// local stack (the upgrade test runs one meeting sync against a fixture). Unset in
// every deployed project, so the default is the real API.
const NOTION_API = ((typeof Deno !== "undefined" ? Deno.env.get("NOTION_API_BASE_URL") : "") ?? "")
  .trim().replace(/\/+$/, "") || "https://api.notion.com/v1";
const REQUEST_TIMEOUT_MS = 45_000;

export type NotionProp = Record<string, unknown>;

export type NotionPage = {
  id: string;
  properties: Record<string, NotionProp>;
  // top-level page timestamps (present on every REST query/retrieve result).
  // Used by the readiness-gated meeting poll's settle guard (design §1).
  last_edited_time?: string;
  created_time?: string;
};

export function normalizeNotionId(id: string): string {
  const hex = id.replace(/-/g, "").toLowerCase();
  if (hex.length !== 32) return id;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function notionHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    "Notion-Version": NOTION_VERSION,
    "Content-Type": "application/json",
  };
}

async function notionFetch(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${NOTION_API}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { ...notionHeaders(token), ...(init.headers as Record<string, string> ?? {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function queryDatabase(
  token: string,
  databaseId: string,
  body: Record<string, unknown>,
  maxPages = 500,
): Promise<{ pages: NotionPage[]; hasMore: boolean }> {
  const pages: NotionPage[] = [];
  let cursor: string | undefined;
  let hasMore = true;

  while (hasMore) {
    const payload = cursor ? { ...body, start_cursor: cursor } : body;
    const res = await notionFetch(token, `/databases/${databaseId}/query`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`notion_query_failed ${res.status}: ${text.slice(0, 400)}`);
    }
    const json = JSON.parse(text) as {
      results?: NotionPage[];
      has_more?: boolean;
      next_cursor?: string | null;
    };
    pages.push(...(json.results ?? []));
    hasMore = Boolean(json.has_more);
    cursor = json.next_cursor ?? undefined;
    if (pages.length > maxPages) break;
  }

  return { pages, hasMore };
}

/** One database's columns. Returns the status instead of throwing so the caller can say what to fix. */
export async function retrieveDatabase(
  token: string,
  databaseId: string,
): Promise<{ ok: true; properties: Record<string, { type?: string }> } | { ok: false; status: number; message: string }> {
  const res = await notionFetch(token, `/databases/${databaseId}`);
  const text = await res.text();
  let json: { properties?: Record<string, { type?: string }>; message?: string } = {};
  try {
    json = JSON.parse(text);
  } catch { /* a proxy error page; the status is enough */ }
  if (!res.ok) return { ok: false, status: res.status, message: json.message ?? text.slice(0, 300) };
  return { ok: true, properties: json.properties ?? {} };
}

export async function updatePageProperties(
  token: string,
  pageId: string,
  properties: Record<string, unknown>,
): Promise<void> {
  const res = await notionFetch(token, `/pages/${normalizeNotionId(pageId)}`, {
    method: "PATCH",
    body: JSON.stringify({ properties }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`notion_update_failed ${res.status}: ${text.slice(0, 400)}`);
  }
}

/**
 * T#######: read a block's children (one level), up to `maxPages` pages of 100.
 * `notionVersion` overrides the pinned 2022-06-28 header for this call only —
 * the AI Notetaker's meeting-notes block is not part of that version's block
 * types. Read-only; never writes to Notion.
 */
export async function fetchBlockChildren(
  token: string,
  blockId: string,
  opts: { notionVersion?: string; maxPages?: number } = {},
): Promise<{ results: Record<string, unknown>[]; hasMore: boolean }> {
  const results: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  let hasMore = true;
  let pages = 0;
  const maxPages = opts.maxPages ?? 5;
  while (hasMore && pages < maxPages) {
    const qs = new URLSearchParams({ page_size: "100" });
    if (cursor) qs.set("start_cursor", cursor);
    const res = await notionFetch(token, `/blocks/${normalizeNotionId(blockId)}/children?${qs}`, {
      method: "GET",
      headers: opts.notionVersion ? { "Notion-Version": opts.notionVersion } : {},
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`notion_blocks_failed ${res.status}: ${text.slice(0, 300)}`);
    const json = JSON.parse(text) as { results?: Record<string, unknown>[]; has_more?: boolean; next_cursor?: string | null };
    results.push(...(json.results ?? []));
    hasMore = Boolean(json.has_more);
    cursor = json.next_cursor ?? undefined;
    pages += 1;
  }
  return { results, hasMore };
}

export function plainText(prop: NotionProp | undefined): string {
  if (!prop) return "";
  const t = prop.type as string;
  if (t === "title") {
    return ((prop.title as { plain_text?: string }[]) ?? []).map((x) => x.plain_text ?? "").join("");
  }
  if (t === "rich_text") {
    return ((prop.rich_text as { plain_text?: string }[]) ?? []).map((x) => x.plain_text ?? "").join("");
  }
  return "";
}

export function selectName(prop: NotionProp | undefined): string | null {
  if (!prop || prop.type !== "select") return null;
  const sel = prop.select as { name?: string } | null;
  return sel?.name ?? null;
}

export function dateStart(prop: NotionProp | undefined): string | null {
  if (!prop || prop.type !== "date") return null;
  const d = prop.date as { start?: string } | null;
  return d?.start ?? null;
}

export function urlValue(prop: NotionProp | undefined): string | null {
  if (!prop || prop.type !== "url") return null;
  const u = prop.url as string | null;
  return u && u.startsWith("http") ? u : null;
}

export function relationIds(prop: NotionProp | undefined): string[] {
  if (!prop || prop.type !== "relation") return [];
  return ((prop.relation as { id?: string }[]) ?? [])
    .map((r) => (r.id ? normalizeNotionId(r.id) : ""))
    .filter(Boolean);
}

export type NotionFileEntry = {
  name: string;
  url: string;
};

export function fileEntries(prop: NotionProp | undefined): NotionFileEntry[] {
  if (!prop || prop.type !== "files") return [];
  const out: NotionFileEntry[] = [];
  for (const raw of (prop.files as Record<string, unknown>[]) ?? []) {
    const type = raw.type as string;
    const name = String(raw.name ?? "file").trim() || "file";
    let url: string | null = null;
    if (type === "external") {
      url = (raw.external as { url?: string } | undefined)?.url ?? null;
    } else if (type === "file") {
      url = (raw.file as { url?: string } | undefined)?.url ?? null;
    }
    if (url && url.startsWith("http")) out.push({ name, url });
  }
  return out;
}
