/**
 * T####### — THE Cockpit (Next.js, server-only) resolver for the Anthropic API key.
 *
 * One home: Settings > Integrations (public.integration_secrets, integration_key
 * 'anthropic', slot 'api_key'), read through the service_role-only
 * integration_secret_get RPC. There is NO env fallback (ANTHROPIC_API_KEY) and NO
 * read of the LLMs-page provider token. Card chat, graph chat and Goose all get
 * the key here, and call Anthropic through anthropicFetch(), which reports 401s
 * and successes to the one Cockpit alert (anthropic_key_auth_report).
 *
 * SERVER-ONLY. Never import into a "use client" component. Never log, return or
 * comment the key value.
 */
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";

export const ANTHROPIC_KEY_MISSING_MESSAGE = "no Anthropic key in Settings > Integrations";
export const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=1";
export const ANTHROPIC_VERSION = "2023-06-01";

export class AnthropicKeyMissingError extends Error {
  constructor() {
    super(ANTHROPIC_KEY_MISSING_MESSAGE);
    this.name = "AnthropicKeyMissingError";
  }
}

const POS_TTL_MS = 60_000;
const NEG_TTL_MS = 15_000;
let cached: { v: string | null; exp: number } | null = null;

/** Drop the cached key (call after a save or clear in Settings > Integrations). */
export function clearAnthropicKeyCache(): void {
  cached = null;
}

/** The workspace Anthropic key, or null when the Integrations slot is empty / unreadable. */
export async function readAnthropicKey(): Promise<string | null> {
  if (cached && cached.exp > Date.now()) return cached.v;
  let v: string | null = null;
  try {
    const svc = createServiceRoleClient();
    const { data, error } = await svc.rpc("integration_secret_get", {
      p_integration_key: "anthropic",
      p_slot: "api_key",
      p_user_id: null,
    });
    if (error) {
      console.warn(JSON.stringify({ evt: "anthropic_key_read_failed", err: error.message }));
    } else if (typeof data === "string" && data.trim()) {
      v = data.trim();
    }
  } catch (e) {
    console.warn(JSON.stringify({ evt: "anthropic_key_read_threw", err: e instanceof Error ? e.message : String(e) }));
  }
  cached = { v, exp: Date.now() + (v ? POS_TTL_MS : NEG_TTL_MS) };
  return v;
}

/** The workspace Anthropic key, or throws AnthropicKeyMissingError (one clear error). */
export async function resolveAnthropicKey(): Promise<string> {
  const v = await readAnthropicKey();
  if (!v) throw new AnthropicKeyMissingError();
  return v;
}

// Success reports are throttled per server instance; 401s are always reported, and
// the first success after a 401 seen here is always reported.
const SUCCESS_REPORT_INTERVAL_MS = 5 * 60_000;
let lastSuccessReportAt = 0;
let sawFailure = false;

export function shouldReportSuccess(now: number): boolean {
  return sawFailure || now - lastSuccessReportAt >= SUCCESS_REPORT_INTERVAL_MS;
}

/**
 * ok=false for an Anthropic 401 (raises ONE deduped Cockpit notification linking to
 * Settings > Integrations), ok=true for a success (clears it). Never throws.
 * `force` skips the success throttle (used right after a key is saved and tested).
 */
export async function reportAnthropicAuth(
  ok: boolean,
  source: string,
  status?: number,
  opts: { force?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  if (!ok) sawFailure = true;
  if (ok && !opts.force && !shouldReportSuccess(now)) return;
  try {
    const svc = createServiceRoleClient();
    const { error } = await svc.rpc("anthropic_key_auth_report", {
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

/**
 * A fetch for calls to api.anthropic.com that reports the auth outcome. Pass it to
 * `createAnthropic({ fetch })` or use it in place of `fetch` for a direct call.
 */
export function anthropicFetch(source: string): typeof fetch {
  return async (input, init) => {
    const res = await fetch(input, init);
    if (res.status === 401) await reportAnthropicAuth(false, source, 401);
    else if (res.ok) await reportAnthropicAuth(true, source);
    return res;
  };
}

export type AnthropicKeyTest =
  | { verdict: "ok"; status: number }
  | { verdict: "invalid"; status: number }
  | { verdict: "untestable"; status: number | null; reason: string };

/**
 * Test-on-save: one cheap authenticated call (GET /v1/models?limit=1) with the
 * candidate key. 200 → ok; 401/403 → invalid (refuse the save, keep the old key);
 * a network error, timeout, 429 or 5xx → untestable (do not overwrite silently).
 * The key is sent only in the x-api-key header and is never logged or returned.
 */
export async function testAnthropicKey(
  key: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<AnthropicKeyTest> {
  const f = opts.fetchImpl ?? fetch;
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await f(ANTHROPIC_MODELS_URL, {
      method: "GET",
      signal: ac.signal,
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION },
      cache: "no-store",
    });
    if (res.ok) return { verdict: "ok", status: res.status };
    if (res.status === 401 || res.status === 403) return { verdict: "invalid", status: res.status };
    return { verdict: "untestable", status: res.status, reason: `Anthropic returned ${res.status}` };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { verdict: "untestable", status: null, reason: aborted ? "timed out" : "network error" };
  } finally {
    clearTimeout(to);
  }
}
