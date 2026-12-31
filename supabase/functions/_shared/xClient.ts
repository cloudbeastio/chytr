// X (Twitter) API helpers — token refresh + tweet/retweet writes.
//
// X is pay per use since 2026: every request is charged from credits, there is no free tier (docs.x.com,
// read 2026-12-30: $0.015 a post, $0.20 a post with a link). Limits: 100 posts / 15 min per account and
// 10,000 / 24 h per app. Refresh tokens ROTATE on every use, so the new value must be saved to Vault.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { loadAppCredsResolverFirst } from "./integrationSecret.ts";
import { X_API, X_TOKEN, X_TWEETS } from "./xApi.ts";

const TOKEN_TIMEOUT_MS = 15_000;
const POST_TIMEOUT_MS = 25_000;
const REFRESH_RETRY_ATTEMPTS = 4;
const REFRESH_RETRY_BASE_MS = 150;

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function readCachedAccess(
  sb: SupabaseClient,
  connectionId: string,
): Promise<XAccess | null> {
  const { data: cached, error: ce } = await sb.rpc("integration_get_x_access_cache", {
    p_connection_id: connectionId,
  });
  if (ce || !cached || typeof cached !== "object") return null;
  const row = cached as { access_token?: string };
  const tok = (row.access_token ?? "").trim();
  if (!tok) return null;
  return { access_token: tok, scope: "", expires_in: 7200 };
}

async function exchangeRefreshToken(
  sb: SupabaseClient,
  connectionId: string,
  app: XAppCreds,
  refreshTok: string,
): Promise<XAccess> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), TOKEN_TIMEOUT_MS);
  let r: Response;
  try {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshTok,
      client_id: app.client_id,
    });
    const basic = btoa(`${app.client_id}:${app.client_secret}`);
    r = await fetch(X_TOKEN, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": `Basic ${basic}`,
      },
      body: form,
      signal: aborter.signal,
    });
  } finally {
    clearTimeout(to);
  }
  const txt = await r.text();
  if (!r.ok) {
    throw new XAuthError(r.status, txt, `x_refresh_${r.status}`);
  }
  const j = JSON.parse(txt) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    expires_in?: number;
  };
  if (!j.access_token) throw new XAuthError(500, txt, "x_no_access_token");
  if (j.refresh_token && j.refresh_token !== refreshTok) {
    const { error: ue } = await sb.rpc("integration_update_x_refresh", {
      p_connection_id: connectionId,
      p_new_refresh: j.refresh_token,
    });
    if (ue) {
      throw new Error(`x_refresh_persist_failed: ${ue.message}`);
    }
  }
  const expiresIn = j.expires_in ?? 7200;
  const { error: se } = await sb.rpc("integration_set_x_access_cache", {
    p_connection_id: connectionId,
    p_access_token: j.access_token,
    p_expires_in_seconds: expiresIn,
  });
  if (se) console.error("[xClient] access_cache_set_failed", se.message);
  return {
    access_token: j.access_token,
    scope: j.scope ?? "",
    expires_in: expiresIn,
  };
}

function isRefreshRaceError(err: unknown): boolean {
  if (!(err instanceof XAuthError)) return false;
  if (err.status === 401 || err.status === 400) return true;
  return err.body.toLowerCase().includes("invalid_grant");
}

export type XAccess = {
  access_token: string;
  scope: string;
  expires_in: number;
};

export type XAppCreds = {
  client_id: string;
  client_secret: string;
};

export class XAuthError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

export class XApiError extends Error {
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

export async function loadXAppCreds(sb: SupabaseClient): Promise<XAppCreds> {
  const c = await loadAppCredsResolverFirst(sb, "x", "x");
  if (!c) throw new Error("x_app_creds_missing");
  return c;
}

// Exchange refresh token for access token, persist rotated refresh.
// Uses integration_x_access_cache when still valid to avoid refresh-token rotation races.
export async function getXAccessToken(
  sb: SupabaseClient,
  connectionId: string,
  app: XAppCreds,
): Promise<XAccess> {
  const cached = await readCachedAccess(sb, connectionId);
  if (cached) return cached;

  for (let attempt = 0; attempt < REFRESH_RETRY_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await sleep(REFRESH_RETRY_BASE_MS * attempt);
      const raced = await readCachedAccess(sb, connectionId);
      if (raced) return raced;
    }

    const { data: refresh, error: re } = await sb.rpc("integration_get_x_refresh", {
      p_connection_id: connectionId,
    });
    if (re) throw new Error(`x_refresh_rpc_failed: ${re.message}`);
    const refreshTok = typeof refresh === "string" ? refresh.trim() : "";
    if (!refreshTok) throw new XAuthError(401, "", "no_refresh_token");

    try {
      return await exchangeRefreshToken(sb, connectionId, app, refreshTok);
    } catch (err) {
      const canRetry = isRefreshRaceError(err) && attempt < REFRESH_RETRY_ATTEMPTS - 1;
      if (!canRetry) throw err;
      console.warn(`[xClient] refresh race connection=${connectionId} attempt=${attempt + 1}`);
    }
  }

  throw new XAuthError(401, "", "x_refresh_exhausted");
}

export type PostTweetInput = {
  text: string;
  in_reply_to_tweet_id?: string;
  media_ids?: string[];
};

export type PostTweetResult = {
  id: string;
  text: string;
};

export async function postTweet(
  access: string,
  input: PostTweetInput,
): Promise<PostTweetResult> {
  const body: Record<string, unknown> = { text: input.text };
  if (input.in_reply_to_tweet_id) {
    body.reply = { in_reply_to_tweet_id: input.in_reply_to_tweet_id };
  }
  if (input.media_ids && input.media_ids.length > 0) {
    body.media = { media_ids: input.media_ids };
  }
  return await xWrite(access, X_TWEETS, body) as PostTweetResult;
}

export async function repostTweet(
  access: string,
  authedXUserId: string,
  tweetId: string,
): Promise<{ id: string; rested: boolean }> {
  const url = `${X_API}/users/${encodeURIComponent(authedXUserId)}/retweets`;
  const out = await xWrite(access, url, { tweet_id: tweetId }) as {
    rest_id?: string;
    retweeted?: boolean;
  };
  return { id: out.rest_id ?? tweetId, rested: out.retweeted ?? true };
}

async function xWrite(access: string, url: string, body: unknown): Promise<unknown> {
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), POST_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${access}`,
      },
      body: JSON.stringify(body),
      signal: aborter.signal,
    });
    const txt = await r.text();
    if (!r.ok) {
      const ra = r.headers.get("retry-after");
      const raSec = ra ? Number.parseInt(ra, 10) : undefined;
      throw new XApiError(
        r.status,
        txt.slice(0, 800),
        `x_write_${r.status}`,
        Number.isFinite(raSec) ? raSec : undefined,
      );
    }
    const j = JSON.parse(txt) as { data?: unknown };
    return (j.data ?? j) as unknown;
  } finally {
    clearTimeout(to);
  }
}
