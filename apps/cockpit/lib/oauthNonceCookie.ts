/**
 * T####### / M8 — the browser half of oauth-integrations state binding. The connect
 * route sets the edge-minted nonce as an HttpOnly cookie scoped to the callback route;
 * the callback route reads it, clears it, and forwards it to op=complete. Pure so
 * tests/oauth-state-binding.test.mjs can cover it.
 *
 * SameSite=Lax (not Strict): the callback arrives as a cross-site top-level GET
 * redirect from the provider, which Lax cookies survive and Strict would not.
 */
export const OAUTH_NONCE_COOKIE = "cb_oauth_nonce";
export const OAUTH_CALLBACK_PATH = "/cockpit/api/integrations/callback";
const MAX_AGE_SEC = 600; // == edge STATE_TTL_MS

const NONCE_RE = /^[A-Za-z0-9_-]{43}$/;

export function isWellFormedNonce(n: unknown): n is string {
  return typeof n === "string" && NONCE_RE.test(n);
}

function attrs(secure: boolean, maxAge: number): string {
  return `Path=${OAUTH_CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function nonceCookieHeader(nonce: string, secure: boolean): string {
  if (!isWellFormedNonce(nonce)) throw new Error("malformed state nonce");
  return `${OAUTH_NONCE_COOKIE}=${nonce}; ${attrs(secure, MAX_AGE_SEC)}`;
}

export function clearNonceCookieHeader(secure: boolean): string {
  return `${OAUTH_NONCE_COOKIE}=; ${attrs(secure, 0)}`;
}

export function readNonceCookie(cookieHeader: string | null | undefined): string | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === OAUTH_NONCE_COOKIE) {
      const v = part.slice(i + 1).trim();
      return isWellFormedNonce(v) ? v : null;
    }
  }
  return null;
}

/** Secure everywhere except plain-http localhost dev. */
export function isSecureRequest(url: string, forwardedProto?: string | null): boolean {
  const proto = (forwardedProto || new URL(url).protocol.replace(":", "")).toLowerCase();
  return proto === "https";
}
