// Auth gate for internal Edge endpoints (workers, ticks, publishers, dispatch).
//
// These functions are verify_jwt=false and act with the service role, so they
// must authenticate the caller themselves. Two machine credentials are accepted:
//
//   1. `Authorization: Bearer <service key>` — Edge-to-Edge and operator calls
//      (see serviceAuth.ts; constant-time, env must be non-empty).
//   2. `x-cron-secret: <edge_cron_secret>` — sent by util.invoke_edge_function for
//      every pg_cron / trigger / pgmq-drain call. Verified by the service-role-only
//      RPC public.edge_cron_secret_verify (migration 20261118170000); a positive
//      result is cached in module memory as a SHA-256 digest for a short TTL.
//
// Optionally (opt-in per endpoint) a signed-in admin user JWT, verified against
// GoTrue + user_profiles.is_admin.
//
// Fail closed: no env, no secret, RPC missing or erroring ⇒ 401.
//
// Import-free except serviceAuth.ts (also import-free) so the whole gate is
// unit-testable under plain Node (tests/edge-cron-auth.test.mjs).

import { bearerToken, isServiceToken, timingSafeEqualStr } from "./serviceAuth.ts";

export const CRON_SECRET_HEADER = "x-cron-secret";
const CRON_SECRET_MIN = 32;
const CRON_SECRET_MAX = 512;
const POSITIVE_TTL_MS = 5 * 60_000;
const VERIFY_TIMEOUT_MS = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CronAuthDeps = {
  env?: (name: string) => string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
};

export type CronAuthVia = "service" | "cron" | "admin";

export type CronAuthResult =
  | { ok: true; via: CronAuthVia; userId?: string }
  | { ok: false; res: Response };

function defaultEnv(name: string): string | undefined {
  // deno-lint-ignore no-explicit-any
  const d = (globalThis as any).Deno;
  try {
    return d?.env?.get?.(name) ?? undefined;
  } catch {
    return undefined;
  }
}

function resolve(deps?: CronAuthDeps) {
  return {
    env: deps?.env ?? defaultEnv,
    fetch: deps?.fetch ?? fetch,
    now: deps?.now ?? Date.now,
  };
}

function deny(error = "unauthorized", status = 401): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Digest of the last secret the DB confirmed. Never the secret itself.
let cached: { hash: string; exp: number } | null = null;

/** Test hook. */
export function _resetCronAuthCache(): void {
  cached = null;
}

function baseAndKey(env: (n: string) => string | undefined): { base: string; key: string } | null {
  const base = (env("SUPABASE_URL") ?? "").trim().replace(/\/$/, "");
  const key = (env("SUPABASE_SERVICE_ROLE_KEY") ?? env("SUPABASE_SECRET_KEY") ?? "").trim();
  if (!base || !key) return null;
  return { base, key };
}

/** True iff `secret` is the current edge_cron_secret. Never throws. */
export async function verifyCronSecret(secret: string, deps?: CronAuthDeps): Promise<boolean> {
  const d = resolve(deps);
  if (typeof secret !== "string") return false;
  if (secret.length < CRON_SECRET_MIN || secret.length > CRON_SECRET_MAX) return false;

  let hash: string;
  try {
    hash = await sha256Hex(secret);
  } catch {
    return false;
  }
  if (cached && cached.exp > d.now()) {
    if (timingSafeEqualStr(hash, cached.hash)) return true;
    // A different value: fall through and ask the DB (covers rotation).
  }

  const cfg = baseAndKey(d.env);
  if (!cfg) return false;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), VERIFY_TIMEOUT_MS);
  try {
    const res = await d.fetch(`${cfg.base}/rest/v1/rpc/edge_cron_secret_verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
      },
      body: JSON.stringify({ p_secret: secret }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      console.error(JSON.stringify({ evt: "cron_auth_verify_http", status: res.status }));
      return false;
    }
    const out: unknown = await res.json();
    if (out !== true) return false; // strictly the JSON literal true
    cached = { hash, exp: d.now() + POSITIVE_TTL_MS };
    return true;
  } catch (e) {
    console.error(JSON.stringify({
      evt: "cron_auth_verify_fail",
      error: e instanceof Error ? e.message : String(e),
    }));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Machine callers only: service bearer or DB cron secret. */
export async function requireCronOrService(
  req: Request,
  deps?: CronAuthDeps,
): Promise<CronAuthResult> {
  const d = resolve(deps);
  if (isServiceToken(bearerToken(req), d.env)) return { ok: true, via: "service" };
  const secret = (req.headers.get(CRON_SECRET_HEADER) ?? "").trim();
  if (secret && await verifyCronSecret(secret, deps)) return { ok: true, via: "cron" };
  return { ok: false, res: deny() };
}

/**
 * Verify a user JWT with GoTrue (signature + expiry checked server-side) and
 * require user_profiles.is_admin. Never throws; null on any failure.
 */
export async function verifyAdminUser(
  req: Request,
  deps?: CronAuthDeps,
): Promise<{ userId: string } | null> {
  const d = resolve(deps);
  const token = bearerToken(req);
  // A JWT has three dot-separated segments; skip the network for anything else.
  if (!token || token.split(".").length !== 3) return null;
  const cfg = baseAndKey(d.env);
  if (!cfg) return null;
  const anon = (d.env("SUPABASE_ANON_KEY") ?? d.env("SUPABASE_PUBLISHABLE_KEY") ?? cfg.key).trim();

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), VERIFY_TIMEOUT_MS);
  try {
    const ures = await d.fetch(`${cfg.base}/auth/v1/user`, {
      headers: { apikey: anon, Authorization: `Bearer ${token}` },
      signal: ctl.signal,
    });
    if (!ures.ok) return null;
    const user = await ures.json() as { id?: unknown };
    const userId = typeof user?.id === "string" ? user.id : "";
    if (!UUID_RE.test(userId)) return null;

    const pres = await d.fetch(
      `${cfg.base}/rest/v1/user_profiles?select=is_admin&user_id=eq.${userId}&limit=1`,
      {
        headers: { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` },
        signal: ctl.signal,
      },
    );
    if (!pres.ok) return null;
    const rows = await pres.json() as Array<{ is_admin?: unknown }>;
    if (!Array.isArray(rows) || rows[0]?.is_admin !== true) return null;
    return { userId };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Machine callers, or a signed-in admin (manual runs from Cockpit / an operator). */
export async function requireCronServiceOrAdmin(
  req: Request,
  deps?: CronAuthDeps,
): Promise<CronAuthResult> {
  const machine = await requireCronOrService(req, deps);
  if (machine.ok) return machine;
  const admin = await verifyAdminUser(req, deps);
  if (admin) return { ok: true, via: "admin", userId: admin.userId };
  return { ok: false, res: deny() };
}
