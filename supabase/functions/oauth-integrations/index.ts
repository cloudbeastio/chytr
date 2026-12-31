import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { jsonResponse, preflight } from "../_shared/cors.ts";
import { isOAuthClientToken, OAUTH_CLIENT_TOKEN_REJECTED } from "../_shared/userAuth.ts";
import {
  exchangeGithubCode,
  fetchGithubUser,
  GITHUB_AUTH,
  githubDefaultScopes,
  loadGithubAppCredsFromEnv,
  refreshGithubAccessToken,
  revokeGithubGrant,
  scopesFromTokenResponse,
} from "../_shared/githubOAuth.ts";
import { GOOGLE_AUTH, GOOGLE_REVOKE, GOOGLE_TOKEN, GOOGLE_USERINFO } from "../_shared/googleApi.ts";
import { X_AUTH, X_REVOKE, X_TOKEN, X_USERS_ME } from "../_shared/xApi.ts";
import { _clearIntegrationSecretCache, deployConfig, getIntegrationSecret, loadAppCredsResolverFirst } from "../_shared/integrationSecret.ts";
import {
  checkBinding,
  cockpitCallbackUrl,
  consumeNonce,
  loopbackOrigin,
  newStateNonce,
  sha256Hex,
} from "../_shared/oauthStateBinding.ts";

// =============================================================
// Provider-agnostic OAuth onramp.
//   - google: standard auth-code, refresh token from token endpoint
//   - x:      OAuth 2.0 + PKCE, refresh token rotates on every use
//   - github: standard auth-code (classic OAuth App)
// State payload carries provider id (`p`) and X PKCE verifier (`cv`).
//
// M8 (T#######): state is bound to ONE browser session and is single-use.
//   start    -> random nonce `n` in the signed state + sha256 in oauth_state_nonces;
//               nonce returned to Cockpit, which sets it as an HttpOnly cookie.
//   callback -> provider GET exchanges NOTHING; bounces to Cockpit's callback route.
//   complete -> Cockpit POSTs {code, state, nonce(cookie)} with the user's JWT; we check
//               cookie == state nonce and JWT user == state user, consume the nonce
//               atomically, and only then exchange the code. See _shared/oauthStateBinding.ts.
// =============================================================

const EXCHANGE_TIMEOUT_MS = 20_000;
const STATE_TTL_MS = 10 * 60 * 1000;
const INTEGRATION_FN_PATH = "/functions/v1/oauth-integrations";

type ProviderId = "google" | "x" | "github";

const GOOGLE_DEFAULT_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
].join(" ");

const X_DEFAULT_SCOPES = [
  "tweet.read",
  "tweet.write",
  "users.read",
  "bookmark.read", // x_bookmarks
  "like.read", // x_liked_tweets
  "offline.access",
  "media.write",
].join(" ");

type StatePayload = {
  u: string;
  exp: number;
  p: ProviderId;
  l?: string;
  cv?: string; // PKCE verifier (X)
  /** Optional post-OAuth UI return (Cockpit Next, etc). Allowed origins only. */
  rt?: string;
  /** M8: single-use browser-binding nonce (raw; sha256 stored in oauth_state_nonces). */
  n?: string;
  /** The redirect address sent to the provider. The code exchange has to repeat it exactly. */
  ru?: string;
};

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function userClient(bearer: string) {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !key) throw new Error("missing SUPABASE_URL or SUPABASE_ANON_KEY");
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${bearer}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

