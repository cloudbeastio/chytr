// resend-publisher (T#######, the operator 2026-12-16): the newsletter twin of x-publisher.
//
// Claims marketing_content_items WHERE content_type='newsletter' AND status='scheduled'
// AND scheduled_for <= now(). An item only reaches 'scheduled' after a person approves it in
// Cockpit — this function never approves anything. For items on the approval path (T#######) the
// database refuses the claim without an approved card, and content_item_send_check is asked again
// right before the send: it names whatever is missing.
// metadata.newsletter.send_to = 'me' sends one email to resend.test_recipient and no broadcast.
//
// Per item: resolve campaign (item.campaign_id, else the Cockpit default) → its Resend
// segment → send a test copy to resend.test_recipient → create the Resend Broadcast
// (title = subject, content_body = markdown body, or HTML when metadata.newsletter.body_format
// = 'html' (T#######); footer address + unsubscribe link added here unless the body is a full
// HTML document that carries its own) → send it → mark published (external_post_id = broadcast id).
// Idempotent: the broadcast id is stored in metadata.newsletter.broadcast_id before send,
// so a retry re-sends the same broadcast instead of creating a second one.
//
// Cron: resend-publisher-tick every 15 min (migration 20261216133000).

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import {
  loadNewsletterSetup,
  renderNewsletterBody,
  RESEND_UNSUBSCRIBE_TOKEN,
  ResendError,
  resendFetch,
  sendEmail,
} from "../_shared/resendNewsletter.ts";

const MAX_ATTEMPTS = 5;
const PER_TICK = 3;

