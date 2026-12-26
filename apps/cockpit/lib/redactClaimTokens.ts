/**
 * Claim-token redaction (T####### P1). Copy of supabase/functions/_shared/redactClaimTokens.ts
 * semantics — Cockpit cannot import from supabase/functions. Keep the two in sync.
 *
 * M4: the deep walk also redacts generic secret SHAPES (API keys, PATs, JWTs, bearer
 * values) so a hook that logs a tool call carrying a credential does not persist it.
 * Shape-based only — one linear alternation pass per string, no key-name guessing.
 */
export const CLAIM_TOKEN_RE = /(?<![A-Za-z0-9_-])c[ns]_[0-9a-f]{64}(?![A-Za-z0-9_-])/g;
export const CLAIM_REDACTED = "[claim-redacted]";
export const SECRET_REDACTED = "[secret-redacted]";
const CLAIM_KEYS = new Set(["claim_nonce", "claim_secret", "p_claim_nonce", "p_claim_secret"]);

/**
 * Left-anchored on a non-token char so prose ("task-…", "risk-…") never matches.
 * Order matters: specific prefixes before the generic `sk-`.
 */
export const SECRET_TOKEN_RE = new RegExp(
  "(?<![A-Za-z0-9_-])(?:" +
    [
      "cbpat_[A-Za-z0-9]{16,}", // Cockpit PAT
      "sk-ant-[A-Za-z0-9_-]{16,}", // Anthropic
      "sk_(?:live|test)_[A-Za-z0-9]{16,}", // Stripe secret
      "rk_(?:live|test)_[A-Za-z0-9]{16,}", // Stripe restricted
      "sk-(?=[A-Za-z0-9_-]*\\d)[A-Za-z0-9_-]{20,}", // OpenAI-style (must carry a digit)
      "xai-[A-Za-z0-9]{20,}", // xAI
      "gh[pousr]_[A-Za-z0-9]{30,}", // GitHub classic / oauth / app
      "github_pat_[A-Za-z0-9_]{30,}", // GitHub fine-grained
      "sb_secret_[A-Za-z0-9_-]{16,}", // Supabase secret key
      "sbp_[0-9a-f]{40}", // Supabase access token
      "xox[abprs]-[A-Za-z0-9-]{10,}", // Slack
      "(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])", // AWS access key id
      "eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", // JWT
    ].join("|") +
    ")",
  "g",
);

/** `Bearer <token>`: keep the scheme, drop the value. Token must be ≥16 chars and carry a digit. */
export const BEARER_RE =
  /\b(Bearer)(\s+)(?=[A-Za-z0-9._~+\/-]*\d)[A-Za-z0-9._~+\/-]{16,}=*/gi;

export function redactClaimString(s: string): string {
  return s.replace(CLAIM_TOKEN_RE, CLAIM_REDACTED);
}

/** Redact generic secret shapes in one string. */
export function redactSecretString(s: string): string {
  // Shortest possible secret here is ~20 chars; skip the regex work for short strings.
  if (s.length < 16) return s;
  return s
    .replace(SECRET_TOKEN_RE, SECRET_REDACTED)
    .replace(BEARER_RE, `$1$2${SECRET_REDACTED}`);
}

function redactString(s: string): string {
  return redactSecretString(redactClaimString(s));
}

/**
 * Deep-walk: redact token-shaped strings anywhere (values AND object keys are strings,
 * but only values are rewritten) and blank the values of claim keys.
 */
export function redactClaimTokensDeep<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redactString(value) as unknown as T;
  if (value === null || typeof value !== "object" || depth > 64) return value;
  if (Array.isArray(value)) {
    return value.map((v) => redactClaimTokensDeep(v, depth + 1)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = CLAIM_KEYS.has(k) && v != null ? CLAIM_REDACTED : redactClaimTokensDeep(v, depth + 1);
  }
  return out as T;
}