function b64urlEncode(data: string): string {
  return btoa(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlEncodeBytes(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecodeString(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

/**
 * The address the provider sends the browser back to; it has to be registered with the provider exactly.
 * On a local stack SUPABASE_URL is the API's name inside Docker, which no browser can open, so the app
 * passes the address it uses. That is accepted only for a loopback host, and only on such a stack.
 */
function redirectUri(apiUrl?: unknown): string {
  const fixed = (Deno.env.get("OAUTH_INTEGRATIONS_REDIRECT_URI") ?? "").trim();
  if (fixed) return fixed;
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  if (!base) throw new Error("missing SUPABASE_URL");
  return ((base.startsWith("http:") && loopbackOrigin(apiUrl)) || base) + INTEGRATION_FN_PATH;
}

/** Resolve an integration secret (workspace Vault -> legacy -> env) via the service client. */
function resolveSecret(integration: string, slot: string): Promise<string | null> {
  return getIntegrationSecret(serviceClient(), integration, slot);
}

function authPagesUrl(params: Record<string, string>): string {
  const rUri = (Deno.env.get("OAUTH_INTEGRATIONS_REDIRECT_URI") ?? "").trim();
  const base = rUri
    ? new URL(rUri).origin
    : (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const p = new URL(base + "/functions/v1/auth-pages");
  p.searchParams.set("page", "account");
  p.searchParams.set("tab", "integrations");
  for (const [k, v] of Object.entries(params)) {
    if (k === "page" || k === "tab") continue;
    p.searchParams.set(k, v);
  }
  return p.toString();
}

/** Origins allowed for OAuth success/error return_to (Cockpit Next). */
function allowedReturnOrigins(): string[] {
  const raw = (Deno.env.get("OAUTH_UI_RETURN_ORIGINS") ?? "").trim();
  const fromEnv = raw
    ? raw.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const defaults = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    deployConfig("COCKPIT_ORIGIN", "https://cockpit.example.com"),
  ];
  return [...new Set([...defaults, ...fromEnv])];
}

function sanitizeReturnTo(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    if (!allowedReturnOrigins().includes(u.origin)) return undefined;
    // Keep path + query; drop hash
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return undefined;
  }
}

function finishRedirect(
  params: Record<string, string>,
  returnTo?: string,
): Response {
  let location: string;
  if (returnTo) {
    const u = new URL(returnTo);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    location = u.toString();
  } else {
    location = authPagesUrl(params);
  }
  return new Response(null, {
    status: 302,
    headers: { Location: location },
  });
}

async function hmacSha256B64Url(secret: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return b64urlEncodeBytes(new Uint8Array(sig));
}

async function signState(payload: StatePayload): Promise<string> {
  const secret = await resolveSecret("integrations", "oauth_state_secret");
  if (!secret || secret.length < 16) {
    throw new Error("missing INTEGRATIONS_OAUTH_STATE_SECRET (min 16 chars)");
  }
  const pB = b64urlEncode(JSON.stringify(payload));
  const mac = await hmacSha256B64Url(secret, pB);
  return `${pB}.${mac}`;
}

async function verifyState(state: string | null): Promise<StatePayload> {
  if (!state) throw new Error("missing state");
  const parts = state.split(".");
  if (parts.length !== 2) throw new Error("invalid state");
  const [pB, macB] = parts;
  if (!pB || !macB) throw new Error("invalid state");
  const secret = await resolveSecret("integrations", "oauth_state_secret");
  if (!secret) throw new Error("missing state secret");
  const expected = await hmacSha256B64Url(secret, pB);
  if (expected.length !== macB.length) throw new Error("invalid state");
  if (!timingSafeEqual(expected, macB)) throw new Error("invalid state");
  const p = JSON.parse(b64urlDecodeString(pB)) as StatePayload;
  if (typeof p.exp === "number" && Date.now() > p.exp) throw new Error("state expired");
  if (!p.u) throw new Error("invalid state");
  if (p.p !== "google" && p.p !== "x" && p.p !== "github") throw new Error("invalid provider");
  return p;
}

function isProviderId(v: string): v is ProviderId {
  return v === "google" || v === "x" || v === "github";
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let c = 0;
  for (let i = 0; i < a.length; i++) c |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return c === 0;
}

function parseIdTokenEmail(idToken: string): string {
  const parts = idToken.split(".");
  if (parts.length < 2) return "";
  try {
    const o = JSON.parse(b64urlDecodeString(parts[1]!)) as { email?: string };
    return (o.email && String(o.email)) || "";
  } catch {
    return "";
  }
}

// PKCE helpers
function genVerifier(): string {
  const bytes = new Uint8Array(64);
  crypto.getRandomValues(bytes);
  return b64urlEncodeBytes(bytes);
}

async function challenge(verifier: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64urlEncodeBytes(new Uint8Array(buf));
}

// Pull provider OAuth app credentials. Google still uses env (legacy);
// X app creds: integration resolver (Vault) first, legacy provider_app_secrets only as fallback.
async function loadProviderApp(
  provider: ProviderId,
): Promise<{ client_id: string; client_secret: string }> {
  // A person is signing in, often seconds after saving or replacing a key. Read what is stored now.
  _clearIntegrationSecretCache();
  if (provider === "google") {
    const cid = ((await resolveSecret("google", "client_id")) ?? "").trim();
    const cs = ((await resolveSecret("google", "client_secret")) ?? "").trim();
    if (!cid || !cs) throw new Error("server_misconfig_google_client");
    return { client_id: cid, client_secret: cs };
  }
  if (provider === "github") {
    return loadGithubAppCredsFromEnv();
  }
  // x: integration resolver first; legacy provider_app_secrets only as fallback.
  const c = await loadAppCredsResolverFirst(serviceClient(), "x", "x");
  if (!c) throw new Error("server_misconfig_x_client");
  return c;
}

function defaultScopes(provider: ProviderId): string {
  switch (provider) {
    case "google":
      return Deno.env.get("GOOGLE_OAUTH_SCOPES") ?? GOOGLE_DEFAULT_SCOPES;
    case "x":
      return Deno.env.get("X_OAUTH_SCOPES") ?? X_DEFAULT_SCOPES;
    case "github":
      return githubDefaultScopes();
    default: {
      const _exhaustive: never = provider;
      return _exhaustive;
    }
  }
}

// -------------------- start --------------------

async function handleStart(req: Request, preBody?: Record<string, unknown>): Promise<Response> {
  try {
    const jw = bearer(req);
    if (!jw) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
    const sbu = userClient(jw);
    const { data: { user }, error: ue } = await sbu.auth.getUser();
    if (ue || !user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });
    // H8: OAuth-client (MCP connector) tokens are not first-party sessions — see ../_shared/userAuth.ts.
    if (isOAuthClientToken(jw)) return jsonResponse(OAUTH_CLIENT_TOKEN_REJECTED, req, { status: 403 });

    const b = preBody ?? (await req.json().catch(() => ({})) as Record<string, unknown>);
    const providerRaw = String(b["provider"] ?? "google").toLowerCase();
    if (!isProviderId(providerRaw)) {
      return jsonResponse({ error: "invalid_provider" }, req, { status: 400 });
    }
    const provider = providerRaw;
    const label = b.label != null && String(b.label).trim() !== ""
      ? String(b.label).trim()
      : undefined;
    const scopes = typeof b.scopes === "string" && b.scopes.trim() !== ""
      ? String(b.scopes)
      : defaultScopes(provider);
    const returnTo = sanitizeReturnTo(b["return_to"] ?? b["returnTo"]);
    // M8: the callback must land on an allow-listed Cockpit origin that can hold the
    // browser-binding cookie. No return_to -> no flow (legacy auth-pages connect retired).
    if (!returnTo) {
      return jsonResponse({ error: "return_to_required" }, req, { status: 400 });
    }

    const app = await loadProviderApp(provider);

    const verifier = provider === "x" ? genVerifier() : undefined;

    const exp = Date.now() + STATE_TTL_MS;
    const nonce = newStateNonce();
    const svc = serviceClient();
    // Best-effort sweep of long-dead rows, then record this nonce (hash only).
    await svc.from("oauth_state_nonces").delete().lt("expires_at", new Date(Date.now() - 86_400_000).toISOString());
    const { error: ne } = await svc.from("oauth_state_nonces").insert({
      nonce_sha256: await sha256Hex(nonce),
      user_id: user.id,
      provider,
      expires_at: new Date(exp).toISOString(),
    });
    if (ne) {
      console.error("[oauth-integrations] nonce insert", (ne as { message?: string }).message ?? ne);
      return jsonResponse({ error: "state_store_failed" }, req, { status: 500 });
    }

    const rUri = redirectUri(b["api_url"]);
    const payload: StatePayload = {
      ru: rUri,
      u: user.id,
      p: provider,
      exp,
      l: label,
      cv: verifier,
      rt: returnTo,
      n: nonce,
    };
    const st = await signState(payload);

    if (provider === "google") {
      const params = new URLSearchParams({
        client_id: app.client_id,
        redirect_uri: rUri,
        response_type: "code",
        scope: scopes,
        access_type: "offline",
        include_granted_scopes: "true",
        prompt: "consent",
        state: st,
      });
      return jsonResponse({ authorize_url: `${GOOGLE_AUTH}?${params.toString()}`, state_nonce: nonce }, req);
    }

    if (provider === "github") {
      const params = new URLSearchParams({
        client_id: app.client_id,
        redirect_uri: rUri,
        response_type: "code",
        scope: scopes,
        state: st,
      });
      return jsonResponse({ authorize_url: `${GITHUB_AUTH}?${params.toString()}`, state_nonce: nonce }, req);
    }

    // x
    const cc = await challenge(verifier!);
    const params = new URLSearchParams({
      response_type: "code",
      client_id: app.client_id,
      redirect_uri: rUri,
      scope: scopes,
      state: st,
      code_challenge: cc,
      code_challenge_method: "S256",
    });
    return jsonResponse({ authorize_url: `${X_AUTH}?${params.toString()}`, state_nonce: nonce }, req);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "start_error";
    console.error("[oauth-integrations] start", msg);
    return jsonResponse({ error: msg }, req, { status: 500 });
  }
}

/** op=info: the redirect address to register with a provider, for the Integrations screen. */
async function handleInfo(b: Record<string, unknown>, req: Request): Promise<Response> {
  const jw = bearer(req);
  if (!jw) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
  if (isOAuthClientToken(jw)) return jsonResponse(OAUTH_CLIENT_TOKEN_REJECTED, req, { status: 403 });
  const { data: { user }, error } = await userClient(jw).auth.getUser();
  if (error || !user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });
  return jsonResponse({ ok: true, redirect_uri: redirectUri(b["api_url"]) }, req);
}

// -------------------- callback --------------------

async function exchangeGoogle(
  code: string,
  app: { client_id: string; client_secret: string },
  rUri: string,
  signal: AbortSignal,
): Promise<Response> {
  const form = new URLSearchParams({
    code,
    client_id: app.client_id,
    client_secret: app.client_secret,
    redirect_uri: rUri,
    grant_type: "authorization_code",
  });
  return await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    signal,
  });
}

