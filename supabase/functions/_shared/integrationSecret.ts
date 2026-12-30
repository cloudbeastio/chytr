// Generic integration secret resolver (T####### phase 1 / T#######).
// Order: in-memory cache -> rpc integration_secret_get (user -> workspace -> legacy Vault stores)
//        -> Deno.env (legacy fallback, warned once per cold start per name).
// An RPC error behaves like a null result (falls back to env) and warns.
// SUPABASE_* platform vars are NOT resolved here; they must stay env (bootstrap).

import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type EnvSpec = { name: string; aliases?: string[] };

/** integration.slot -> legacy env names. Mirrors public.integration_slots.env_name/env_aliases. */
// anthropic.api_key has NO env fallback (T#######): its one home is Settings >
// Integrations, resolved through _shared/anthropicKey.ts.
export const INTEGRATION_ENV: Record<string, EnvSpec> = {
  "xai.api_key": { name: "XAI_API_KEY" },
  "xai.management_api_key": { name: "XAI_MANAGEMENT_API_KEY" },
  "exa.api_key": { name: "EXA_API_KEY" },
  "notion.token": { name: "NOTION_INTEGRATION_TOKEN", aliases: ["NOTION_INTERNAL_TOKEN"] },
  "notion.meetings_database": { name: "NOTION_MEETING_NOTES_DB_ID" },
  "google.client_id": { name: "GOOGLE_OAUTH_CLIENT_ID" },
  "google.client_secret": { name: "GOOGLE_OAUTH_CLIENT_SECRET" },
  "github.oauth_client_id": { name: "GITHUB_OAUTH_CLIENT_ID" },
  "github.oauth_client_secret": { name: "GITHUB_OAUTH_CLIENT_SECRET" },
  "github.app_id": { name: "GITHUB_APP_ID" },
  "github.app_installation_id": { name: "GITHUB_APP_INSTALLATION_ID" },
  "github.app_private_key": { name: "GITHUB_APP_PRIVATE_KEY" },
  "github.webhook_secret": { name: "GITHUB_WEBHOOK_SECRET" },
  "integrations.oauth_state_secret": { name: "INTEGRATIONS_OAUTH_STATE_SECRET" },
  "x.client_id": { name: "X_OAUTH_CLIENT_ID" },
  "x.client_secret": { name: "X_OAUTH_CLIENT_SECRET" },
  "instagram.client_id": { name: "INSTAGRAM_OAUTH_CLIENT_ID", aliases: ["META_OAUTH_CLIENT_ID"] },
  "instagram.client_secret": { name: "INSTAGRAM_OAUTH_CLIENT_SECRET", aliases: ["META_OAUTH_CLIENT_SECRET"] },
  "tiktok.client_id": { name: "TIKTOK_CLIENT_KEY" },
  "tiktok.client_secret": { name: "TIKTOK_CLIENT_SECRET" },
  "chytr.base_url": { name: "CHYTR_URL", aliases: ["CHYTR_PUBLIC_URL"] },
  "chytr.api_key": { name: "CHYTR_API_KEY" },
  "chytr.log_sync_key": { name: "CHYTR_LOG_SYNC_KEY" },
  "vercel.drain_signature_secret": { name: "VERCEL_DRAIN_SIGNATURE_SECRET" },
  "cursor.cloud_mcp_pat": { name: "CURSOR_CLOUD_MCP_PAT" },
  "resend.api_key": { name: "RESEND_API_KEY" },
  "resend.webhook_secret": { name: "RESEND_WEBHOOK_SECRET" },
  "resend.signup_shared_secret": { name: "NEWSLETTER_SIGNUP_SECRET" },
};

const POS_TTL_MS = 60_000;
const NEG_TTL_MS = 15_000;
const cache = new Map<string, { v: string | null; exp: number }>();
const warned = new Set<string>();

export function _clearIntegrationSecretCache(): void {
  cache.clear();
  warned.clear();
}

