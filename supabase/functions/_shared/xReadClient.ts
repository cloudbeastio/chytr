import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getXAccessToken, loadXAppCreds, XApiError, type XAccess } from "./xClient.ts";
import { X_API } from "./xApi.ts";

const GET_TIMEOUT_MS = 20_000;

const TWEET_FIELDS = "created_at,public_metrics,author_id,conversation_id,referenced_tweets,text";
const USER_FIELDS = "username,name,profile_image_url";
const EXPANSIONS = "author_id";

export type XConnectionRow = {
  id: string;
  user_id: string;
  provider: string;
  account_email: string | null;
  label: string | null;
  metadata: Record<string, unknown>;
  scopes: string[];
  created_at?: string;
};

export class XReadError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string, msg: string) {
    super(msg);
    this.status = status;
    this.body = body;
  }
}

function clampMaxResults(n: unknown, min = 10, max = 25): number {
  const v = Number(n ?? min);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function baseTweetParams(extra?: Record<string, string | number | undefined>): Record<string, string> {
  const out: Record<string, string> = {
    "tweet.fields": TWEET_FIELDS,
    "user.fields": USER_FIELDS,
    expansions: EXPANSIONS,
  };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v != null && v !== "") out[k] = String(v);
    }
  }
  return out;
}

export async function xGet(
  access: string,
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<unknown> {
  const url = new URL(path.startsWith("http") ? path : `${X_API}${path.startsWith("/") ? "" : "/"}${path}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v != null && v !== "") url.searchParams.set(k, String(v));
    }
  }
  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), GET_TIMEOUT_MS);
  try {
    const r = await fetch(url.toString(), {
      method: "GET",
      headers: { Authorization: `Bearer ${access}` },
      signal: aborter.signal,
    });
    const txt = await r.text();
    if (!r.ok) {
      throw new XReadError(r.status, txt.slice(0, 800), `x_get_${r.status}`);
    }
    return JSON.parse(txt) as unknown;
  } finally {
    clearTimeout(to);
  }
}

export function xUserIdFromConnection(conn: XConnectionRow): string {
  const meta = conn.metadata ?? {};
  const id = meta["x_user_id"];
  if (typeof id !== "string" || !id.trim()) {
    throw new Error(`x_user_id_missing for connection ${conn.id}`);
  }
  return id.trim();
}

export async function listConnections(
  sb: SupabaseClient,
  userId: string,
): Promise<XConnectionRow[]> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "x")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as XConnectionRow[];
}

export async function resolveXConnection(
  sb: SupabaseClient,
  opts: { connection_id?: string; label?: string; userId: string },
): Promise<XConnectionRow> {
  // No account named: use the only one there is, or say which ones to choose from.
  if (!opts.connection_id && !opts.label?.trim()) {
    const all = await listConnections(sb, opts.userId);
    if (all.length === 1) return all[0];
    if (all.length === 0) {
      throw new Error("x_not_connected: no X account is connected. A person connects one under Integrations.");
    }
    const names = all.map((c) => `@${c.account_email}${c.label ? ` (label "${c.label}")` : ""}: ${c.id}`).join("; ");
    throw new Error(`x_account_required: ${all.length} X accounts are connected. Ask which one to use, then pass its label or connection_id. ${names}`);
  }

  let q = sb
    .from("user_provider_connections")
    .select("id, user_id, provider, account_email, label, metadata, scopes, created_at")
    .eq("provider", "x")
    .eq("user_id", opts.userId)
    .is("revoked_at", null);

  if (opts.connection_id) {
    q = q.eq("id", opts.connection_id);
  } else {
    q = q.ilike("label", opts.label!.trim());
  }

  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("x_connection_not_found");
  return data as XConnectionRow;
}

export async function xAccessForConnection(
  serviceSb: SupabaseClient,
  connectionId: string,
): Promise<{ access: string; xAccess: XAccess }> {
  const app = await loadXAppCreds(serviceSb);
  const xAccess = await getXAccessToken(serviceSb, connectionId, app);
  return { access: xAccess.access_token, xAccess };
}

export async function userTimeline(
  access: string,
  xUserId: string,
  opts: { max_results?: number; pagination_token?: string },
): Promise<unknown> {
  return await xGet(access, `/users/${encodeURIComponent(xUserId)}/tweets`, baseTweetParams({
    max_results: clampMaxResults(opts.max_results),
    pagination_token: opts.pagination_token,
  }));
}

export async function userMentions(
  access: string,
  xUserId: string,
  opts: { max_results?: number; pagination_token?: string },
): Promise<unknown> {
  return await xGet(access, `/users/${encodeURIComponent(xUserId)}/mentions`, baseTweetParams({
    max_results: clampMaxResults(opts.max_results),
    pagination_token: opts.pagination_token,
  }));
}

export async function searchRecent(
  access: string,
  query: string,
  opts: {
    max_results?: number;
    next_token?: string;
    start_time?: string;
    end_time?: string;
  },
): Promise<unknown> {
  const q = query.trim();
  if (!q) throw new Error("query_required");
  return await xGet(access, "/tweets/search/recent", baseTweetParams({
    query: q,
    max_results: clampMaxResults(opts.max_results),
    next_token: opts.next_token,
    start_time: opts.start_time,
    end_time: opts.end_time,
  }));
}

export async function tweetLookup(
  access: string,
  tweetIds: string[],
): Promise<unknown> {
  const ids = tweetIds.map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error("tweet_ids_required");
  if (ids.length > 100) throw new Error("tweet_ids_max_100");
  return await xGet(access, "/tweets", baseTweetParams({ ids: ids.join(",") }));
}

export async function userLookup(
  access: string,
  username: string,
): Promise<unknown> {
  const u = username.trim().replace(/^@/, "");
  if (!u) throw new Error("username_required");
  return await xGet(access, `/users/by/username/${encodeURIComponent(u)}`, {
    "user.fields": USER_FIELDS,
  });
}

export async function bookmarks(
  access: string,
  xUserId: string,
  opts: { max_results?: number; pagination_token?: string },
): Promise<unknown> {
  return await xGet(access, `/users/${encodeURIComponent(xUserId)}/bookmarks`, baseTweetParams({
    max_results: clampMaxResults(opts.max_results),
    pagination_token: opts.pagination_token,
  }));
}

export async function likedTweets(
  access: string,
  xUserId: string,
  opts: { max_results?: number; pagination_token?: string },
): Promise<unknown> {
  return await xGet(access, `/users/${encodeURIComponent(xUserId)}/liked_tweets`, baseTweetParams({
    max_results: clampMaxResults(opts.max_results),
    pagination_token: opts.pagination_token,
  }));
}

type TweetMetrics = {
  like_count?: number;
  retweet_count?: number;
  reply_count?: number;
  quote_count?: number;
  impression_count?: number;
  bookmark_count?: number;
};

type TimelineTweet = {
  id?: string;
  text?: string;
  created_at?: string;
  public_metrics?: TweetMetrics;
};

function sumMetrics(totals: Required<TweetMetrics>, m?: TweetMetrics): void {
  if (!m) return;
  totals.like_count += m.like_count ?? 0;
  totals.retweet_count += m.retweet_count ?? 0;
  totals.reply_count += m.reply_count ?? 0;
  totals.quote_count += m.quote_count ?? 0;
  totals.impression_count += m.impression_count ?? 0;
  totals.bookmark_count += m.bookmark_count ?? 0;
}

export async function engagementSummary(
  serviceSb: SupabaseClient,
  userId: string,
  opts: { max_results?: number },
): Promise<unknown> {
  const perAccount = Math.min(10, Math.max(10, Number(opts.max_results ?? 10) || 10));
  const connections = await listConnections(serviceSb, userId);
  const summaries: unknown[] = [];

  for (const conn of connections) {
    try {
      const xUserId = xUserIdFromConnection(conn);
      const { access } = await xAccessForConnection(serviceSb, conn.id);
      const timeline = await userTimeline(access, xUserId, { max_results: perAccount }) as {
        data?: TimelineTweet[];
        meta?: Record<string, unknown>;
      };
      const tweets = timeline.data ?? [];
      const totals: Required<TweetMetrics> = {
        like_count: 0,
        retweet_count: 0,
        reply_count: 0,
        quote_count: 0,
        impression_count: 0,
        bookmark_count: 0,
      };
      for (const t of tweets) sumMetrics(totals, t.public_metrics);
      summaries.push({
        connection_id: conn.id,
        label: conn.label,
        handle: conn.account_email,
        tweet_count: tweets.length,
        totals,
        tweets: tweets.map((t) => ({
          id: t.id,
          text: t.text,
          created_at: t.created_at,
          public_metrics: t.public_metrics ?? {},
        })),
        meta: timeline.meta ?? {},
      });
    } catch (e) {
      const msg = e instanceof XApiError || e instanceof XReadError
        ? e.message
        : e instanceof Error
        ? e.message
        : String(e);
      summaries.push({
        connection_id: conn.id,
        label: conn.label,
        handle: conn.account_email,
        error: msg,
      });
    }
  }

  return {
    connection_count: connections.length,
    max_results_per_account: perAccount,
    accounts: summaries,
  };
}
