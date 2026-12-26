import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  getTikTokAccessToken,
  loadTikTokAppCreds,
  type TikTokAccess,
} from "./tiktokClient.ts";

const TIKTOK_API = "https://open.tiktokapis.com";
const GET_TIMEOUT_MS = 25_000;
const POST_TIMEOUT_MS = 25_000;

const VIDEO_LIST_FIELDS = [
  "id", "title", "video_description", "create_time", "cover_image_url", "share_url",
  "duration", "height", "width", "like_count", "comment_count", "share_count", "view_count",
].join(",");

export type TikTokConnectionRow = {
  id: string;
  user_id: string;
  provider: string;
  account_email: string | null;
  label: string | null;
  metadata: Record<string, unknown>;
  scopes: string[];
  created_at?: string;
};

export class TikTokReadError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

function clampMaxCount(n: unknown, min = 1, max = 20): number {
  const v = Number(n ?? min);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

async function tikTokPostJson(
  access: string,
  path: string,
  body: unknown,
  query?: Record<string, string>,
): Promise<unknown> {
  const url = new URL(`${TIKTOK_API}${path.startsWith("/") ? "" : "/"}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v) url.searchParams.set(k, v);
    }
  }
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), POST_TIMEOUT_MS);
  try {
    const r = await fetch(url.toString(), {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: aborter.signal,
    });
    const txt = await r.text();
    if (!r.ok) throw new TikTokReadError(r.status, txt.slice(0, 800), `tiktok_post_${r.status}`);
    const j = JSON.parse(txt) as { data?: unknown; error?: { code?: string } };
    if (j.error?.code && j.error.code !== "ok") {
      throw new TikTokReadError(400, txt.slice(0, 800), `tiktok_api_${j.error.code}`);
    }
    return j.data ?? j;
  } finally {
    clearTimeout(to);
  }
}

export async function listConnections(sb: SupabaseClient, userId: string): Promise<TikTokConnectionRow[]> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "tiktok")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as TikTokConnectionRow[];
}

export async function resolveTikTokConnection(
  sb: SupabaseClient,
  opts: { connection_id?: string; label?: string; userId: string },
): Promise<TikTokConnectionRow> {
  let q = sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "tiktok")
    .eq("user_id", opts.userId)
    .is("revoked_at", null);
  if (opts.connection_id) q = q.eq("id", opts.connection_id);
  else if (opts.label) q = q.ilike("label", opts.label.trim());
  else throw new Error("connection_id_or_label_required");
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("tiktok_connection_not_found");
  return data as TikTokConnectionRow;
}

export async function tiktokAccessForConnection(
  serviceSb: SupabaseClient,
  connectionId: string,
): Promise<{ access: string; tiktokAccess: TikTokAccess }> {
  const app = await loadTikTokAppCreds(serviceSb);
  const tiktokAccess = await getTikTokAccessToken(serviceSb, connectionId, app);
  return { access: tiktokAccess.access_token, tiktokAccess };
}

export async function videoList(
  access: string,
  opts: { max_count?: number; cursor?: number },
): Promise<unknown> {
  return await tikTokPostJson(
    access,
    "/v2/video/list/",
    {
      max_count: clampMaxCount(opts.max_count),
      ...(opts.cursor != null ? { cursor: opts.cursor } : {}),
    },
    { fields: VIDEO_LIST_FIELDS },
  );
}

export async function videoInsights(access: string, videoIds: string[]): Promise<unknown> {
  const ids = videoIds.map((id) => id.trim()).filter(Boolean).slice(0, 20);
  if (ids.length === 0) throw new Error("video_ids_required");
  return await tikTokPostJson(
    access,
    "/v2/video/query/",
    { filters: { video_ids: ids } },
    { fields: VIDEO_LIST_FIELDS },
  );
}