type Item = {
  id: string;
  title: string;
  content_body: string | null;
  campaign_id: string | null;
  metadata: Record<string, unknown> | null;
  publish_attempts: number;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function claim(sb: SupabaseClient): Promise<Item[]> {
  const { data, error } = await sb
    .from("marketing_content_items")
    .select("id, title, content_body, campaign_id, metadata, publish_attempts")
    .eq("content_type", "newsletter")
    .eq("status", "scheduled")
    .lte("scheduled_for", new Date().toISOString())
    .lt("publish_attempts", MAX_ATTEMPTS)
    .order("scheduled_for", { ascending: true })
    .limit(PER_TICK);
  if (error) throw new Error(`claim_select_failed: ${error.message}`);
  const out: Item[] = [];
  for (const c of (data ?? []) as Item[]) {
    const { data: upd, error: updErr } = await sb
      .from("marketing_content_items")
      .update({ status: "publishing", updated_at: new Date().toISOString() })
      .eq("id", c.id)
      .eq("status", "scheduled")
      .select("id")
      .maybeSingle();
    if (updErr) {
      console.error(JSON.stringify({ evt: "newsletter_claim_refused", id: c.id, err: updErr.message }));
      // Nobody approved it (an item scheduled before approvals existed): show why instead of trying forever.
      if (updErr.message.includes("content_not_approved")) await fail(sb, c, updErr.message, true);
    }
    if (upd) out.push(c);
  }
  return out;
}

function nl(meta: Record<string, unknown> | null): Record<string, unknown> {
  return ((meta ?? {}).newsletter as Record<string, unknown> | undefined) ?? {};
}

async function saveMeta(sb: SupabaseClient, item: Item, patch: Record<string, unknown>) {
  const metadata = { ...(item.metadata ?? {}), newsletter: { ...nl(item.metadata), ...patch } };
  item.metadata = metadata;
  await sb.from("marketing_content_items").update({ metadata, updated_at: new Date().toISOString() }).eq("id", item.id);
}

async function fail(sb: SupabaseClient, item: Item, msg: string, fatal: boolean) {
  const attempts = item.publish_attempts + 1;
  await sb.from("marketing_content_items").update({
    status: fatal || attempts >= MAX_ATTEMPTS ? "failed" : "scheduled",
    publish_attempts: attempts,
    publish_error: msg.slice(0, 500),
    updated_at: new Date().toISOString(),
  }).eq("id", item.id);
}

async function publish(sb: SupabaseClient, item: Item): Promise<string> {
  const { data: check, error: checkErr } = await sb.rpc("content_item_send_check", { p_item_id: item.id });
  if (checkErr) throw new Error(`send_check_failed: ${checkErr.message}`);
  if (check?.ok !== true) throw Object.assign(new Error(check?.message ?? "not_ready"), { fatal: true });
  if (!item.title?.trim()) throw Object.assign(new Error("missing_subject"), { fatal: true });
  if (!item.content_body?.trim()) throw Object.assign(new Error("missing_body"), { fatal: true });
  const setup = await loadNewsletterSetup(sb, getIntegrationSecret, item.campaign_id);
  if (!setup.segmentId) throw Object.assign(new Error("campaign_has_no_resend_segment_id"), { fatal: true });

  // T#######: metadata.newsletter.body_format 'markdown' (default, unchanged) | 'html';
  // optional metadata.newsletter.text_body for the plain-text part. A full HTML document
  // without the unsubscribe token throws a fatal NewsletterBodyError before anything is sent.
  const state = nl(item.metadata);
  const { html, text } = renderNewsletterBody(item.content_body, state, setup.org);

  const onlyMe = state.send_to === "me";
  if (onlyMe && !setup.testRecipient) throw Object.assign(new Error("resend_not_configured:test_recipient"), { fatal: true });
  if (setup.testRecipient && !state.test_sent_at) {
    const testId = await sendEmail(setup.cfg, {
      to: [setup.testRecipient],
      subject: `[TEST] ${item.title}`,
      html: html.replaceAll(RESEND_UNSUBSCRIBE_TOKEN, "#"),
      text: text.replaceAll(RESEND_UNSUBSCRIBE_TOKEN, "(unsubscribe link)"),
    }, `newsletter-test-${item.id}`);
    await saveMeta(sb, item, { test_sent_at: new Date().toISOString(), test_email_id: testId });
  }
  if (onlyMe) return String(nl(item.metadata).test_email_id ?? "test");

  let broadcastId = (nl(item.metadata).broadcast_id as string | undefined) ?? null;
  if (!broadcastId) {
    const payload: Record<string, unknown> = {
      segment_id: setup.segmentId,
      from: setup.cfg.from,
      subject: item.title,
      html,
      text,
      name: `${item.title} (${item.id.slice(0, 8)})`,
    };
    if (setup.cfg.replyTo) payload.reply_to = setup.cfg.replyTo;
    const res = await resendFetch(setup.cfg, "/broadcasts", { method: "POST", body: JSON.stringify(payload) });
    if (!res.ok) throw new ResendError(res.status, await res.text(), "broadcast create");
    broadcastId = ((await res.json()) as { id?: string }).id ?? null;
    if (!broadcastId) throw new Error("broadcast_create_returned_no_id");
    await saveMeta(sb, item, { broadcast_id: broadcastId, campaign_id: setup.campaignId, segment_id: setup.segmentId });
  }

  const send = await resendFetch(setup.cfg, `/broadcasts/${encodeURIComponent(broadcastId)}/send`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  if (!send.ok) throw new ResendError(send.status, await send.text(), "broadcast send");
  return broadcastId;
}

Deno.serve(async (req) => {
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;
  const sb = svc();
  const items = await claim(sb);
  const results: Array<Record<string, unknown>> = [];
  for (const item of items) {
    try {
      const id = await publish(sb, item);
      await sb.from("marketing_content_items").update({
        status: "published",
        published_at: new Date().toISOString(),
        external_post_id: id,
        publish_error: null,
        updated_at: new Date().toISOString(),
      }).eq("id", item.id);
      results.push({ id: item.id, ok: true, broadcast_id: id });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const fatal = (e as { fatal?: boolean }).fatal === true ||
        (e instanceof ResendError && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408) ||
        msg.startsWith("resend_not_configured") || msg.startsWith("newsletter_org_incomplete") ||
        msg === "newsletter_campaign_not_found";
      await fail(sb, item, msg, fatal);
      results.push({ id: item.id, ok: false, error: msg, fatal });
    }
  }
  return json(200, { ok: true, claimed: items.length, results });
});
