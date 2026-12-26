/**
 * Post-sign-in redirect sanitizer for the embedded auth pages (finding H7).
 *
 * The sign-in page reads `?next=` and navigates there after OTP verify, while
 * the access/refresh tokens sit in sessionStorage. Unsanitized, that is a
 * `javascript:` XSS (token theft) and an open redirect. Only a SAME-ORIGIN
 * http(s) URL is accepted; anything else falls back to the default.
 *
 * Shipped as browser-JS SOURCE (ES5, no template-literal metacharacters) because it
 * is interpolated into the HTML template in ./bodies.ts. tests/auth-pages-safe-next.test.mjs
 * evaluates this exact string, so the tested code is the shipped code.
 *
 *   safeNextUrl(raw, origin, fallback) -> string
 */
export const SAFE_NEXT_URL_JS = [
  "function safeNextUrl(raw, origin, fallback) {",
  "  if (typeof raw !== 'string' || !raw) return fallback;",
  "  try {",
  "    var u = new URL(raw, origin);",
  "    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallback;",
  "    if (u.origin !== origin) return fallback;",
  "    if (u.username || u.password) return fallback;",
  "    return u.href;",
  "  } catch (e) {",
  "    return fallback;",
  "  }",
  "}",
].join("\n");
