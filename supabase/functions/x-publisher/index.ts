// Publisher for marketing_content_items WHERE content_type='x_post'.
//
// Lifecycle: scheduled → publishing → published | failed
//   - public.x_post_claim_next() hands out one post at a time. The approval check, the daily post limit and
//     the order (a reply only after its parent is on X) are decided there, in the database.
//   - thread_reply: answers the parent's external_post_id.
//   - repost: posts /2/users/<source_user_id>/retweets {tweet_id: parent.external_post_id}.
//   - media_refs[]: uploaded via _shared/xMedia.ts then attached to tweet.
//   - A post whose answer from X was lost is marked failed, never sent twice.
//
// Per-run cap: 16 posts per account. It keeps one run inside TICK_BUDGET_MS and well under X's own limit of
// 100 posts per 15 minutes per account (docs.x.com, read 2026-12-30), also when it runs every 5 minutes.
// Cost is held down by the daily limit, not by this cap.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { jsonResponse, preflight } from "../_shared/cors.ts";
import {
  getXAccessToken,
  loadXAppCreds,
  postTweet,
  repostTweet,
  XApiError,
  XAuthError,
  type XAppCreds,
} from "../_shared/xClient.ts";
import { uploadMediaRef, type MediaRef } from "../_shared/xMedia.ts";
import { checkXPostText } from "../_shared/xTweetLength.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const TICK_BUDGET_MS = 50_000;
const PER_CONN_PER_TICK_CAP = 16;
// Tweet length is X-weighted (URLs = 23), checked by checkXPostText — never a raw
// 280-char slice, which cut approved UTM links (T#######).
const MAX_MEDIA_PER_TWEET = 4;
const MAX_ATTEMPTS = 5;

type ItemRow = {
  id: string;
  post_kind: string | null;
  connection_id: string | null;
  parent_item_id: string | null;
  content_body: string | null;
  media_refs: unknown;
  publish_attempts: number;
  metadata: Record<string, unknown>;
};

type ParentRow = { external_post_id: string | null; external_post_url: string | null };

type ConnRow = {
  id: string;
  account_email: string;
  metadata: Record<string, unknown> | null;
  revoked_at: string | null;
};

function svcClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function tweetUrl(handle: string, id: string): string {
  return `https://x.com/${handle}/status/${id}`;
}

async function claimNext(sb: SupabaseClient, skip: string[], tried: string[]): Promise<{ item: ItemRow | null; reason?: string }> {
  const { data, error } = await sb.rpc("x_post_claim_next", { p_skip: skip, p_tried: tried });
  if (error) throw new Error(`claim_failed: ${error.message}`);
  return data as { item: ItemRow | null; reason?: string };
}

async function loadConnection(sb: SupabaseClient, id: string): Promise<ConnRow | null> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id, account_email, metadata, revoked_at")
    .eq("id", id)
    .eq("provider", "x")
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[x-publisher] conn lookup", id, error.message);
    return null;
  }
  return (data as ConnRow | null) ?? null;
}

async function loadParent(sb: SupabaseClient, id: string): Promise<ParentRow | null> {
  const { data, error } = await sb
    .from("marketing_content_items")
    .select("external_post_id, external_post_url")
    .eq("id", id)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[x-publisher] parent lookup", id, error.message);
    return null;
  }
  return (data as ParentRow | null) ?? null;
}

function parseMediaRefs(raw: unknown): MediaRef[] {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[]).slice(0, MAX_MEDIA_PER_TWEET).map((m) => {
    const r = m as { storage_path?: string; mime?: string; alt_text?: string };
    return {
      storage_path: String(r.storage_path ?? ""),
      mime: String(r.mime ?? ""),
      alt_text: r.alt_text ? String(r.alt_text) : undefined,
    };
  }).filter((r) => r.storage_path && r.mime);
}

