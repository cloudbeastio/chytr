// TikTok API helpers — Login Kit token refresh + Content Posting (draft upload).

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { loadAppCredsResolverFirst } from "./integrationSecret.ts";

export const TIKTOK_TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
export const TIKTOK_INBOX_INIT = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";
export const TIKTOK_DIRECT_INIT = "https://open.tiktokapis.com/v2/post/publish/video/init/";
export const TIKTOK_PUBLISH_STATUS = "https://open.tiktokapis.com/v2/post/publish/status/fetch/";

const TOKEN_TIMEOUT_MS = 15_000;
const POST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export type TikTokAccess = {
  access_token: string;
  open_id: string;
  scope: string;
  expires_in: number;
};

export type TikTokAppCreds = {
  client_key: string;
  client_secret: string;
};

export class TikTokAuthError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

export class TikTokApiError extends Error {
  status: number;
  body: string;
  retryAfterSec?: number;
  constructor(status: number, body: string, msg: string, retryAfterSec?: number) {
    super(msg);
    this.status = status;
    this.body = body;
    this.retryAfterSec = retryAfterSec;
  }
}

export type InitUploadResult = {
  publish_id: string;
  upload_url: string;
};

export type PublishStatusResult = {
  status: string;
  fail_reason?: string;
  publicly_available_post_ids?: string[];
};

function tikTokErrorCode(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { code?: string } };
    return j.error?.code ?? "";
  } catch {
    return "";
  }
}

export async function loadTikTokAppCreds(sb: SupabaseClient): Promise<TikTokAppCreds> {
  const c = await loadAppCredsResolverFirst(sb, "tiktok", "tiktok");
  if (!c) throw new Error("tiktok_app_creds_missing");
  return { client_key: c.client_id, client_secret: c.client_secret };
}

async function exchangeToken(
  app: TikTokAppCreds,
  form: URLSearchParams,
): Promise<{
  access_token: string;
  refresh_token?: string;
  open_id?: string;
  scope?: string;
  expires_in?: number;
}> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), TOKEN_TIMEOUT_MS);
  let r: Response;
  try {
    form.set("client_key", app.client_key);
    form.set("client_secret", app.client_secret);
    r = await fetch(TIKTOK_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: aborter.signal,
    });
  } finally {
    clearTimeout(to);
  }
  const txt = await r.text();
  if (!r.ok) throw new TikTokAuthError(r.status, txt, `tiktok_token_${r.status}`);
  return JSON.parse(txt) as {
    access_token: string;
    refresh_token?: string;
    open_id?: string;
    scope?: string;
    expires_in?: number;
  };
}

export async function getTikTokAccessToken(
  sb: SupabaseClient,
  connectionId: string,
  app: TikTokAppCreds,
): Promise<TikTokAccess> {
  const { data: refresh, error: re } = await sb.rpc("integration_get_tiktok_token", {
    p_connection_id: connectionId,
  });
  if (re) throw new Error(`tiktok_refresh_rpc_failed: ${re.message}`);
  const refreshTok = typeof refresh === "string" ? refresh.trim() : "";
  if (!refreshTok) throw new TikTokAuthError(401, "", "no_refresh_token");

  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshTok });
  const j = await exchangeToken(app, form);
  if (!j.access_token) throw new TikTokAuthError(500, "", "tiktok_no_access_token");

  if (j.refresh_token && j.refresh_token !== refreshTok) {
    const { error: ue } = await sb.rpc("integration_update_tiktok_refresh", {
      p_connection_id: connectionId,
      p_new_refresh: j.refresh_token,
    });
    if (ue) throw new Error(`tiktok_refresh_persist_failed: ${ue.message}`);
  }

  const metaPatch: Record<string, unknown> = {};
  if (j.open_id) metaPatch.tiktok_open_id = j.open_id;
  if (j.expires_in) {
    metaPatch.access_token_expires_at = new Date(Date.now() + j.expires_in * 1000).toISOString();
  }
  if (Object.keys(metaPatch).length > 0) {
    const { data: conn } = await sb
      .from("user_provider_connections")
      .select("metadata")
      .eq("id", connectionId)
      .limit(1)
      .maybeSingle();
    const prev = (conn as { metadata?: Record<string, unknown> } | null)?.metadata ?? {};
    await sb
      .from("user_provider_connections")
      .update({ metadata: { ...prev, ...metaPatch }, updated_at: new Date().toISOString() })
      .eq("id", connectionId);
  }

  return {
    access_token: j.access_token,
    open_id: j.open_id ?? "",
    scope: j.scope ?? "",
    expires_in: j.expires_in ?? 86400,
  };
}

