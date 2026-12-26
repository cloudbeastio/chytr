import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import type { MediaRef } from "./xMedia.ts";
import {
  dateStart,
  fileEntries,
  normalizeNotionId,
  plainText,
  queryDatabase,
  relationIds,
  selectName,
  updatePageProperties,
  type NotionFileEntry,
  type NotionPage,
} from "./notionApi.ts";
import { getIntegrationSecretSvc } from "./integrationSecret.ts";

const DEFAULT_DB_ID = "00000000000000000000000000000000";
const VALID_CONTENT_TYPES = new Set(["x_post", "instagram", "tiktok"]);
const DEFAULT_CONTENT_TYPES = ["x_post", "instagram", "tiktok"];
const PULL_STATUSES = ["scheduled", "cancelled"];
const WRITEBACK_STATUSES = ["published", "failed", "publishing", "draft_ready"];
const STORAGE_BUCKET = "marketing-media";
const MEDIA_DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_MEDIA_PER_ROW = 4;

const PROVIDER_BY_CONTENT_TYPE: Record<string, string> = {
  x_post: "x",
  instagram: "instagram",
  tiktok: "tiktok",
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

export type BridgeOptions = {
  writeBack?: boolean;
  contentTypes?: string[];
};

export type BridgeResult = {
  pulled: number;
  upserted: number;
  skipped: number;
  parents_linked: number;
  writeback: number;
  writeback_errors: number;
  errors: string[];
};

type ParsedNotionRow = {
  notionPageId: string;
  legacyPgId: string | null;
  title: string;
  contentType: string;
  status: string;
  postKind: string | null;
  body: string | null;
  scheduledFor: string | null;
  xHandle: string | null;
  platformHandle: string | null;
  postFormat: string | null;
  mediaFiles: NotionFileEntry[];
  parentNotionPageIds: string[];
};

type PgRow = {
  id: string;
  notion_page_id: string | null;
  status: string;
  external_post_id: string | null;
  external_post_url: string | null;
  publish_error: string | null;
};

function dbId(): string {
  const raw = Deno.env.get("NOTION_CONTENT_CALENDAR_DB_ID") ?? DEFAULT_DB_ID;
  return normalizeNotionId(raw);
}

async function token(): Promise<string> {
  const t = await getIntegrationSecretSvc("notion", "token");
  if (!t) throw new Error("NOTION_INTEGRATION_TOKEN not set");
  return t;
}

function parsePage(page: NotionPage): ParsedNotionRow | null {
  const p = page.properties;
  const contentType = selectName(p["Content Type"]);
  const status = selectName(p["Status"]);
  if (!contentType || !status) return null;

  const legacyRaw = plainText(p["Postgres ID"]).trim();
  const legacyPgId = /^[0-9a-f-]{36}$/i.test(legacyRaw) ? legacyRaw : null;

  return {
    notionPageId: normalizeNotionId(page.id),
    legacyPgId,
    title: plainText(p["Title"]).trim() || "Untitled",
    contentType,
    status,
    postKind: selectName(p["Post Kind"]),
    body: plainText(p["Body"]).trim() || null,
    scheduledFor: dateStart(p["Scheduled For"]),
    xHandle: selectName(p["X Handle"]),
    platformHandle: selectName(p["Platform Handle"]),
    postFormat: selectName(p["Post Format"]),
    mediaFiles: fileEntries(p["Media"]),
    parentNotionPageIds: relationIds(p["Parent Post"]),
  };
}

async function loadHandleMaps(sb: SupabaseClient): Promise<Map<string, Map<string, string>>> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, label, provider")
    .in("provider", ["x", "instagram", "tiktok"])
    .is("revoked_at", null);
  if (error) throw new Error(`provider_handles: ${error.message}`);

  const maps = new Map<string, Map<string, string>>();
  for (const provider of ["x", "instagram", "tiktok"]) {
    maps.set(provider, new Map());
  }
  for (const row of data ?? []) {
    const provider = String((row as { provider?: string }).provider ?? "");
    const label = String((row as { label?: string }).label ?? "").toLowerCase();
    const map = maps.get(provider);
    if (map && label) map.set(label, String((row as { id: string }).id));
  }
  return maps;
}