async function exchangeX(
  code: string,
  verifier: string,
  app: { client_id: string; client_secret: string },
  rUri: string,
  signal: AbortSignal,
): Promise<Response> {
  const form = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    client_id: app.client_id,
    redirect_uri: rUri,
    code_verifier: verifier,
  });
  const basic = btoa(`${app.client_id}:${app.client_secret}`);
  return await fetch(X_TOKEN, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": `Basic ${basic}`,
    },
    body: form,
    signal,
  });
}

/**
 * Provider redirect (GET ?code&state or ?error&state). M8: exchanges NOTHING here —
 * a top-level GET on this host cannot see Cockpit's browser-binding cookie. Verify the
 * signature (to trust `rt`), then bounce to Cockpit's callback route, which checks the
 * cookie and calls op=complete with the user's session.
 */
async function handleCallback(u: URL): Promise<Response> {
  let payload: StatePayload;
  try {
    payload = await verifyState(u.searchParams.get("state"));
  } catch (e) {
    console.error("[oauth-integrations] callback state", e instanceof Error ? e.message : e);
    return finishRedirect({ err: "bad" });
  }
  if (!payload.rt || !payload.n) return finishRedirect({ err: "legacy_state" }, payload.rt);
  const next = new URL(cockpitCallbackUrl(payload.rt));
  next.searchParams.set("state", u.searchParams.get("state")!);
  const code = u.searchParams.get("code");
  if (u.searchParams.get("error") || !code) next.searchParams.set("error", "oauth");
  else next.searchParams.set("code", code);
  return new Response(null, { status: 302, headers: { Location: next.toString() } });
}

