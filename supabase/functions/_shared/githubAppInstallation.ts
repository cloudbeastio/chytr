import { deployConfig, getIntegrationSecretSvc } from "./integrationSecret.ts";
/**
 * GitHub App installation token minting (org-scoped read/write via App).
 * Used by github-repo-status reconcile — NOT the per-user OAuth path.
 *
 * Env: GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY (PEM — accepts GitHub's native
 * PKCS#1 "BEGIN RSA PRIVATE KEY" OR PKCS#8 "BEGIN PRIVATE KEY"; literal \n ok),
 * optional GITHUB_APP_INSTALLATION_ID, GITHUB_ORG (default your-org).
 */

const GITHUB_API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const ACCEPT = "application/vnd.github+json";
const FETCH_TIMEOUT_MS = 15_000;
const JWT_TTL_SECONDS = 9 * 60; // 9 minutes (GitHub max is 10)
const TOKEN_REFRESH_SKEW_MS = 5 * 60_000; // refresh 5 min before expiry
const DEFAULT_ORG = "your-org";

export type InstallationToken = {
  token: string;
  expiresAt: Date;
};

type CachedToken = InstallationToken;

let cached: CachedToken | null = null;

function githubHeaders(auth: string): HeadersInit {
  return {
    Accept: ACCEPT,
    "X-GitHub-Api-Version": API_VERSION,
    Authorization: auth,
    "User-Agent": "chytr-github-app",
  };
}

function normalizePem(raw: string): string {
  let pem = raw.trim();
  // Env vars often store PEM with literal \n sequences
  if (pem.includes("\\n")) {
    pem = pem.replace(/\\n/g, "\n");
  }
  return pem.trim();
}