function resolveConnectionId(
  row: ParsedNotionRow,
  handleMaps: Map<string, Map<string, string>>,
): string | null {
  const provider = PROVIDER_BY_CONTENT_TYPE[row.contentType];
  if (!provider) return null;
  const map = handleMaps.get(provider);
  if (!map) return null;

  const label = (
    row.contentType === "x_post"
      ? row.xHandle ?? row.platformHandle ?? "chytr"
      : row.platformHandle ?? "chytr"
  ).toLowerCase();

  return map.get(label) ?? null;
}

function buildMetadata(row: ParsedNotionRow): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  if (row.postFormat) meta.post_format = row.postFormat;
  if (row.contentType === "tiktok") {
    meta.video_required = row.mediaFiles.length === 0;
  }
  return meta;
}

function contentBodyForRow(row: ParsedNotionRow): string | null {
  // instagram caption and tiktok script both map from Notion Body.
  return row.body;
}

async function findExisting(
  sb: SupabaseClient,
  notionPageId: string,
  legacyPgId: string | null,
): Promise<{ id: string; status: string } | null> {
  const { data: byNotion, error: e1 } = await sb
    .from("marketing_content_items")
    .select("id, status")
    .eq("notion_page_id", notionPageId)
    .limit(1)
    .maybeSingle();
  if (e1) throw new Error(`lookup_notion: ${e1.message}`);
  if (byNotion) return byNotion as { id: string; status: string };

  if (legacyPgId) {
    const { data: byLegacy, error: e2 } = await sb
      .from("marketing_content_items")
      .select("id, status")
      .eq("id", legacyPgId)
      .limit(1)
      .maybeSingle();
    if (e2) throw new Error(`lookup_legacy: ${e2.message}`);
    if (byLegacy) return byLegacy as { id: string; status: string };
  }
  return null;
}