type ExchangeResult = { ok: true } | { err: string };

/** Code -> tokens -> Vault store. Runs ONLY after checkBinding + consumeNonce passed. */
async function exchangeAndStore(
  payload: StatePayload,
  code: string,
  aborter: AbortController,
): Promise<ExchangeResult> {
  const provider = payload.p;
  const app = await loadProviderApp(provider);
  const rUri = payload.ru ?? redirectUri();

  let tokenJson: {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    scope?: string;
    expires_in?: number;
  };

  if (provider === "google") {
    const tr = await exchangeGoogle(code, app, rUri, aborter.signal);
    if (!tr.ok) {
      const ttxt = await tr.text();
      console.error("[oauth-integrations] token", provider, tr.status, ttxt.slice(0, 300));
      return { err: "token" };
    }
    tokenJson = await tr.json() as typeof tokenJson;
  } else if (provider === "x") {
    if (!payload.cv) {
      return { err: "pkce" };
    }
    const tr = await exchangeX(code, payload.cv, app, rUri, aborter.signal);
    if (!tr.ok) {
      const ttxt = await tr.text();
      console.error("[oauth-integrations] token", provider, tr.status, ttxt.slice(0, 300));
      return { err: "token" };
    }
    tokenJson = await tr.json() as typeof tokenJson;
  } else {
    try {
      tokenJson = await exchangeGithubCode(code, app, rUri, aborter.signal);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "github_exchange";
      console.error("[oauth-integrations] token", provider, msg);
      return { err: "token" };
    }
  }

  const svc = serviceClient();
  const scopeList = provider === "github"
    ? scopesFromTokenResponse(tokenJson.scope)
    : (tokenJson.scope ?? "").split(/\s+/).filter(Boolean);

  if (provider === "google") {
    const refresh = tokenJson.refresh_token;
    if (!refresh) {
      return { err: "noref" };
    }
    let email = tokenJson.id_token ? parseIdTokenEmail(tokenJson.id_token) : "";
    if (!email && tokenJson.access_token) {
      const uir = await fetch(GOOGLE_USERINFO, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: aborter.signal,
      });
      if (uir.ok) {
        const uj = await uir.json() as { email?: string };
        email = (uj.email && String(uj.email)) || "";
      }
    }
    if (!email) {
      return { err: "noemail" };
    }
    const { error: re } = await svc.rpc("integration_store_google_oauth", {
      p_user_id: payload.u,
      p_refresh_token: refresh,
      p_scopes: scopeList,
      p_account_email: email,
      p_label: payload.l ?? "",
      p_metadata: { scope: tokenJson.scope ?? "" },
    });
    if (re) {
      console.error("[oauth-integrations] store google", re);
      return { err: "db" };
    }
  } else if (provider === "x") {
    const refresh = tokenJson.refresh_token;
    if (!refresh) {
      return { err: "noref" };
    }
    // X: fetch handle + user id from /2/users/me
    let handle = "";
    let xUserId = "";
    let usersMeStatus = 0;
    let usersMeBody = "";
    if (tokenJson.access_token) {
      const ur = await fetch(X_USERS_ME, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: aborter.signal,
      });
      usersMeStatus = ur.status;
      usersMeBody = await ur.text();
      if (ur.ok) {
        try {
          const uj = JSON.parse(usersMeBody) as { data?: { id?: string; username?: string } };
          handle = (uj.data?.username ?? "").toLowerCase();
          xUserId = uj.data?.id ?? "";
        } catch (pe) {
          console.error("[oauth-integrations] x users/me parse", pe, usersMeBody.slice(0, 200));
        }
      } else {
        console.error("[oauth-integrations] x users/me", ur.status, usersMeBody.slice(0, 200));
      }
    } else {
      console.error("[oauth-integrations] x no access_token in token response");
    }
    if (!handle || !xUserId) {
      const diag = `nohandle:s${usersMeStatus}:scope=${encodeURIComponent((tokenJson.scope ?? "").slice(0, 60))}:body=${encodeURIComponent(usersMeBody.slice(0, 80))}`;
      console.error("[oauth-integrations] nohandle diag", diag);
      return { err: diag.slice(0, 240) };
    }
    const { error: re } = await svc.rpc("integration_store_x_oauth", {
      p_user_id: payload.u,
      p_refresh_token: refresh,
      p_scopes: scopeList,
      p_handle: handle,
      p_x_user_id: xUserId,
      p_label: payload.l ?? "",
      p_metadata: { scope: tokenJson.scope ?? "" },
    });
    if (re) {
      console.error("[oauth-integrations] store x", re);
      return { err: "db" };
    }
  } else {
    const access = tokenJson.access_token;
    if (!access) {
      return { err: "noaccess" };
    }
    let ghUser: { id: number; login: string };
    try {
      ghUser = await fetchGithubUser(access, aborter.signal);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "github_user";
      console.error("[oauth-integrations] github users/me", msg);
      return { err: "nohandle" };
    }
    const refresh = tokenJson.refresh_token;
    const storeToken = refresh ?? access;
    const tokenKind = refresh ? "refresh" : "access";
    const { error: re } = await svc.rpc("integration_store_github_oauth", {
      p_user_id: payload.u,
      p_token: storeToken,
      p_scopes: scopeList,
      p_account_login: ghUser.login,
      p_label: payload.l ?? "",
      p_metadata: {
        github_user_id: String(ghUser.id),
        token_kind: tokenKind,
        scope: tokenJson.scope ?? "",
      },
    });
    if (re) {
      console.error("[oauth-integrations] store github", re);
      return { err: "db" };
    }
  }

  return { ok: true };
}