export async function initDraftUpload(access: string, videoSize: number): Promise<InitUploadResult> {
  const chunkSize = Math.min(videoSize, 10 * 1024 * 1024);
  const out = await tikTokPost(access, TIKTOK_INBOX_INIT, {
    source_info: {
      source: "FILE_UPLOAD",
      video_size: videoSize,
      chunk_size: chunkSize,
      total_chunk_count: Math.max(1, Math.ceil(videoSize / chunkSize)),
    },
  }) as { publish_id?: string; upload_url?: string };
  if (!out.publish_id || !out.upload_url) {
    throw new TikTokApiError(500, JSON.stringify(out), "tiktok_init_missing_fields");
  }
  return { publish_id: out.publish_id, upload_url: out.upload_url };
}

export async function initDirectPost(
  access: string,
  videoSize: number,
  postInfo?: { title?: string; privacy_level?: string; disable_duet?: boolean; disable_comment?: boolean },
): Promise<InitUploadResult> {
  const chunkSize = Math.min(videoSize, 10 * 1024 * 1024);
  const out = await tikTokPost(access, TIKTOK_DIRECT_INIT, {
    post_info: {
      title: postInfo?.title ?? "",
      privacy_level: postInfo?.privacy_level ?? "SELF_ONLY",
      disable_duet: postInfo?.disable_duet ?? false,
      disable_comment: postInfo?.disable_comment ?? false,
    },
    source_info: {
      source: "FILE_UPLOAD",
      video_size: videoSize,
      chunk_size: chunkSize,
      total_chunk_count: Math.max(1, Math.ceil(videoSize / chunkSize)),
    },
  }) as { publish_id?: string; upload_url?: string };
  if (!out.publish_id || !out.upload_url) {
    throw new TikTokApiError(500, JSON.stringify(out), "tiktok_direct_init_missing_fields");
  }
  return { publish_id: out.publish_id, upload_url: out.upload_url };
}

export async function uploadVideo(uploadUrl: string, bytes: Uint8Array, mime = "video/mp4"): Promise<void> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const r = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": mime,
        "Content-Length": String(bytes.length),
        "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
      },
      body: bytes,
      signal: aborter.signal,
    });
    const txt = await r.text();
    if (!r.ok) throw new TikTokApiError(r.status, txt.slice(0, 800), `tiktok_upload_${r.status}`);
  } finally {
    clearTimeout(to);
  }
}

export async function fetchPublishStatus(access: string, publishId: string): Promise<PublishStatusResult> {
  const out = await tikTokPost(access, TIKTOK_PUBLISH_STATUS, { publish_id: publishId }) as {
    status?: string;
    fail_reason?: string;
    publicaly_available_post_id?: string[];
    publicly_available_post_id?: string[];
  };
  return {
    status: out.status ?? "UNKNOWN",
    fail_reason: out.fail_reason,
    publicly_available_post_ids: out.publicaly_available_post_id ?? out.publicly_available_post_id ?? [],
  };
}

async function tikTokPost(access: string, url: string, body: unknown): Promise<unknown> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), POST_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        Authorization: `Bearer ${access}`,
      },
      body: JSON.stringify(body),
      signal: aborter.signal,
    });
    const txt = await r.text();
    if (!r.ok) {
      const ra = r.headers.get("retry-after");
      const raSec = ra ? Number.parseInt(ra, 10) : undefined;
      throw new TikTokApiError(
        r.status,
        txt.slice(0, 800),
        `tiktok_post_${r.status}:${tikTokErrorCode(txt)}`,
        Number.isFinite(raSec) ? raSec : undefined,
      );
    }
    const j = JSON.parse(txt) as { data?: unknown; error?: { code?: string } };
    if (j.error?.code && j.error.code !== "ok") {
      throw new TikTokApiError(400, txt.slice(0, 800), `tiktok_api_${j.error.code}`);
    }
    return (j.data ?? j) as unknown;
  } finally {
    clearTimeout(to);
  }
}

export type DraftUploadOutcome = { publish_id: string; status: string };

export async function publishDraftFromBytes(
  access: string,
  bytes: Uint8Array,
  mime = "video/mp4",
  opts?: { pollAttempts?: number; pollDelayMs?: number },
): Promise<DraftUploadOutcome> {
  const init = await initDraftUpload(access, bytes.length);
  await uploadVideo(init.upload_url, bytes, mime);
  const attempts = opts?.pollAttempts ?? 12;
  const delayMs = opts?.pollDelayMs ?? 2500;
  let lastStatus = "PROCESSING_UPLOAD";
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, delayMs));
    const st = await fetchPublishStatus(access, init.publish_id);
    lastStatus = st.status;
    if (st.status === "SEND_TO_USER_INBOX" || st.status === "PUBLISH_COMPLETE") {
      return { publish_id: init.publish_id, status: st.status };
    }
    if (st.status === "FAILED") {
      throw new TikTokApiError(500, st.fail_reason ?? lastStatus, `tiktok_draft_failed:${st.fail_reason ?? "unknown"}`);
    }
  }
  return { publish_id: init.publish_id, status: lastStatus };
}
