// Service-role request check for internal Edge endpoints (verify_jwt = false).
//
// The ONLY accepted credential is a bearer that equals the platform-injected
// service key (SUPABASE_SERVICE_ROLE_KEY, or SUPABASE_SECRET_KEY when the project
// uses the sb_secret_* format), compared in constant time.
//
// Removed 2026-11-18 (finding H1): the old "any JWT whose payload says
// role=service_role" branch. Nothing verifies a signature on a verify_jwt=false
// endpoint, so that branch accepted a hand-written, unsigned token.
//
// Import-free on purpose so it can be unit-tested under plain Node.

type EnvGet = (name: string) => string | undefined;

function defaultEnv(name: string): string | undefined {
  // deno-lint-ignore no-explicit-any
  const d = (globalThis as any).Deno;
  try {
    return d?.env?.get?.(name) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Constant-time string equality (length leak only). Empty never matches. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length === 0 || b.length === 0) return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  // Fold the length difference into the accumulator, then walk the longer one so
  // the loop count does not depend on where the first mismatch is.
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) {
    diff |= (ab[i % ab.length] ?? 0) ^ (bb[i % bb.length] ?? 0);
  }
  return diff === 0;
}

export function bearerToken(req: Request): string {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^\s*Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() ?? "";
}

/** Service keys this deployment accepts (non-empty only). */
export function serviceKeys(env: EnvGet = defaultEnv): string[] {
  const out: string[] = [];
  for (const name of ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"]) {
    const v = (env(name) ?? "").trim();
    if (v.length > 0 && !out.includes(v)) out.push(v);
  }
  return out;
}

export function isServiceToken(token: string, env: EnvGet = defaultEnv): boolean {
  if (!token) return false;
  let ok = false;
  for (const k of serviceKeys(env)) {
    // No early exit: every configured key is compared.
    if (timingSafeEqualStr(token, k)) ok = true;
  }
  return ok;
}

export function isServiceRequest(req: Request, env: EnvGet = defaultEnv): boolean {
  return isServiceToken(bearerToken(req), env);
}