function envFallback(spec: EnvSpec | undefined): string | null {
  if (!spec) return null;
  for (const n of [spec.name, ...(spec.aliases ?? [])]) {
    const v = (Deno.env.get(n) ?? "").trim();
    if (v) return v;
  }
  return null;
}

export async function getIntegrationSecret(
  sb: SupabaseClient,
  integration: string,
  slot: string,
  opts: { userId?: string | null } = {},
): Promise<string | null> {
  const id = `${integration}.${slot}`;
  const ck = `${id}|${opts.userId ?? ""}`;
  const hit = cache.get(ck);
  if (hit && hit.exp > Date.now()) return hit.v;

  let val: string | null = null;
  try {
    const { data, error } = await sb.rpc("integration_secret_get", {
      p_integration_key: integration,
      p_slot: slot,
      p_user_id: opts.userId ?? null,
    });
    if (error) {
      console.warn(JSON.stringify({ evt: "integration_secret_get_failed", id, err: error.message }));
    } else if (typeof data === "string" && data.trim()) {
      val = data.trim();
    }
  } catch (e) {
    console.warn(JSON.stringify({
      evt: "integration_secret_get_threw",
      id,
      err: e instanceof Error ? e.message : String(e),
    }));
  }

  if (!val) {
    val = envFallback(INTEGRATION_ENV[id]);
    if (val && !warned.has(id)) {
      warned.add(id);
      console.warn(JSON.stringify({ evt: "integration_secret_env_fallback", id }));
    }
  }
  cache.set(ck, { v: val, exp: Date.now() + (val ? POS_TTL_MS : NEG_TTL_MS) });
  return val;
}

/** Convenience: build a service-role client from platform env (these stay env by design). */
export async function getIntegrationSecretSvc(
  integration: string,
  slot: string,
  opts: { userId?: string | null } = {},
): Promise<string | null> {
  const { createClient } = await import("npm:@supabase/supabase-js@2.49.1");
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  if (!url || !key) return envFallback(INTEGRATION_ENV[`${integration}.${slot}`]);
  const sb = createClient(url, key, { auth: { persistSession: false } });
  return getIntegrationSecret(sb, integration, slot, opts);
}

/** Non-secret deployment config (org, origins, support contact) — env-driven, defaults supplied by caller. */
export function deployConfig(name: string, fallback = ""): string {
  return (Deno.env.get(name) ?? "").trim() || fallback;
}

/**
 * OAuth app credential pair, resolver FIRST (user -> workspace -> Vault/env via
 * getIntegrationSecret), legacy provider_app_secrets RPC only as fallback.
 * Returns null when neither source yields both values. A legacy-RPC error is
 * swallowed to a warn when the resolver already supplied nothing, so callers
 * raise their own *_app_creds_missing error.
 */
export async function loadAppCredsResolverFirst(
  sb: SupabaseClient,
  integration: string,
  legacyProvider: string,
): Promise<{ client_id: string; client_secret: string } | null> {
  let cid = ((await getIntegrationSecret(sb, integration, "client_id")) ?? "").trim();
  let cs = ((await getIntegrationSecret(sb, integration, "client_secret")) ?? "").trim();
  if (cid && cs) return { client_id: cid, client_secret: cs };

  const { data, error } = await sb.rpc("integration_get_provider_app_credentials", {
    p_provider: legacyProvider,
  });
  if (error) {
    console.warn(JSON.stringify({
      evt: "legacy_app_creds_rpc_failed",
      integration,
      err: error.message,
    }));
    return null;
  }
  const row = Array.isArray(data) && data.length > 0
    ? (data[0] as { client_id?: string; client_secret?: string })
    : null;
  cid = (row?.client_id ?? "").trim();
  cs = (row?.client_secret ?? "").trim();
  return cid && cs ? { client_id: cid, client_secret: cs } : null;
}