async function markPublished(
  sb: SupabaseClient,
  id: string,
  externalId: string,
  url: string,
): Promise<void> {
  const { error } = await sb
    .from("marketing_content_items")
    .update({
      status: "published",
      published_at: new Date().toISOString(),
      external_post_id: externalId,
      external_post_url: url,
      publish_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) console.error("[x-publisher] markPublished", id, error.message);
}

async function markFailed(
  sb: SupabaseClient,
  id: string,
  attempts: number,
  err: string,
  fatal: boolean,
): Promise<void> {
  const status = fatal || attempts + 1 >= MAX_ATTEMPTS ? "failed" : "scheduled";
  const { error } = await sb
    .from("marketing_content_items")
    .update({
      status,
      publish_attempts: attempts + 1,
      publish_error: err.slice(0, 1000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) console.error("[x-publisher] markFailed", id, error.message);
}

/** Back to scheduled without using up an attempt. notBefore holds every post of that account until then. */
async function deferToNextTick(
  sb: SupabaseClient,
  row: ItemRow,
  reason: string,
  notBefore?: string,
): Promise<void> {
  const patch: Record<string, unknown> = {
    status: "scheduled",
    publish_error: reason.slice(0, 1000),
    updated_at: new Date().toISOString(),
  };
  if (notBefore) patch.metadata = withX(row.metadata, { not_before: notBefore });
  const { error } = await sb.from("marketing_content_items").update(patch).eq("id", row.id);
  if (error) console.error("[x-publisher] deferToNextTick", row.id, error.message);
}

function withX(metadata: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  return { ...metadata, x: { ...((metadata.x as Record<string, unknown>) ?? {}), ...patch } };
}

/** X never answered, or answered without a post id. The post may be on X, so it is not sent again. */
async function markUnknown(sb: SupabaseClient, row: ItemRow, detail: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await sb.from("marketing_content_items").update({
    status: "failed",
    publish_attempts: row.publish_attempts + 1,
    publish_error: `no_answer: X did not confirm the post. It may be on X. Check before you schedule it again. (${detail})`
      .slice(0, 1000),
    metadata: withX(row.metadata, { unknown_at: now }),
    updated_at: now,
  }).eq("id", row.id);
  if (error) console.error("[x-publisher] markUnknown", row.id, error.message);
}

function xErrorText(e: XApiError): string {
  const body = e.body.slice(0, 200);
  if (e.status === 402) return `x_402: X refused the post because the app has no credits left. Buy credits in the X developer console. ${body}`;
  return `x_${e.status}: ${body}`;
}

/** The last look before X: still approved, unchanged, and nothing missing. Any doubt means nothing is sent. */
async function sendCheck(sb: SupabaseClient, row: ItemRow): Promise<boolean> {
  const { data, error } = await sb.rpc("content_item_send_check", { p_item_id: row.id });
  const res = data as { ok?: boolean; error?: string; message?: string } | null;
  if (!error && res?.ok === true) return true;
  if (error) await markFailed(sb, row.id, row.publish_attempts, `send_check_failed: ${error.message}`, false);
  else await markFailed(sb, row.id, row.publish_attempts, `not_sent: ${res?.message ?? res?.error ?? "the approval check gave no answer"}`, true);
  return false;
}

/** Returns true when the account is finished for this run. */
async function processOne(
  sb: SupabaseClient,
  app: XAppCreds,
  row: ItemRow,
  tickStart: number,
): Promise<boolean> {
  if (!row.connection_id) {
    await markFailed(sb, row.id, row.publish_attempts, "missing_connection_id", true);
    return false;
  }
  const conn = await loadConnection(sb, row.connection_id);
  if (!conn || conn.revoked_at) {
    await markFailed(sb, row.id, row.publish_attempts, "connection_revoked_or_missing", true);
    return false;
  }
  const meta = conn.metadata ?? {};
  const xUserId = String((meta as { x_user_id?: string }).x_user_id ?? "");
  if (!xUserId) {
    await markFailed(sb, row.id, row.publish_attempts, "missing_x_user_id_on_connection", true);
    return false;
  }
  const handle = conn.account_email;

  let access: string;
  try {
    const a = await getXAccessToken(sb, conn.id, app);
    access = a.access_token;
  } catch (e) {
    if (e instanceof XAuthError && (e.status === 400 || e.status === 401)) {
      await markFailed(sb, row.id, row.publish_attempts, `auth_${e.status}: ${e.body.slice(0, 200)}`, true);
    } else {
      await markFailed(sb, row.id, row.publish_attempts, `token_${(e as Error).message}`, false);
    }
    return false;
  }

  const kind = row.post_kind ?? "original";
  try {
    if (kind === "repost") {
      if (!row.parent_item_id) {
        await markFailed(sb, row.id, row.publish_attempts, "repost_missing_parent", true);
        return false;
      }
      const parent = await loadParent(sb, row.parent_item_id);
      if (!parent) {
        await markFailed(sb, row.id, row.publish_attempts, "repost_parent_missing", true);
        return false;
      }
      if (!parent.external_post_id) {
        await deferToNextTick(sb, row, "repost_parent_unpublished");
        return false;
      }
      if (!await sendCheck(sb, row)) return false;
      const out = await repostTweet(access, xUserId, parent.external_post_id);
      await markPublished(sb, row.id, out.id, parent.external_post_url ?? tweetUrl(handle, out.id));
      return false;
    }

    // original or thread_reply
    // Send the full approved body or fail the row — never a truncated tweet (T#######).
    const check = checkXPostText(row.content_body);
    if (!check.ok) {
      await markFailed(sb, row.id, row.publish_attempts, check.reason, true);
      return false;
    }
    const text = check.text;
    let in_reply_to: string | undefined;
    if (kind === "thread_reply") {
      if (!row.parent_item_id) {
        await markFailed(sb, row.id, row.publish_attempts, "reply_missing_parent", true);
        return false;
      }
      const parent = await loadParent(sb, row.parent_item_id);
      if (!parent) {
        await markFailed(sb, row.id, row.publish_attempts, "reply_parent_missing", true);
        return false;
      }
      if (!parent.external_post_id) {
        await deferToNextTick(sb, row, "reply_parent_unpublished");
        return false;
      }
      in_reply_to = parent.external_post_id;
    }

    const refs = parseMediaRefs(row.media_refs);
    const media_ids: string[] = [];
    for (const r of refs) {
      if (Date.now() - tickStart > TICK_BUDGET_MS) {
        await deferToNextTick(sb, row, "tick_budget_exhausted_media");
        return false;
      }
      try {
        const m = await uploadMediaRef(sb, access, r);
        media_ids.push(m.media_id);
      } catch (e) {
        await markFailed(sb, row.id, row.publish_attempts, `media_${(e as Error).message}`, false);
        return false;
      }
    }

    if (!await sendCheck(sb, row)) return false;
    let id: string | undefined;
    try {
      const out = await postTweet(access, {
        text,
        in_reply_to_tweet_id: in_reply_to,
        media_ids: media_ids.length > 0 ? media_ids : undefined,
      });
      id = out?.id;
    } catch (e) {
      if (e instanceof XApiError) throw e;
      await markUnknown(sb, row, (e as Error).message);
      return false;
    }
    if (!id) {
      await markUnknown(sb, row, "no post id in the answer");
      return false;
    }
    await markPublished(sb, row.id, id, tweetUrl(handle, id));
  } catch (e) {
    if (e instanceof XApiError) {
      if (e.status === 429) {
        const wait = Math.min(e.retryAfterSec ?? 900, 86_400); // X's longest window is 24 hours
        await deferToNextTick(sb, row, `rate_limited:${wait}`, new Date(Date.now() + wait * 1000).toISOString());
        return true;
      }
      const fatal = e.status >= 400 && e.status < 500 && e.status !== 408;
      await markFailed(sb, row.id, row.publish_attempts, xErrorText(e), fatal);
      return false;
    }
    await markFailed(sb, row.id, row.publish_attempts, `err: ${(e as Error).message}`, false);
  }
  return false;
}

async function runTick(): Promise<{ processed: number; per_connection: Record<string, number>; stopped: string }> {
  const sb = svcClient();
  const app = await loadXAppCreds(sb).catch((e) => {
    console.error("[x-publisher] no app creds", e);
    return null;
  });
  if (!app) return { processed: 0, per_connection: {}, stopped: "no_app_credentials" };

  const tickStart = Date.now();
  const perConn: Record<string, number> = {};
  const skip: string[] = [];
  const tried: string[] = []; // a post that failed waits for the next run
  let processed = 0;
  while (Date.now() - tickStart < TICK_BUDGET_MS) {
    const { item, reason } = await claimNext(sb, skip, tried);
    if (!item) return { processed, per_connection: perConn, stopped: reason ?? "nothing_due" };
    tried.push(item.id);
    const cid = item.connection_id ?? "_none";
    perConn[cid] = (perConn[cid] ?? 0) + 1;
    const accountDone = await processOne(sb, app, item, tickStart);
    processed++;
    if (item.connection_id && (accountDone || perConn[cid] >= PER_CONN_PER_TICK_CAP)) skip.push(item.connection_id);
  }
  return { processed, per_connection: perConn, stopped: "time" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return preflight(req) ?? new Response(null, { status: 204 });
  }
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  try {
    const out = await runTick();
    return jsonResponse({ ok: true, ...out }, req);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "tick_failed";
    console.error("[x-publisher] tick", msg);
    return jsonResponse({ ok: false, error: msg }, req, { status: 500 });
  }
});