/**
 * op=complete (POST, user JWT) — called by Cockpit's callback route with the nonce it
 * read from its HttpOnly cookie. Rejects legacy, cross-browser, cross-session and
 * replayed state before any provider call.
 */
async function handleComplete(b: Record<string, unknown>, req: Request): Promise<Response> {
  const jw = bearer(req);
  if (!jw) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
  if (isOAuthClientToken(jw)) return jsonResponse(OAUTH_CLIENT_TOKEN_REJECTED, req, { status: 403 });
  const { data: { user }, error: ue } = await userClient(jw).auth.getUser();
  if (ue || !user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });

  const code = typeof b.code === "string" ? b.code : "";
  const nonce = typeof b.nonce === "string" ? b.nonce : "";
  if (!code) return jsonResponse({ error: "missing_code" }, req, { status: 400 });

  let payload: StatePayload;
  try {
    payload = await verifyState(typeof b.state === "string" ? b.state : null);
  } catch (e) {
    return jsonResponse({ error: e instanceof Error ? e.message : "invalid state" }, req, { status: 400 });
  }
  const bindErr = checkBinding(payload, nonce, user.id);
  if (bindErr) {
    console.error("[oauth-integrations] complete binding", bindErr);
    return jsonResponse({ error: bindErr }, req, { status: 403 });
  }
  const svc = serviceClient();
  const fresh = await consumeNonce((fn, args) => svc.rpc(fn, args), nonce, user.id, payload.p);
  if (!fresh) return jsonResponse({ error: "state_replayed" }, req, { status: 409 });

  const aborter = new AbortController();
  const to = setTimeout(() => aborter.abort(), EXCHANGE_TIMEOUT_MS);
  try {
    const r = await exchangeAndStore(payload, code, aborter);
    if ("err" in r) return jsonResponse({ error: r.err, provider: payload.p }, req, { status: 502 });
    return jsonResponse({ ok: true, provider: payload.p }, req);
  } catch (e) {
    console.error("[oauth-integrations] complete", e instanceof Error ? e.message : e);
    return jsonResponse({ error: "bad", provider: payload.p }, req, { status: 500 });
  } finally {
    clearTimeout(to);
  }
}

