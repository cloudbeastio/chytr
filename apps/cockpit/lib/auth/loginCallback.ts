/**
 * Supabase invite / confirm landing on `/login`.
 *
 * Admin invites are not a browser PKCE flow. GoTrue verifies the email, then
 * redirects to `redirectTo` with tokens in the hash. Some templates instead
 * link the app with `token_hash`, and PKCE flows arrive with `code`.
 */

export const LOGIN_OTP_TYPES = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email",
  "email_change",
] as const;

export type LoginOtpType = (typeof LOGIN_OTP_TYPES)[number];

export type LoginCallback =
  | { kind: "code"; code: string; type: string | null }
  | { kind: "token_hash"; tokenHash: string; type: LoginOtpType }
  | { kind: "session"; accessToken: string; refreshToken: string; type: string | null };

export type LoginCallbackClient = {
  exchangeCodeForSession: (code: string) => Promise<{ error: { message: string } | null }>;
  verifyOtp: (args: {
    token_hash: string;
    type: LoginOtpType;
  }) => Promise<{ error: { message: string } | null }>;
  setSession: (args: {
    access_token: string;
    refresh_token: string;
  }) => Promise<{ error: { message: string } | null }>;
};

const CALLBACK_TIMEOUT_MS = 15_000;

function isOtpType(value: string | null): value is LoginOtpType {
  return LOGIN_OTP_TYPES.includes(value as LoginOtpType);
}

/**
 * Only in-app paths. Drops protocol-relative and absolute URLs, and anything
 * carrying a control char, whitespace or backslash: the URL parser strips
 * tab/CR/LF and treats `\\` as `/`, so `/%09/evil.com` (decoded `/\t/evil.com`)
 * would otherwise resolve to `//evil.com`. Percent-encoded forms are decoded
 * and re-checked, then the result must resolve same-origin.
 */
const UNSAFE_NEXT_CHARS = /[\u0000-\u0020\u007f-\u00a0\\\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const NEXT_PROBE_ORIGIN = "https://cockpit.invalid";

/**
 * Where a signed-in session lands when no specific page was asked for
 * (root path, bare `/login`, an unsafe `next`). Approvals — the operator, 2026-11-29
 * (T#######). A real `next` deep link still wins.
 */
export const DEFAULT_HOME_PATH = "/approvals";

export function safeNextPath(next: string | null | undefined): string {
  const fallback = DEFAULT_HOME_PATH;
  if (typeof next !== "string" || !next) return fallback;
  if (next.length > 2048) return fallback;
  if (!next.startsWith("/") || next.startsWith("//")) return fallback;
  if (UNSAFE_NEXT_CHARS.test(next)) return fallback;
  // Re-check the decoded path part, so %09 / %5C / %2F%2F cannot smuggle it.
  const pathPart = next.split(/[?#]/, 1)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return fallback;
  }
  if (decoded.startsWith("//") || UNSAFE_NEXT_CHARS.test(decoded)) return fallback;
  try {
    const url = new URL(next, NEXT_PROBE_ORIGIN);
    if (url.origin !== NEXT_PROBE_ORIGIN) return fallback;
    if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) return fallback;
  } catch {
    return fallback;
  }
  return next;
}

export function callbackNeedsPassword(cb: LoginCallback): boolean {
  return cb.type === "invite" || cb.type === "recovery";
}

export function readLoginCallback(href: string): LoginCallback | null {
  const url = new URL(href);
  const code = url.searchParams.get("code")?.trim();
  if (code) {
    return { kind: "code", code, type: url.searchParams.get("type") };
  }
  const tokenHash = url.searchParams.get("token_hash")?.trim();
  const queryType = url.searchParams.get("type");
  if (tokenHash && isOtpType(queryType)) {
    return { kind: "token_hash", tokenHash, type: queryType };
  }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const accessToken = hash.get("access_token")?.trim();
  const refreshToken = hash.get("refresh_token")?.trim();
  if (accessToken && refreshToken) {
    return {
      kind: "session",
      accessToken,
      refreshToken,
      type: hash.get("type"),
    };
  }
  return null;
}

/** Error GoTrue appends when it redirects back without a session. */
export function readLoginCallbackError(href: string): string | null {
  if (readLoginCallback(href)) return null;
  const url = new URL(href);
  const raw = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (!raw) return null;
  const message = raw.replace(/\+/g, " ").trim();
  return message || null;
}

export async function withTimeout<T>(
  work: Promise<T>,
  ms = CALLBACK_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Login confirmation timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function applyLoginCallback(
  client: LoginCallbackClient,
  cb: LoginCallback,
): Promise<void> {
  if (cb.kind === "code") {
    const { error } = await client.exchangeCodeForSession(cb.code);
    if (error) throw new Error(error.message);
    return;
  }
  if (cb.kind === "token_hash") {
    const { error } = await client.verifyOtp({ token_hash: cb.tokenHash, type: cb.type });
    if (error) throw new Error(error.message);
    return;
  }
  if (cb.kind === "session") {
    const { error } = await client.setSession({
      access_token: cb.accessToken,
      refresh_token: cb.refreshToken,
    });
    if (error) throw new Error(error.message);
    return;
  }
  const _never: never = cb;
  throw new Error(`Unhandled login callback: ${JSON.stringify(_never)}`);
}

let inflightHref: string | null = null;
let inflight: Promise<LoginCallback | null> | null = null;

/**
 * One in-flight exchange per href. React strict mode runs effects twice;
 * invite tokens are single-use.
 */
export function runLoginCallback(
  href: string,
  client: LoginCallbackClient,
): Promise<LoginCallback | null> {
  const cb = readLoginCallback(href);
  if (!cb) return Promise.resolve(null);
  if (inflight && inflightHref === href) return inflight;
  inflightHref = href;
  const pending = withTimeout(applyLoginCallback(client, cb)).then(() => cb);
  inflight = pending;
  pending.catch(() => {
    if (inflight === pending) {
      inflight = null;
      inflightHref = null;
    }
  });
  return pending;
}
