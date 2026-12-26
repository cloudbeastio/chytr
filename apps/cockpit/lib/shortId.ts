/**
 * Client-side twin of the SQL `short_id_normalize` function.
 *
 * `short_id` (public.tasks.short_id, ops.work_items.short_id) is
 * DISPLAY/REFERENCE ONLY — never a foreign key. UUIDs remain the join keys
 * and what deep-links use. This module is pure — no React, no Next — so it
 * can be imported directly in a plain `node --test` file (see
 * tests/cockpit-pr-filters.test.mjs for the import pattern this repo uses:
 * `node --experimental-strip-types` importing the `.ts` source directly).
 *
 * Format: `T#######` (task) / `W#######` (work item) — a single-letter
 * prefix followed by a zero-padded digit run, minimum width 7. An input
 * with more digits than the pad width is never truncated.
 */

const SHORT_ID_PREFIXES = new Set(["T", "W"]);
const SHORT_ID_PAD_WIDTH = 7;

/**
 * Normalize free-typed input into a canonical short id (`T#######`), or
 * `null` if the input cannot be parsed as one. Tolerates:
 * - leading/trailing whitespace
 * - a leading `#`
 * - a `-`, `_`, or space between the prefix letter and the digits
 * - any case on the prefix letter
 * - any number of leading zeros on the digits
 *
 * Never truncates a digit run longer than the pad width.
 */
export function normalizeShortId(input: string): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (!s) return null;
  if (s.startsWith("#")) s = s.slice(1).trim();
  if (!s) return null;

  // `0*` before the capture mirrors the SQL normalizer exactly: leading zeros
  // are stripped BEFORE the 1..9-digit limit is applied, so a fully-padded
  // `T#######` and an over-padded `T00000000123` both resolve. Capturing the
  // zeros instead would make the two implementations disagree on inputs a human
  // can realistically paste, and a client/server split on "is this a short id"
  // is the kind of divergence nobody notices until a lookup silently misses.
  const m = /^([A-Za-z])[\s_-]?0*(\d{1,9})$/.exec(s);
  if (!m) return null;

  const prefix = m[1].toUpperCase();
  if (!SHORT_ID_PREFIXES.has(prefix)) return null;

  const digits = m[2];
  const padded =
    digits.length >= SHORT_ID_PAD_WIDTH
      ? digits
      : digits.padStart(SHORT_ID_PAD_WIDTH, "0");

  return `${prefix}${padded}`;
}

/** True when `input` normalizes to a valid short id. */
export function looksLikeShortId(input: string): boolean {
  return normalizeShortId(input) !== null;
}

/**
 * Render-site helper: returns the trimmed short id, or `null` when it is
 * empty/nullish/whitespace-only. Use at every render site so a missing
 * `short_id` never prints the literal string "undefined".
 */
export function shortIdLabel(v: string | null | undefined): string | null {
  if (v == null) return null;
  const trimmed = v.trim();
  return trimmed.length ? trimmed : null;
}
