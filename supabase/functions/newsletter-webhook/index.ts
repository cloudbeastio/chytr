// newsletter-webhook (T#######, the operator 2026-12-16).
//
// Resend → Cockpit. Svix-signed with resend.webhook_secret (Cockpit Settings > Integrations).
// Records opt-outs with newsletter_opt_out (T#######): on the contact, and on every campaign member of a
// campaign with a Resend segment, whether they signed up or were added by hand.
//   contact.updated (unsubscribed=true) → unsubscribe
//   email.bounced (not transient)       → bounce    + suppressed in Resend
//   email.complained                    → complaint + suppressed in Resend
//   contact.deleted                     → a member who signed up is marked unsubscribed; the contact is not,
//                                         because deleting a contact in Resend is not the person opting out
// Configure in Resend: endpoint https://<project>.supabase.co/functions/v1/newsletter-webhook,
// events contact.updated, contact.deleted, email.bounced, email.complained.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import {
  normalizeEmail,
  suppressResendContact,
  verifySvixSignature,
} from "../_shared/resendNewsletter.ts";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

type ResendEvent = {
  type?: string;
  created_at?: string;
  data?: {
    email?: string;
    to?: string[] | string;
    unsubscribed?: boolean;
    bounce?: { type?: string };
  };
};

function eventEmail(ev: ResendEvent): string | null {
  const d = ev.data ?? {};
  if (d.email) return normalizeEmail(d.email);
  const to = Array.isArray(d.to) ? d.to[0] : d.to;
  return normalizeEmail(to);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { ok: false });
  const sb = svc();
  const raw = await req.text();
  const secret = await getIntegrationSecret(sb, "resend", "webhook_secret");
  if (!secret || !(await verifySvixSignature(raw, req.headers, secret))) {
    return json(401, { ok: false, error: "bad_signature" });
  }

  let ev: ResendEvent;
  try {
    ev = JSON.parse(raw);
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  const email = eventEmail(ev);
  if (!email) return json(200, { ok: true, ignored: "no_email" });

  const at = ev.created_at && !Number.isNaN(Date.parse(ev.created_at)) ? new Date(ev.created_at).toISOString() : new Date().toISOString();
  let kind: "unsubscribe" | "bounce" | "complaint" | "deleted" | null = null;
  switch (ev.type) {
    case "contact.updated":
      if (ev.data?.unsubscribed === true) kind = "unsubscribe";
      break;
    case "contact.deleted":
      kind = "deleted";
      break;
    case "email.bounced": {
      const t = (ev.data?.bounce?.type ?? "").toLowerCase();
      if (t !== "transient" && t !== "temporary") kind = "bounce";
      break;
    }
    case "email.complained":
      kind = "complaint";
      break;
  }
  if (!kind) return json(200, { ok: true, ignored: ev.type ?? "unknown" });

  if (kind === "deleted") {
    const { error } = await sb.rpc("newsletter_contact_deleted", { p_email: email });
    const campaignId = await getIntegrationSecret(sb, "resend", "default_newsletter_campaign_id");
    const { data: n, error: pErr } = campaignId
      ? await sb.rpc("newsletter_member_patch", { p_campaign_id: campaignId, p_email: email, p_patch: { status: "unsubscribed", unsubscribed_at: at } })
      : { data: 0, error: null };
    if (error || pErr) {
      console.error(JSON.stringify({ evt: "newsletter_webhook_delete_failed", err: (error ?? pErr)?.message }));
      return json(500, { ok: false }); // Resend retries
    }
    return json(200, { ok: true, updated: n ?? 0 });
  }

  // Recorded first: a problem with the Resend key must not lose an opt-out.
  const { data: n, error } = await sb.rpc("newsletter_opt_out", { p_email: email, p_kind: kind, p_at: at, p_source: "resend_webhook" });
  if (error) {
    console.error(JSON.stringify({ evt: "newsletter_webhook_opt_out_failed", err: error.message }));
    return json(500, { ok: false }); // Resend retries
  }

  if (kind !== "unsubscribe") {
    try {
      const apiKey = await getIntegrationSecret(sb, "resend", "api_key");
      if (apiKey) await suppressResendContact({ apiKey }, email);
    } catch (e) {
      console.error(JSON.stringify({ evt: "newsletter_suppress_failed", err: String(e) }));
    }
  }
  return json(200, { ok: true, updated: n });
});
