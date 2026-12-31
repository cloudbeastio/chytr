// newsletter-list-sync (T#######).
//
// Copies campaign members to the campaign's Resend segment and takes them off again. The queue is
// public.newsletter_list_members; triggers fill it, so this function never decides who belongs on a list.
//   {}                        one tick: claim due rows, call Resend, report each result
//   {check_campaign_id: id}   read the segment and correct the campaign page; writes nothing to Resend
//
// Cron: newsletter-list-sync-tick, every minute, only when a row is due. Sends no email.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { getIntegrationSecret } from "../_shared/integrationSecret.ts";
import { pacer, readSegment, runTick } from "../_shared/newsletterListSync.ts";

// Resend allows 10 requests a second for the whole team (docs read 2026-12-31). Sends and sign-ups share it.
const PER_SECOND = 4;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function check(sb: SupabaseClient, campaignId: string, apiKey: string | null): Promise<Response> {
  const { data: campaign } = await sb.from("campaigns").select("metadata").eq("id", campaignId).maybeSingle();
  const segmentId = (campaign?.metadata?.resend?.segment_id as string | undefined)?.trim() ?? "";
  let contacts: unknown[] = [];
  let problem: string | null = null;
  try {
    if (!segmentId) throw new Error("This campaign has no Resend segment.");
    if (!apiKey) throw new Error("The Resend API key is not saved. Add it under Integrations, Resend.");
    contacts = await readSegment({ apiKey }, pacer(PER_SECOND), segmentId);
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  const { data, error } = await sb.rpc("newsletter_list_check_apply", {
    p_campaign_id: campaignId,
    p_segment_id: segmentId,
    p_contacts: contacts,
    p_error: problem,
  });
  if (error) {
    console.error(JSON.stringify({ evt: "newsletter_check_failed", err: error.message }));
    return json(500, { ok: false, error: "check_failed" });
  }
  return json(200, data);
}

Deno.serve(async (req) => {
  const auth = await requireCronOrService(req);
  if (!auth.ok) return auth.res;
  const body = await req.json().catch(() => ({})) as { check_campaign_id?: unknown };
  const sb = svc();
  const apiKey = await getIntegrationSecret(sb, "resend", "api_key");
  if (typeof body.check_campaign_id === "string") return await check(sb, body.check_campaign_id, apiKey);
  // Without a key the rows wait. The campaign page and newsletter_setup_status say what is missing.
  if (!apiKey) return json(200, { ok: true, skipped: true, reason: "resend_not_configured:api_key" });
  const out = await runTick({ apiKey }, async (fn, args) => await sb.rpc(fn, args), pacer(PER_SECOND));
  return json(200, { ok: true, ...out });
});
