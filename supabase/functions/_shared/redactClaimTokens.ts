/**
 * Claim-token redaction (T####### P1, claim-based gate).
 *
 * Dispatch nonces (`cn_` + 64 hex) and redeemed secrets (`cs_` + 64 hex) must never
 * land in logs, heartbeat payloads, response previews or error strings. The lookarounds
 * stop the match from eating (or being fooled by) adjacent identifier characters: a
 * 63-hex string or a token glued to a preceding alphanumeric is NOT redacted.
 *
 * Import-free and side-effect-free so it runs under Deno and plain Node (`node --test`).
 */

export const CLAIM_TOKEN_RE = /(?<![A-Za-z0-9_-])c[ns]_[0-9a-f]{64}(?![A-Za-z0-9_-])/g;
export const CLAIM_REDACTED = "[claim-redacted]";

/** Keys whose VALUE is always replaced, whatever its shape. */
const CLAIM_KEYS = new Set([
  "claim_nonce",
  "claim_secret",
  "p_claim_nonce",
  "p_claim_secret",
]);

export function redactClaimTokens(s: string): string {
  if (typeof s !== "string" || !s) return s;
  return s.replace(CLAIM_TOKEN_RE, CLAIM_REDACTED);
}

/** Deep-walk (objects, arrays, strings); returns a copy, never mutates the input. */
export function redactClaimDeep<T = unknown>(value: T): T {
  return walk(value, new WeakSet()) as T;
}

function walk(v: unknown, seen: WeakSet<object>): unknown {
  if (typeof v === "string") return redactClaimTokens(v);
  if (v === null || typeof v !== "object") return v;
  if (seen.has(v as object)) return CLAIM_REDACTED;
  seen.add(v as object);
  let out: unknown;
  if (Array.isArray(v)) {
    out = v.map((x) => walk(x, seen));
  } else {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      o[k] = CLAIM_KEYS.has(k) && val != null ? CLAIM_REDACTED : walk(val, seen);
    }
    out = o;
  }
  seen.delete(v as object); // only true cycles are cut; shared refs are fine
  return out;
}
