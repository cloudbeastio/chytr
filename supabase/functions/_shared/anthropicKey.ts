// T####### — THE edge resolver for the Anthropic API key.
//
// One home: Settings > Integrations (public.integration_secrets, integration_key
// 'anthropic', slot 'api_key'), read server-side through integration_secret_get.
// There is NO env fallback (ANTHROPIC_API_KEY) and NO read of the LLMs-page
// provider token (decisions_provider_api_key). Every edge feature that calls
// Anthropic gets its key from getAnthropicApiKey() and reports the auth outcome
// through reportAnthropicAuth(), which raises / clears the one Cockpit alert.
//
// Never log, return or comment the key value.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { getIntegrationSecret, getIntegrationSecretSvc } from "./integrationSecret.ts";

export const ANTHROPIC_KEY_MISSING_MESSAGE = "no Anthropic key in Settings > Integrations";

export class AnthropicKeyMissingError extends Error {
  constructor() {
    super(`missing_anthropic_key: ${ANTHROPIC_KEY_MISSING_MESSAGE}`);
    this.name = "AnthropicKeyMissingError";
  }
}

/** The workspace Anthropic key, or throws AnthropicKeyMissingError (one clear error). */
export async function getAnthropicApiKey(sb?: SupabaseClient): Promise<string> {
  const v = sb
    ? await getIntegrationSecret(sb, "anthropic", "api_key")
    : await getIntegrationSecretSvc("anthropic", "api_key");
  const key = (v ?? "").trim();
  if (!key) throw new AnthropicKeyMissingError();
  return key;
}

// Success reports are throttled per isolate: clearing the alert does not need a
// round trip on every call. A 401 is always reported, and the first success
// after a 401 in this isolate is always reported.
const SUCCESS_REPORT_INTERVAL_MS = 5 * 60_000;
let lastSuccessReportAt = 0;
let sawFailure = false;

export function _resetAnthropicAuthReportState(): void {
  lastSuccessReportAt = 0;
  sawFailure = false;
}

/** Whether a success report should go to the DB now (exported for tests). */
export function shouldReportSuccess(now: number): boolean {
  return sawFailure || now - lastSuccessReportAt >= SUCCESS_REPORT_INTERVAL_MS;
}

/**
 * Report an Anthropic auth outcome: ok=false for a 401 (raises one deduped Cockpit
 * notification linking to Settings > Integrations), ok=true for a success (clears
 * it). Never throws: an alerting failure must not break the feature call.
 */
export async function reportAnthropicAuth(ok: boolean, source: string, status?: number): Promise<void> {
  const now = Date.now();
  if (!ok) sawFailure = true;
  if (ok && !shouldReportSuccess(now)) return;
  try {
    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
    if (!url || !key) return;
    const { createClient } = await import("npm:@supabase/supabase-js@2.49.1");
    const sb = createClient(url, key, { auth: { persistSession: false } });
    const { error } = await sb.rpc("anthropic_key_auth_report", {
      p_ok: ok,
      p_source: source,
      p_status: status ?? null,
    });
    if (error) {
      console.warn(JSON.stringify({ evt: "anthropic_key_auth_report_failed", source, err: error.message }));
      return;
    }
    if (ok) {
      lastSuccessReportAt = now;
      sawFailure = false;
    }
  } catch (e) {
    console.warn(JSON.stringify({
      evt: "anthropic_key_auth_report_threw",
      source,
      err: e instanceof Error ? e.message : String(e),
    }));
  }
}