// -------------------- revoke --------------------

async function handleRevoke(
  preBody: Record<string, unknown>,
  req: Request,
): Promise<Response> {
  const jw = bearer(req);
  if (!jw) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
  const sbu = userClient(jw);
  const { data: { user }, error: ue } = await sbu.auth.getUser();
  if (ue || !user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });
  // H8: OAuth-client (MCP connector) tokens are not first-party sessions — see ../_shared/userAuth.ts.
  if (isOAuthClientToken(jw)) return jsonResponse(OAUTH_CLIENT_TOKEN_REJECTED, req, { status: 403 });

  const cid = typeof preBody["connection_id"] === "string"
    ? (preBody["connection_id"] as string).trim()
    : "";
  if (!cid) return jsonResponse({ error: "connection_id_required" }, req, { status: 400 });

  const { data: row, error: re } = await sbu
    .from("user_provider_connections")
    .select("id, provider, vault_secret_id")
    .eq("id", cid)
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .maybeSingle();
  if (re || !row) return jsonResponse({ error: "not_found" }, req, { status: 404 });

  const pro = row as { id: string; provider: string; vault_secret_id: string | null };
  if (!isProviderId(pro.provider)) {
    return jsonResponse({ error: "not_found" }, req, { status: 404 });
  }
  const provider = pro.provider;

  if (pro.vault_secret_id) {
    const svc = serviceClient();
    const aborter = new AbortController();
    const to = setTimeout(() => aborter.abort(), EXCHANGE_TIMEOUT_MS);
    try {
      if (provider === "google") {
        const { data: rtoken } = await svc.rpc("integration_get_google_refresh", {
          p_connection_id: cid,
        });
        if (typeof rtoken === "string" && rtoken.length > 0) {
          const rb = new URLSearchParams();
          rb.set("token", rtoken);
          const rr = await fetch(GOOGLE_REVOKE, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: rb,
            signal: aborter.signal,
          });
          if (!rr.ok) {
            const txt = await rr.text();
            console.error("[oauth-integrations] google revoke", rr.status, txt.slice(0, 200));
          }
        }
      } else if (provider === "x") {
        const { data: rtoken } = await svc.rpc("integration_get_x_refresh", {
          p_connection_id: cid,
        });
        if (typeof rtoken === "string" && rtoken.length > 0) {
          const app = await loadProviderApp("x").catch(() => null);
          if (app) {
            const basic = btoa(`${app.client_id}:${app.client_secret}`);
            const rb = new URLSearchParams();
            rb.set("token", rtoken);
            rb.set("token_type_hint", "refresh_token");
            const rr = await fetch(X_REVOKE, {
              method: "POST",
              headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Authorization": `Basic ${basic}`,
              },
              body: rb,
              signal: aborter.signal,
            });
            if (!rr.ok) {
              const txt = await rr.text();
              console.error("[oauth-integrations] x revoke", rr.status, txt.slice(0, 200));
            }
          }
        }
      } else {
        const { data: stored } = await svc.rpc("integration_get_github_token", {
          p_connection_id: cid,
        });
        const token = typeof stored === "string" ? stored.trim() : "";
        if (token) {
          const app = await loadProviderApp("github").catch(() => null);
          if (app) {
            let accessForRevoke = token;
            const { data: metaRows } = await svc
              .from("user_provider_connections")
              .select("metadata")
              .eq("id", cid)
              .maybeSingle();
            const meta = (metaRows as { metadata?: Record<string, unknown> } | null)?.metadata;
            const kind = typeof meta?.token_kind === "string" ? meta.token_kind : "";
            if (kind === "refresh") {
              try {
                const refreshed = await refreshGithubAccessToken(token, app, aborter.signal);
                if (refreshed.access_token) accessForRevoke = refreshed.access_token;
              } catch (e) {
                console.error("[oauth-integrations] github refresh for revoke", e);
              }
            }
            try {
              await revokeGithubGrant(accessForRevoke, app, aborter.signal);
            } catch (e) {
              console.error("[oauth-integrations] github revoke", e);
            }
          }
        }
      }
    } catch (e) {
      console.error("[oauth-integrations] revoke", provider, e);
    } finally {
      clearTimeout(to);
    }
  }

  const { error: rx } = await sbu.rpc("integration_revoke_connection", { p_connection_id: cid });
  if (rx) {
    console.error("[oauth-integrations] revoke db", rx);
    return jsonResponse({ error: "revoke_failed" }, req, { status: 500 });
  }
  return jsonResponse({ ok: true }, req);
}

