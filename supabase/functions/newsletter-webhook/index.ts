// newsletter-webhook (T#######, the operator 2026-12-16).
//
// Resend → Cockpit. Svix-signed with resend.webhook_secret (Cockpit Settings > Integrations).
// Keeps the newsletter campaign member's metadata.newsletter.status in sync:
//   contact.updated (unsubscribed=true) / contact.deleted → unsubscribed
//   email.bounced (not transient)                         → bounced    + suppressed in Resend
//   email.complained                                       → complained + suppressed in Resend
// Configure in Resend: endpoint https://<project>.supabase.co/functions/v1/newsletter-webhook,
// events contact.updated, contact.deleted, email.bounced, email.complained.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import {
  loadNewsletterSetup,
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

  const now = new Date().toISOString();
  let patch: Record<string, unknown> | null = null;
  let suppress = false;
  switch (ev.type) {
    case "contact.updated":
      if (ev.data?.unsubscribed === true) patch = { status: "unsubscribed", unsubscribed_at: now };
      break;
    case "contact.deleted":
      patch = { status: "unsubscribed", unsubscribed_at: now };
      break;
    case "email.bounced": {
      const t = (ev.data?.bounce?.type ?? "").toLowerCase();
      if (t === "transient" || t === "temporary") break;
      patch = { status: "bounced", bounced_at: now };
      suppress = true;
      break;
    }
    case "email.complained":
      patch = { status: "complained", complained_at: now };
      suppress = true;
      break;
  }
  if (!patch) return json(200, { ok: true, ignored: ev.type ?? "unknown" });

  let setup;
  try {
    setup = await loadNewsletterSetup(sb, getIntegrationSecret);
  } catch (e) {
    console.error(JSON.stringify({ evt: "newsletter_webhook_setup_failed", err: String(e) }));
    return json(503, { ok: false, error: "newsletter_not_configured" }); // Resend retries
  }

  if (suppress) {
    try {
      await suppressResendContact(setup.cfg, email);
    } catch (e) {
      console.error(JSON.stringify({ evt: "newsletter_suppress_failed", err: String(e) }));
    }
  }

  const { data: n, error } = await sb.rpc("newsletter_member_patch", {
    p_campaign_id: setup.campaignId,
    p_email: email,
    p_patch: patch,
  });
  if (error) {
    console.error(JSON.stringify({ evt: "newsletter_webhook_patch_failed", err: error.message }));
    return json(500, { ok: false }); // Resend retries
  }
  return json(200, { ok: true, updated: n ?? 0 });
});
