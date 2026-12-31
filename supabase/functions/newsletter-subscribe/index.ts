// newsletter-subscribe (T#######, the operator 2026-12-16).
//
// Server-to-server only: your website's server-side signup route (which already ran
// the honeypot + Turnstile) POSTs here with the shared secret from Cockpit
// (resend.signup_shared_secret) in `x-newsletter-signup-secret`.
//
// Flow: verify secret → normalize + screen email → 5/hour/IP throttle → newsletter_subscribe
// RPC (find-or-create contact as needs-review, upsert member of the default newsletter
// campaign with consent in metadata.newsletter) → on a NEW subscription: add to the campaign's
// Resend segment + send the welcome email → stamp resend_contact_id / welcome_sent_at.
// Resend failures never fail the signup; they are stamped on the member for the batch review, and the
// newsletter-list-sync job tries the segment again (T#######). A bounced or complained address is not added.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import { timingSafeEqualStr } from "../_shared/serviceAuth.ts";
import {
  loadNewsletterSetup,
  normalizeEmail,
  screenEmail,
  sendEmail,
  upsertResendContact,
  welcomeEmail,
} from "../_shared/resendNewsletter.ts";

const IP_LIMIT_PER_HOUR = 5;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function str(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, error: "method_not_allowed" });
  const sb = svc();

  const expected = await getIntegrationSecret(sb, "resend", "signup_shared_secret");
  const got = req.headers.get("x-newsletter-signup-secret") ?? "";
  if (!expected || !got || !timingSafeEqualStr(got, expected)) {
    return json(401, { ok: false, error: "unauthorized" });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  if (body.consent !== true) return json(400, { ok: false, error: "consent_required" });
  const email = normalizeEmail(body.email);
  if (!email) return json(400, { ok: false, error: "invalid_email" });

  const screen = await screenEmail(email);
  if (!screen.ok) {
    return json(400, { ok: false, error: screen.reason, suggestion: screen.suggestion ?? null });
  }

  let setup;
  try {
    setup = await loadNewsletterSetup(sb, getIntegrationSecret);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "newsletter_setup_failed", err: msg }));
    // Missing organization details are named, so the caller can point at Settings > Organization.
    const detail = msg.startsWith("newsletter_org_incomplete") ? msg : undefined;
    return json(503, { ok: false, error: "newsletter_not_configured", detail });
  }

  const ip = str(body.consent_ip, 64);
  if (ip) {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count, error } = await sb
      .from("campaign_members")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", setup.campaignId)
      .eq("metadata->newsletter->>consent_ip", ip)
      .gte("added_at", since);
    if (!error && (count ?? 0) >= IP_LIMIT_PER_HOUR) {
      return json(429, { ok: false, error: "rate_limited" });
    }
  }

  const consent = {
    consent_text: str(body.consent_text, 500),
    consent_source: str(body.consent_source, 200),
    consent_ip: ip,
    consent_user_agent: str(body.consent_user_agent, 400),
    consent_at: new Date().toISOString(),
    review_flags: screen.flags,
  };

  const { data: sub, error: subErr } = await sb.rpc("newsletter_subscribe", {
    p_campaign_id: setup.campaignId,
    p_email: email,
    p_consent: consent,
  });
  if (subErr) {
    console.error(JSON.stringify({ evt: "newsletter_subscribe_rpc_failed", err: subErr.message }));
    return json(500, { ok: false, error: "subscribe_failed" });
  }
  const result = sub as { new_subscription: boolean; member_id: string; new_contact: boolean };

  // Same response for already-subscribed: never reveal who is on the list.
  if (!result.new_subscription) return json(200, { ok: true });

  const patch: Record<string, unknown> = {};
  try {
    patch.resend_contact_id = await upsertResendContact(setup.cfg, email, setup.segmentId);
    if (!setup.segmentId) patch.resend_sync_warning = "campaign_has_no_resend_segment_id";
  } catch (e) {
    patch.resend_sync_error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  try {
    const w = welcomeEmail(setup.org, setup.welcome);
    await sendEmail(setup.cfg, { to: [email], ...w });
    patch.welcome_sent_at = new Date().toISOString();
  } catch (e) {
    patch.welcome_error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  const { error: pErr } = await sb.rpc("newsletter_member_patch", {
    p_campaign_id: setup.campaignId,
    p_email: email,
    p_patch: patch,
  });
  if (pErr) console.error(JSON.stringify({ evt: "newsletter_member_patch_failed", err: pErr.message }));
  if (patch.resend_sync_error || patch.welcome_error) {
    console.error(JSON.stringify({ evt: "newsletter_resend_partial", member_id: result.member_id, ...patch }));
  }
  return json(200, { ok: true });
});
