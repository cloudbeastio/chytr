// Instagram Graph API helpers — token load/refresh + media container publish lane.
//
// Publishing flow:
//   1. POST /{ig-user-id}/media  (image_url + caption)
//   2. GET  /{container-id}?fields=status_code  (poll until FINISHED)
//   3. POST /{ig-user-id}/media_publish { creation_id }

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { loadAppCredsResolverFirst } from "./integrationSecret.ts";

export const IG_GRAPH = "https://graph.facebook.com/v21.0";

const TOKEN_TIMEOUT_MS = 15_000;
const POST_TIMEOUT_MS = 30_000;
const POLL_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 2_000;

export type IgAppCreds = {
  client_id: string;
  client_secret: string;
};

export class IgAuthError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

export class IgApiError extends Error {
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

export async function loadIgAppCreds(sb: SupabaseClient): Promise<IgAppCreds> {
  const c = await loadAppCredsResolverFirst(sb, "instagram", "instagram");
  if (!c) throw new Error("ig_app_creds_missing");
  return c;
}

export async function exchangeLongLivedToken(
  shortLived: string,
  app: IgAppCreds,
): Promise<{ access_token: string; expires_in?: number }> {
  const url = new URL(`${IG_GRAPH}/oauth/access_token`);
  url.searchParams.set("grant_type", "fb_exchange_token");
  url.searchParams.set("client_id", app.client_id);
  url.searchParams.set("client_secret", app.client_secret);
  url.searchParams.set("fb_exchange_token", shortLived);

  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), TOKEN_TIMEOUT_MS);
  try {
    const r = await fetch(url.toString(), { signal: aborter.signal });
    const txt = await r.text();
    if (!r.ok) throw new IgAuthError(r.status, txt, `ig_exchange_${r.status}`);
    const j = JSON.parse(txt) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new IgAuthError(500, txt, "ig_exchange_no_token");
    return { access_token: j.access_token, expires_in: j.expires_in };
  } finally {
    clearTimeout(to);
  }
}

export async function refreshLongLivedToken(
  token: string,
  app: IgAppCreds,
): Promise<{ access_token: string; expires_in?: number }> {
  return await exchangeLongLivedToken(token, app);
}

export async function getIgAccessToken(
  sb: SupabaseClient,
  connectionId: string,
  app?: IgAppCreds,
): Promise<string> {
  const { data: token, error: re } = await sb.rpc("integration_get_instagram_token", {
    p_connection_id: connectionId,
  });
  if (re) throw new Error(`ig_token_rpc_failed: ${re.message}`);
  const access = typeof token === "string" ? token.trim() : "";
  if (!access) throw new IgAuthError(401, "", "no_access_token");

  // Best-effort refresh before publish/read (Meta long-lived tokens can be re-exchanged).
  try {
    const creds = app ?? await loadIgAppCreds(sb);
    const refreshed = await refreshLongLivedToken(access, creds);
    if (refreshed.access_token && refreshed.access_token !== access) {
      const { error: ue } = await sb.rpc("integration_update_instagram_token", {
        p_connection_id: connectionId,
        p_new_token: refreshed.access_token,
      });
      if (ue) throw new Error(`ig_token_persist_failed: ${ue.message}`);
      return refreshed.access_token;
    }
  } catch (e) {
    if (e instanceof IgAuthError && (e.status === 400 || e.status === 401)) throw e;
    console.warn("[igClient] token refresh skipped", (e as Error).message);
  }
  return access;
}

export type CreateMediaInput = {
  igUserId: string;
  caption?: string;
  imageUrl?: string;
  videoUrl?: string;
};

export async function createMediaContainer(
  access: string,
  input: CreateMediaInput,
): Promise<string> {
  const body: Record<string, string> = {};
  if (input.caption) body.caption = input.caption.slice(0, 2200);
  if (input.imageUrl) body.image_url = input.imageUrl;
  if (input.videoUrl) body.video_url = input.videoUrl;
  if (!body.image_url && !body.video_url) {
    throw new IgApiError(400, "", "ig_media_url_required");
  }

  const j = await igPost(access, `/${encodeURIComponent(input.igUserId)}/media`, body) as {
    id?: string;
  };
  if (!j.id) throw new IgApiError(500, JSON.stringify(j), "ig_container_no_id");
  return j.id;
}

export async function pollMediaContainer(
  access: string,
  containerId: string,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < POLL_TIMEOUT_MS) {
    const j = await igGet(access, `/${encodeURIComponent(containerId)}`, {
      fields: "status_code,status",
    }) as { status_code?: string; status?: string };
    const code = (j.status_code ?? j.status ?? "").toUpperCase();
    if (code === "FINISHED") return;
    if (code === "ERROR" || code === "EXPIRED") {
      throw new IgApiError(500, JSON.stringify(j), `ig_container_${code.toLowerCase()}`);
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  throw new IgApiError(504, "", "ig_container_poll_timeout");
}

export async function publishMedia(
  access: string,
  igUserId: string,
  containerId: string,
): Promise<{ id: string; permalink?: string }> {
  const j = await igPost(access, `/${encodeURIComponent(igUserId)}/media_publish`, {
    creation_id: containerId,
  }) as { id?: string };
  if (!j.id) throw new IgApiError(500, JSON.stringify(j), "ig_publish_no_id");

  let permalink: string | undefined;
  try {
    const meta = await igGet(access, `/${encodeURIComponent(j.id)}`, { fields: "permalink" }) as {
      permalink?: string;
    };
    permalink = meta.permalink;
  } catch (e) {
    console.warn("[igClient] permalink lookup", (e as Error).message);
  }
  return { id: j.id, permalink };
}

export async function igGet(
  access: string,
  path: string,
  params?: Record<string, string>,
): Promise<unknown> {
  const url = new URL(path.startsWith("http") ? path : `${IG_GRAPH}${path.startsWith("/") ? "" : "/"}${path}`);
  url.searchParams.set("access_token", access);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v) url.searchParams.set(k, v);
    }
  }
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), POST_TIMEOUT_MS);
  try {
    const r = await fetch(url.toString(), { signal: aborter.signal });
    const txt = await r.text();
    if (!r.ok) {
      const ra = r.headers.get("retry-after");
      const raSec = ra ? Number.parseInt(ra, 10) : undefined;
      throw new IgApiError(
        r.status,
        txt.slice(0, 800),
        `ig_get_${r.status}`,
        Number.isFinite(raSec) ? raSec : undefined,
      );
    }
    return JSON.parse(txt) as unknown;
  } finally {
    clearTimeout(to);
  }
}

async function igPost(
  access: string,
  path: string,
  body: Record<string, string>,
): Promise<unknown> {
  const url = new URL(path.startsWith("http") ? path : `${IG_GRAPH}${path.startsWith("/") ? "" : "/"}${path}`);
  url.searchParams.set("access_token", access);
  for (const [k, v] of Object.entries(body)) {
    url.searchParams.set(k, v);
  }
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), POST_TIMEOUT_MS);
  try {
    const r = await fetch(url.toString(), { method: "POST", signal: aborter.signal });
    const txt = await r.text();
    if (!r.ok) {
      const ra = r.headers.get("retry-after");
      const raSec = ra ? Number.parseInt(ra, 10) : undefined;
      throw new IgApiError(
        r.status,
        txt.slice(0, 800),
        `ig_post_${r.status}`,
        Number.isFinite(raSec) ? raSec : undefined,
      );
    }
    return JSON.parse(txt) as unknown;
  } finally {
    clearTimeout(to);
  }
}