// -------------------- app credentials (X) --------------------

async function handleSetAppCredentials(
  preBody: Record<string, unknown>,
  req: Request,
): Promise<Response> {
  const jw = bearer(req);
  if (!jw) return jsonResponse({ error: "missing_bearer" }, req, { status: 401 });
  const sbu = userClient(jw);
  const { data: { user }, error: ue } = await sbu.auth.getUser();
  if (ue || !user) return jsonResponse({ error: "invalid_session" }, req, { status: 401 });
  // H8: OAuth-client (MCP connector) tokens are not first-party sessions — see ../_shared/userAuth.ts.
  if (isOAuthClientToken(jw)) return jsonResponse(OAUTH_CLIENT_TOKEN_REJECTED, req, { status: 403 });

  const provider = String(preBody["provider"] ?? "").toLowerCase();
  if (provider !== "x" && provider !== "instagram" && provider !== "tiktok") {
    return jsonResponse({ error: "unsupported_provider" }, req, { status: 400 });
  }
  const cid = typeof preBody["client_id"] === "string" ? (preBody["client_id"] as string).trim() : "";
  const cs = typeof preBody["client_secret"] === "string"
    ? (preBody["client_secret"] as string).trim()
    : "";
  if (!cid || !cs) return jsonResponse({ error: "client_id_and_secret_required" }, req, { status: 400 });

  // Writes go to the integration secret store (Vault) via the resolver's RPCs, NOT the
  // legacy provider_app_secrets store. Owner/admin check happens inside each RPC
  // (SECURITY DEFINER, session JWT). Secret first so a failure never leaves a new
  // client_id paired with a stale secret.
  for (const [slot, value] of [["client_secret", cs], ["client_id", cid]] as const) {
    const { error: re } = await sbu.rpc("integration_credential_set", {
      p_integration_key: provider,
      p_slot: slot,
      p_value: value,
      p_user_id: null,
    });
    if (re) {
      const code = (re as { code?: string }).code ?? "";
      const msg = (re as { message?: string }).message ?? String(re);
      console.error("[oauth-integrations] set app creds", provider, slot, code, msg);
      if (msg.includes("forbidden")) {
        return jsonResponse({ error: "forbidden" }, req, { status: 403 });
      }
      return jsonResponse({ error: "set_failed" }, req, { status: 500 });
    }
  }
  return jsonResponse({ ok: true }, req);
}