function b64BodyToBytes(pem: string, begin: string, end: string): Uint8Array {
  const b64 = pem.replace(begin, "").replace(end, "").replace(/\s+/g, "");
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** DER length octets (short form < 128, else long form). */
function derLength(len: number): Uint8Array {
  if (len < 0x80) return Uint8Array.of(len);
  const out: number[] = [];
  let n = len;
  while (n > 0) {
    out.unshift(n & 0xff);
    n >>= 8;
  }
  return Uint8Array.of(0x80 | out.length, ...out);
}

/** DER TLV: tag + length + content. */
function derTlv(tag: number, content: Uint8Array): Uint8Array {
  const len = derLength(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

/**
 * Wrap a PKCS#1 RSAPrivateKey (what GitHub issues) in a PKCS#8 PrivateKeyInfo
 * so WebCrypto (which only imports PKCS#8) can consume it. Deterministic ASN.1 —
 * no external deps. Structure: SEQUENCE { INTEGER 0, AlgorithmIdentifier
 * (rsaEncryption, NULL), OCTET STRING { <pkcs1 der> } }.
 */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  // AlgorithmIdentifier: SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
  const algId = Uint8Array.of(
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d,
    0x01, 0x01, 0x01, 0x05, 0x00,
  );
  const privOctet = derTlv(0x04, pkcs1);
  const body = new Uint8Array(version.length + algId.length + privOctet.length);
  body.set(version, 0);
  body.set(algId, version.length);
  body.set(privOctet, version.length + algId.length);
  return derTlv(0x30, body);
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  // PKCS#8 — use directly.
  if (/BEGIN PRIVATE KEY/.test(pem)) {
    return b64BodyToBytes(
      pem,
      "-----BEGIN PRIVATE KEY-----",
      "-----END PRIVATE KEY-----",
    ).buffer;
  }
  // PKCS#1 (GitHub's native RSA key) — wrap into PKCS#8.
  if (/BEGIN RSA PRIVATE KEY/.test(pem)) {
    const pkcs1 = b64BodyToBytes(
      pem,
      "-----BEGIN RSA PRIVATE KEY-----",
      "-----END RSA PRIVATE KEY-----",
    );
    return pkcs1ToPkcs8(pkcs1).buffer;
  }
  throw new Error("github_app_key_invalid_pem");
}

function base64UrlEncode(data: ArrayBuffer | Uint8Array | string): string {
  let bytes: Uint8Array;
  if (typeof data === "string") {
    bytes = new TextEncoder().encode(data);
  } else if (data instanceof Uint8Array) {
    bytes = data;
  } else {
    bytes = new Uint8Array(data);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const keyData = pemToArrayBuffer(normalizePem(privateKeyPem));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyData,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iat: now - 60, // clock skew allowance
    exp: now + JWT_TTL_SECONDS,
    iss: appId,
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function githubFetch(
  url: string,
  init: RequestInit,
  retryOn5xx = true,
): Promise<Response> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetch(url, { ...init, signal });
  if (retryOn5xx && res.status >= 500 && res.status < 600) {
    const signal2 = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    return await fetch(url, { ...init, signal: signal2 });
  }
  return res;
}

async function resolveInstallationId(appJwt: string): Promise<number> {
  const fromEnv = ((await getIntegrationSecretSvc("github", "app_installation_id")) ?? "").trim();
  if (fromEnv) {
    const n = Number(fromEnv);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`github_app_installation_id_invalid:${fromEnv}`);
    }
    return n;
  }

  const org = deployConfig("GITHUB_ORG", DEFAULT_ORG).toLowerCase();
  const res = await githubFetch(`${GITHUB_API}/app/installations`, {
    method: "GET",
    headers: githubHeaders(`Bearer ${appJwt}`),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`github_list_installations_${res.status}:${text.slice(0, 300)}`);
  }
  const installations = JSON.parse(text) as Array<{
    id: number;
    account?: { login?: string };
  }>;
  const match = installations.find(
    (i) => (i.account?.login ?? "").toLowerCase() === org,
  );
  if (!match) {
    throw new Error(`github_installation_not_found_for_org:${org}`);
  }
  return match.id;
}

/**
 * Mint (or return cached) GitHub App installation access token.
 */
export async function getInstallationToken(): Promise<InstallationToken> {
  if (cached && cached.expiresAt.getTime() - Date.now() > TOKEN_REFRESH_SKEW_MS) {
    return cached;
  }

  const appId = ((await getIntegrationSecretSvc("github", "app_id")) ?? "").trim();
  const privateKey = (await getIntegrationSecretSvc("github", "app_private_key")) ?? "";
  if (!appId) throw new Error("server_misconfig_github_app_id");
  if (!privateKey.trim()) throw new Error("server_misconfig_github_app_private_key");

  const appJwt = await signAppJwt(appId, privateKey);
  const installationId = await resolveInstallationId(appJwt);

  const res = await githubFetch(
    `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        ...githubHeaders(`Bearer ${appJwt}`),
        "Content-Type": "application/json",
      },
      body: "{}",
    },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`github_installation_token_${res.status}:${text.slice(0, 300)}`);
  }
  const body = JSON.parse(text) as { token?: string; expires_at?: string };
  if (!body.token || !body.expires_at) {
    throw new Error("github_installation_token_malformed");
  }

  cached = {
    token: body.token,
    expiresAt: new Date(body.expires_at),
  };
  return cached;
}

type GithubApiResult = {
  ok: boolean;
  status: number;
  json: unknown;
  text: string;
};

async function githubApiCall(
  method: string,
  path: string,
  token: string,
  body?: unknown,
): Promise<GithubApiResult> {
  const url = path.startsWith("http") ? path : `${GITHUB_API}${path}`;
  const headers: Record<string, string> = {
    ...githubHeaders(`Bearer ${token}`) as Record<string, string>,
  };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await githubFetch(url, {
    method,
    headers,
    body: payload,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

/** Shared GitHub API GET with installation token + one 5xx retry. */
export async function githubApiGet(
  path: string,
  token: string,
): Promise<GithubApiResult> {
  return githubApiCall("GET", path, token);
}

/** Shared GitHub API PATCH (e.g. archive repo) with installation token. */
export async function githubApiPatch(
  path: string,
  token: string,
  body: unknown,
): Promise<GithubApiResult> {
  return githubApiCall("PATCH", path, token, body);
}

/** Shared GitHub API POST (e.g. repository_dispatch) with installation token. */
export async function githubApiPost(
  path: string,
  token: string,
  body: unknown,
): Promise<GithubApiResult> {
  return githubApiCall("POST", path, token, body);
}

/** Shared GitHub API PUT (e.g. merge a pull request) with installation token. */
export async function githubApiPut(
  path: string,
  token: string,
  body: unknown,
): Promise<GithubApiResult> {
  return githubApiCall("PUT", path, token, body);
}

export function clearInstallationTokenCache(): void {
  cached = null;
}
