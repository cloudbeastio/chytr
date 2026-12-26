/**
 * userAuth — shared helpers for edge functions that accept a Supabase USER JWT
 * and then act with the service role on that user's behalf.
 *
 * Two gaps this closes (security review 2026-11-18, findings H3 / H8):
 *
 *  1. OAuth-client tokens are not first-party sessions. The Supabase OAuth 2.1
 *     server (the MCP connector flow — `(internal agent config)`)
 *     issues ordinary user JWTs that `auth.getUser()` accepts exactly like a
 *     Cockpit session. The read-only scope floor for those tokens is enforced
 *     ONLY inside the `mcp` function, so any other endpoint that merely checks
 *     "is this a valid user JWT" hands an OAuth client the user's full session.
 *     OAuth-issued access tokens carry a `client_id` claim; first-party
 *     sessions (password / OTP / magic link / refresh) do not — the same
 *     discriminator the documented RLS pattern uses
 *     (`(auth.jwt() ->> 'client_id') IS NULL`). `isOAuthClientToken` reads it.
 *
 *  2. "Valid user" is not "admin". `userIsAdmin` asks the canonical DB
 *     predicate (`public.is_admin_for` → `_user_holds_admin`: workspace
 *     owner/admin, or the active `admin` permission set) and fails closed.
 *
 * IMPORTANT: `decodeJwtPayload` does NOT verify the signature. Only call the
 * claim helpers on a token that `auth.getUser(token)` (or `/auth/v1/user`) has
 * already accepted — they classify a verified token, they never authenticate.
 *
 * Pure module: no Deno globals, no remote imports — importable from the node
 * test harness (tests/user-auth-helper.test.mjs).
 */

function b64urlToBytes(s: string): Uint8Array | null {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Bearer token from an Authorization header value ("" when absent). */
export function bearerFromHeader(header: string | null | undefined): string {
  return (header ?? "").replace(/^\s*bearer\s+/i, "").trim();
}

/**
 * Decode (NOT verify) a JWT payload. Returns null for anything that is not a
 * three-part JWT with a JSON-object payload.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return null;
  const bytes = b64urlToBytes(parts[1]);
  if (!bytes) return null;
  try {
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    return obj && typeof obj === "object" && !Array.isArray(obj)
      ? obj as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/**
 * The OAuth `client_id` claim of an (already verified) user JWT, or null for a
 * first-party session. Any non-empty value counts — including a non-string one,
 * so a malformed claim cannot be used to slip past the check.
 */
export function oauthClientIdFromToken(token: string): string | null {
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  const v = payload["client_id"];
  if (v === undefined || v === null || v === "") return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

/**
 * True when the (already verified) token was issued to an OAuth client rather
 * than a first-party session. Also true — fail closed — when the token passed
 * verification but its payload cannot be decoded, since it then cannot be
 * shown to be first-party.
 */
export function isOAuthClientToken(token: string): boolean {
  const payload = decodeJwtPayload(token);
  if (!payload) return true;
  return oauthClientIdFromToken(token) !== null;
}

/** Error body every first-party-only endpoint returns for an OAuth-client token (HTTP 403). */
export const OAUTH_CLIENT_TOKEN_REJECTED = {
  error: "oauth_client_token_not_allowed",
  detail:
    "This endpoint accepts first-party sessions only. OAuth-client (MCP connector) tokens must use the mcp endpoint.",
} as const;

/** Constant-time string equality (length leak only). Empty strings never match. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Minimal structural type for the one service-client call this module makes. */
type RpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

/**
 * Is `userId` a workspace owner/admin? Call with a SERVICE-ROLE client and a
 * user id that came out of `auth.getUser` — never one supplied by the caller.
 * Fails closed: an RPC error, a throw, or anything but a literal `true` is "no".
 */
export async function userIsAdmin(svc: RpcClient, userId: string): Promise<boolean> {
  if (!userId) return false;
  try {
    const { data, error } = await svc.rpc("is_admin_for", { p_actor: userId });
    if (error) return false;
    return data === true;
  } catch {
    return false;
  }
}