// -------------------- entry --------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return preflight(req) ?? new Response(null, { status: 204 });
  }
  const u = new URL(req.url);
  // Provider redirects: code+state OR error+state (user denied) — both are GET callbacks
  if (u.searchParams.has("state") && (u.searchParams.has("code") || u.searchParams.has("error"))) {
    if (req.method === "GET") return handleCallback(u);
    return jsonResponse({ error: "callback_with_non_get" }, req, { status: 405 });
  }
  // GitHub App Setup URL / post-install: ?installation_id=&setup_action= (± code, no state).
  // Install alone does not bind a Cockpit user Vault token — redirect to Integrations with a
  // "now Connect GitHub" hint. Do NOT exchange code without our signed state.
  if (req.method === "GET" && u.searchParams.has("installation_id")) {
    const installationId = u.searchParams.get("installation_id") ?? "";
    const setupAction = u.searchParams.get("setup_action") ?? "install";
    return finishRedirect({
      provider: "github",
      ok: "install",
      setup: setupAction,
      installation_id: installationId.slice(0, 32),
    });
  }
  if (req.method === "POST") {
    const b = await req.json().catch(() => ({})) as Record<string, unknown>;
    const op = String(b["op"] ?? "start").toLowerCase();
    if (op === "revoke") return handleRevoke(b, req);
    if (op === "set_app_credentials") return handleSetAppCredentials(b, req);
    if (op === "complete") return handleComplete(b, req);
    if (op === "info") return handleInfo(b, req);
    return handleStart(req, b);
  }
  return jsonResponse({ error: "use_post_to_start" }, req, { status: 405 });
});
