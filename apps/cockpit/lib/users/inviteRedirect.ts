/**
 * Invite links must land on the Cockpit app. GoTrue uses Site URL
 * (the API host) when `redirectTo` is missing or not allowlisted.
 *
 * Order: COCKPIT_APP_URL, NEXT_PUBLIC_SITE_URL, APP_URL, then
 * VERCEL_PROJECT_PRODUCTION_URL (production only), VERCEL_BRANCH_URL,
 * VERCEL_URL, then the request origin. https is required except loopback.
 * The request origin is used only when its host is
 * your-cockpit-*-your-team.vercel.app,
 * or listed in COCKPIT_ALLOWED_HOSTS. The forwarded protocol header is ignored.
 * An API host (example.com, *.supabase.co, NEXT_PUBLIC_SUPABASE_URL)
 * is skipped, never used as the redirect. Loopback is only when nothing
 * else is set and this is not a Vercel/production process.
 *
 * the operator sets COCKPIT_APP_URL to the Cockpit origin (no path) on each Vercel
 * environment. It is not set today.
 */

export type InviteRedirectEnv = {
  COCKPIT_APP_URL?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  APP_URL?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  VERCEL_ENV?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
  VERCEL_BRANCH_URL?: string;
  VERCEL_URL?: string;
  NODE_ENV?: string;
  COCKPIT_ALLOWED_HOSTS?: string;
  requestOrigin?: string;
};

const COCKPIT_VERCEL_HOST =
  /^(?:your-cockpit-[a-z0-9-]+-your-team)\.vercel\.app$/i;

const API_HOSTS = new Set(["example.com"]);

function blank(value: string | undefined): boolean {
  return !value || !value.trim();
}

function supabaseHost(raw: string | undefined): string | null {
  if (blank(raw)) return null;
  try {
    return new URL(raw!.trim()).host;
  } catch {
    return null;
  }
}

function isApiHost(host: string, env: InviteRedirectEnv): boolean {
  const normalized = host.toLowerCase();
  if (API_HOSTS.has(normalized)) return true;
  if (normalized.endsWith(".supabase.co")) return true;
  const configured = supabaseHost(env.NEXT_PUBLIC_SUPABASE_URL);
  return configured !== null && configured.toLowerCase() === normalized;
}

function isLoopbackHost(host: string): boolean {
  const name = host.split(":")[0].replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

function hostOnAllowList(hostname: string, env: InviteRedirectEnv): boolean {
  const host = hostname.split(":")[0].toLowerCase();
  if (COCKPIT_VERCEL_HOST.test(host)) return true;
  const extra = (env.COCKPIT_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return extra.includes(host);
}

function requestOriginAllowed(raw: string, env: InviteRedirectEnv): boolean {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return hostOnAllowList(url.hostname, env);
  } catch {
    return false;
  }
}

function candidates(env: InviteRedirectEnv): string[] {
  const list: string[] = [];
  const push = (value: string | undefined) => {
    if (!blank(value)) list.push(value!.trim());
  };
  push(env.COCKPIT_APP_URL);
  push(env.NEXT_PUBLIC_SITE_URL);
  push(env.APP_URL);
  if (env.VERCEL_ENV === "production") push(env.VERCEL_PROJECT_PRODUCTION_URL);
  push(env.VERCEL_BRANCH_URL);
  push(env.VERCEL_URL);
  if (!blank(env.requestOrigin) && requestOriginAllowed(env.requestOrigin!, env)) {
    push(env.requestOrigin);
  }
  if (!list.length && blank(env.VERCEL_ENV) && env.NODE_ENV !== "production") {
    list.push("http://127.0.0.1:3000");
  }
  return list;
}

function loginUrl(raw: string, env: InviteRedirectEnv): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    if (!isLoopbackHost(url.hostname)) return null;
  } else if (url.protocol !== "https:") {
    return null;
  }
  if (url.username || url.password) return null;
  if (isApiHost(url.host, env)) return null;
  return `${url.origin}/login`;
}

/** Absolute Cockpit `/login` URL passed to `inviteUserByEmail({ redirectTo })`. */
export function cockpitInviteRedirect(env: InviteRedirectEnv = process.env): string {
  let saw = false;
  for (const raw of candidates(env)) {
    saw = true;
    const login = loginUrl(raw, env);
    if (login) return login;
  }
  throw new Error(
    saw
      ? "Missing COCKPIT_APP_URL: set it to the Cockpit app origin, not the Supabase API host"
      : "Missing COCKPIT_APP_URL",
  );
}

function originFromRequest(request: Request, env: InviteRedirectEnv): string | undefined {
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "")
    .split(",")[0]
    .trim();
  if (!host || !hostOnAllowList(host, env)) return undefined;
  const proto = isLoopbackHost(host) ? "http" : "https";
  return `${proto}://${host}`;
}

/** Reads each env name explicitly so the server bundle keeps the Vercel vars. */
export function readInviteRedirectEnv(request?: Request): InviteRedirectEnv {
  return {
    COCKPIT_APP_URL: process.env.COCKPIT_APP_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    APP_URL: process.env.APP_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
    VERCEL_URL: process.env.VERCEL_URL,
    NODE_ENV: process.env.NODE_ENV,
    COCKPIT_ALLOWED_HOSTS: process.env.COCKPIT_ALLOWED_HOSTS,
    requestOrigin: request ? originFromRequest(request, {
      COCKPIT_ALLOWED_HOSTS: process.env.COCKPIT_ALLOWED_HOSTS,
    }) : undefined,
  };
}

export function cockpitInviteRedirectFor(request: Request): string {
  return cockpitInviteRedirect(readInviteRedirectEnv(request));
}
