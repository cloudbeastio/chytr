/**
 * T####### / security review M8 — bind oauth-integrations state to one browser
 * session and make it single-use. Pure + dependency-injected so
 * tests/oauth-state-binding.test.mjs can run it under node without Deno or a DB.
 *
 * Flow:
 *   1. start    — `newStateNonce()`; sha256 stored server-side (oauth_state_nonces);
 *                 raw nonce goes into the HMAC-signed state AND back to Cockpit, which
 *                 sets it as an HttpOnly cookie on its own origin.
 *   2. callback — provider GET hits the edge fn; it exchanges NOTHING and bounces to
 *                 `cockpitCallbackUrl(rt)` with code/state.
 *   3. complete — Cockpit forwards {code, state, nonce-from-cookie} with the user's JWT.
 *                 `checkBinding` (cookie == state nonce, JWT user == state user), then
 *                 `consumeNonce` (atomic, single-use) BEFORE any token exchange.
 */

export const OAUTH_CALLBACK_PATH = "/cockpit/api/integrations/callback";

export type BindablePayload = { u: string; p: string; n?: string };

export type BindingError =
  | "legacy_state" // state minted before nonces existed (or by a non-Cockpit caller)
  | "no_browser_binding" // no nonce cookie came back with the callback
  | "browser_mismatch" // cookie nonce != state nonce (state opened in another browser)
  | "session_mismatch"; // signed-in user != the user who started the flow

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes, base64url (43 chars). */
export function newStateNonce(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return b64url(b);
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let c = 0;
  for (let i = 0; i < a.length; i++) c |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return c === 0;
}

/** Null when the (already HMAC-verified) state is bound to this browser + session. */
export function checkBinding(
  payload: BindablePayload,
  cookieNonce: string | null | undefined,
  sessionUserId: string,
): BindingError | null {
  if (!payload.n) return "legacy_state";
  if (!cookieNonce) return "no_browser_binding";
  if (!constantTimeEqual(cookieNonce, payload.n)) return "browser_mismatch";
  if (payload.u !== sessionUserId) return "session_mismatch";
  return null;
}

/** Consume the nonce exactly once. `rpc` is the service-role supabase rpc. False = replay/expired/unknown. */
export async function consumeNonce(
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
  nonce: string,
  userId: string,
  provider: string,
): Promise<boolean> {
  const { data, error } = await rpc("oauth_state_nonce_consume", {
    p_nonce_sha256: await sha256Hex(nonce),
    p_user_id: userId,
    p_provider: provider,
  });
  return !error && data === true;
}

/** Where the provider callback bounces to: Cockpit's own origin, fixed path. */
export function cockpitCallbackUrl(returnTo: string): string {
  return new URL(returnTo).origin + OAUTH_CALLBACK_PATH;
}

/** Origin of `raw` when it is an http address on this machine, else null. */
export function loopbackOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost") ? u.origin : null;
  } catch {
    return null;
  }
}