function toTimestamptz(iso: string | null): string | null {
  if (!iso) return null;
  if (iso.includes("T")) {
    return iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`;
  }
  return `${iso}T00:00:00Z`;
}

function sanitizeFilename(name: string): string {
  const base = name.replace(/[^\w.\-]+/g, "_").slice(0, 200);
  return base || "file";
}

function guessMime(name: string, contentType: string | null): string {
  if (contentType && contentType !== "application/octet-stream") {
    return contentType.split(";")[0]!.trim().toLowerCase();
  }
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

async function downloadFile(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MEDIA_DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`media_download_failed ${res.status}`);
    }
    const mime = guessMime(url, res.headers.get("content-type"));
    const buf = await res.arrayBuffer();
    return { bytes: new Uint8Array(buf), mime };
  } finally {
    clearTimeout(timer);
  }
}

async function syncMediaToStorage(
  sb: SupabaseClient,
  notionPageId: string,
  files: NotionFileEntry[],
): Promise<MediaRef[]> {
  const refs: MediaRef[] = [];
  const usedNames = new Set<string>();

  for (const file of files.slice(0, MAX_MEDIA_PER_ROW)) {
    let filename = sanitizeFilename(file.name);
    if (usedNames.has(filename)) {
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : "";
      let i = 2;
      while (usedNames.has(`${stem}-${i}${ext}`)) i++;
      filename = `${stem}-${i}${ext}`;
    }
    usedNames.add(filename);

    const storagePath = `notion/${notionPageId}/${filename}`;
    const { bytes, mime } = await downloadFile(file.url);
    const resolvedMime = guessMime(file.name, mime);

    const { error } = await sb.storage.from(STORAGE_BUCKET).upload(storagePath, bytes, {
      contentType: resolvedMime,
      upsert: true,
    });
    if (error) throw new Error(`media_upload ${storagePath}: ${error.message}`);

    refs.push({
      storage_path: storagePath,
      mime: resolvedMime,
      alt_text: file.name,
    });
  }
  return refs;
}

async function upsertRow(
  sb: SupabaseClient,
  row: ParsedNotionRow,
  handleMaps: Map<string, Map<string, string>>,
): Promise<"upserted" | "skipped"> {
  if (!VALID_CONTENT_TYPES.has(row.contentType)) return "skipped";
  if (!PULL_STATUSES.includes(row.status)) return "skipped";

  const existing = await findExisting(sb, row.notionPageId, row.legacyPgId);
  if (existing?.status === "published" && row.status === "scheduled") {
    return "skipped";
  }
  if (existing?.status === "published" && row.status === "cancelled") {
    return "skipped";
  }

  const connectionId = resolveConnectionId(row, handleMaps);
  const metadata = buildMetadata(row);

  const payload: Record<string, unknown> = {
    notion_page_id: row.notionPageId,
    title: row.title.slice(0, 500),
    content_type: row.contentType,
    status: row.status,
    content_body: contentBodyForRow(row),
    scheduled_for: toTimestamptz(row.scheduledFor),
    connection_id: connectionId,
    metadata,
    notion_synced_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (row.contentType === "x_post") {
    payload.post_kind = row.postKind;
  }

  if (row.mediaFiles.length > 0) {
    payload.media_refs = await syncMediaToStorage(sb, row.notionPageId, row.mediaFiles);
  } else if (!existing) {
    payload.media_refs = [];
  }

  if (existing) {
    const { error } = await sb.from("marketing_content_items").update(payload).eq("id", existing.id);
    if (error) throw new Error(`update ${existing.id}: ${error.message}`);
  } else {
    const insert = row.legacyPgId ? { ...payload, id: row.legacyPgId } : payload;
    const { error } = await sb.from("marketing_content_items").insert(insert);
    if (error) throw new Error(`insert ${row.notionPageId}: ${error.message}`);
  }
  return "upserted";
}

async function linkParents(
  sb: SupabaseClient,
  rows: ParsedNotionRow[],
): Promise<number> {
  const { data, error } = await sb
    .from("marketing_content_items")
    .select("id, notion_page_id")
    .not("notion_page_id", "is", null);
  if (error) throw new Error(`parent_map: ${error.message}`);

  const idByNotion = new Map<string, string>();
  for (const r of data ?? []) {
    const nid = (r as { notion_page_id: string }).notion_page_id;
    if (nid) idByNotion.set(normalizeNotionId(nid), (r as { id: string }).id);
  }

  let linked = 0;
  for (const row of rows) {
    if (row.parentNotionPageIds.length === 0) continue;
    const parentPgId = idByNotion.get(row.parentNotionPageIds[0]!);
    if (!parentPgId) continue;
    const childId = idByNotion.get(row.notionPageId);
    if (!childId) continue;
    const { error: ue } = await sb
      .from("marketing_content_items")
      .update({ parent_item_id: parentPgId, updated_at: new Date().toISOString() })
      .eq("id", childId);
    if (!ue) linked++;
  }
  return linked;
}

function notionStatusForPg(status: string): string {
  if (status === "publishing") return "publishing";
  if (status === "published") return "published";
  if (status === "failed") return "failed";
  // TikTok draft upload: creator finishes in app; keep Notion in review-adjacent state.
  if (status === "draft_ready") return "review";
  return status;
}

function buildWritebackProps(row: PgRow): Record<string, unknown> {
  const props: Record<string, unknown> = {
    Status: { select: { name: notionStatusForPg(row.status) } },
  };
  if (row.external_post_id) {
    props["External Post ID"] = {
      rich_text: [{ type: "text", text: { content: row.external_post_id.slice(0, 2000) } }],
    };
  }
  if (row.external_post_url) {
    props["userDefined:Published URL"] = { url: row.external_post_url };
  }
  if (row.status === "draft_ready") {
    props["Publish Error"] = {
      rich_text: [{
        type: "text",
        text: { content: "Draft ready in TikTok inbox — finish publish in TikTok app." },
      }],
    };
  } else if (row.publish_error) {
    props["Publish Error"] = {
      rich_text: [{ type: "text", text: { content: row.publish_error.slice(0, 2000) } }],
    };
  } else if (row.status === "published") {
    props["Publish Error"] = { rich_text: [] };
  }
  return props;
}

export async function runMarketingNotionWriteBack(
  sb: SupabaseClient,
): Promise<{ ok: number; err: number }> {
  return await writeBackRows(sb, await token());
}

async function writeBackRows(sb: SupabaseClient, tok: string): Promise<{ ok: number; err: number }> {
  const { data, error } = await sb
    .from("marketing_content_items")
    .select("id, notion_page_id, status, external_post_id, external_post_url, publish_error")
    .not("notion_page_id", "is", null)
    .in("status", [...WRITEBACK_STATUSES]);
  if (error) throw new Error(`writeback_select: ${error.message}`);

  let ok = 0;
  let err = 0;
  for (const raw of data ?? []) {
    const row = raw as PgRow;
    if (!row.notion_page_id) continue;
    try {
      await updatePageProperties(tok, row.notion_page_id, buildWritebackProps(row));
      await sb
        .from("marketing_content_items")
        .update({ notion_synced_at: new Date().toISOString() })
        .eq("id", row.id);
      ok++;
    } catch (e) {
      console.error("[notion-marketing-bridge] writeback", row.id, e);
      err++;
    }
  }
  return { ok, err };
}

function contentTypeFilter(contentTypes: string[]): Record<string, unknown> {
  const allowed = contentTypes.filter((t) => VALID_CONTENT_TYPES.has(t));
  if (allowed.length === 0) {
    return { property: "Content Type", select: { equals: "x_post" } };
  }
  if (allowed.length === 1) {
    return { property: "Content Type", select: { equals: allowed[0] } };
  }
  return {
    or: allowed.map((ct) => ({
      property: "Content Type",
      select: { equals: ct },
    })),
  };
}

export async function runNotionMarketingBridge(
  sb: SupabaseClient,
  opts: BridgeOptions = {},
): Promise<BridgeResult> {
  const tok = await token();
  const db = dbId();
  const contentTypes = opts.contentTypes ?? DEFAULT_CONTENT_TYPES;
  const result: BridgeResult = {
    pulled: 0,
    upserted: 0,
    skipped: 0,
    parents_linked: 0,
    writeback: 0,
    writeback_errors: 0,
    errors: [],
  };

  const handleMaps = await loadHandleMaps(sb);
  const parsedRows: ParsedNotionRow[] = [];

  for (const status of PULL_STATUSES) {
    try {
      const { pages } = await queryDatabase(tok, db, {
        filter: {
          and: [
            { property: "Status", select: { equals: status } },
            contentTypeFilter(contentTypes),
          ],
        },
        page_size: 100,
      });
      for (const page of pages) {
        const row = parsePage(page);
        if (!row || !contentTypes.includes(row.contentType)) continue;
        parsedRows.push(row);
        result.pulled++;
        try {
          const out = await upsertRow(sb, row, handleMaps);
          if (out === "upserted") result.upserted++;
          else result.skipped++;
        } catch (e) {
          result.errors.push(`${row.notionPageId}: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      result.errors.push(`query_${status}: ${(e as Error).message}`);
    }
  }

  try {
    result.parents_linked = await linkParents(sb, parsedRows);
  } catch (e) {
    result.errors.push(`parents: ${(e as Error).message}`);
  }

  if (opts.writeBack !== false) {
    try {
      const wb = await writeBackRows(sb, tok);
      result.writeback = wb.ok;
      result.writeback_errors = wb.err;
    } catch (e) {
      result.errors.push(`writeback: ${(e as Error).message}`);
    }
  }

  return result;
}
