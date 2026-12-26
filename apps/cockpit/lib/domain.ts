/** LD ↔ CB domain wall — keep in sync with scripts/lib/cockpit-domain.mjs */

/**
 * "personal" is a distinct DISPLAY value only (timeline card color-coding — see
 * (internal design doc), Option B).
 * Widening this type does NOT loosen the LD/CB wall filter: `wallAllows` /
 * `filterByDomainWall` still key off strict equality, so "personal" gains no
 * cross-domain visibility — it just stops being repainted as "shared" lavender.
 *
 * DB-wall domain codes (Home, Partnerco, ...) are catalog data (public.domains) and are
 * NOT wiki-wall values: they never appear in ACCOUNT_DOMAIN.
 */
/**
 * D6 split ((internal design doc)):
 *
 * - `Domain` = the DB wall (tasks / projects / comments / workflow steps). It is
 *   a plain string: the allowed set is DATA now (public.domains, see lib/domains.ts
 *   + DomainsProvider), not a literal union.
 * - `AccountWallDomain` = the wiki-side account/meeting/brief wall. It stays
 *   literal (mirrors scripts/lib/cockpit-domain.mjs / (internal agent config))
 *   and is NOT governed by the catalog. "personal" is display-only (timeline
 *   color-coding) and is never a catalog row; it gains no cross-domain
 *   visibility because the wall filter keys off strict equality.
 */
export type Domain = string;

export type AccountWallDomain = "LD" | "CB" | "shared" | "personal";

export const ACCOUNT_DOMAIN: Record<string, AccountWallDomain> = {
  salesforce: "shared",
  examplepartner: "LD",
  informatica: "LD",
  mulesoft: "LD",
  acme: "CB",
  "globex-transaction-management": "CB",
  initech: "CB",
  "umbrella-unlimited": "CB",
  chytr: "CB",
};

const LD_RE = /examplepartner|informatica|mulesoft|data360|cdgc|\bcdq\b|salesforce-data/i;
const CB_RE = /acme|globex|initech|umbrella|chytr|\btkc\b/i;

/**
 * Normalize a raw domain string for display AND for the wall filter. Returns the
 * wider DB-wall `Domain` (string): legacy initials h/sl map to the full-word catalog
 * codes Home/Partnerco; use `normAccountDomain` for the narrow account wall. "personal" no
 * longer collapses into "shared" (display-only change — see the type comment above);
 * the wall behavior is unchanged because `wallAllows` still requires exact match, so
 * "personal" only ever co-displays with another "personal" row, never with "shared".
 */
export function normDomain(d: unknown): Domain | null {
  if (!d) return null;
  const s = String(d).trim().toLowerCase();
  if (s === "ld" || s === "examplepartner") return "LD";
  if (s === "cb" || s === "chytr") return "CB";
  if (s === "shared") return "shared";
  if (s === "personal") return "personal";
  if (s === "h" || s === "home") return "Home";
  if (s === "sl" || s === "partnerco") return "Partnerco";
  return null;
}

/**
 * Account-wall-only normalizer: LD|CB|shared|personal, or null. Home/Partnerco (DB
 * catalog codes) are never account-wall values, so they normalize to null here.
 */
export function normAccountDomain(d: unknown): AccountWallDomain | null {
  const n = normDomain(d);
  return n === "LD" || n === "CB" || n === "shared" || n === "personal" ? n : null;
}

/** Strict wall: co-display iff domains match. Unknown on either side → allow. */
export function wallAllows(host: Domain | null, cand: Domain | null): boolean {
  if (!host || !cand) return true;
  return host === cand;
}

export function filterByDomainWall<T extends { domain?: string | null }>(
  rows: T[],
  host: Domain | null | "all",
): T[] {
  if (!host || host === "all") return rows;
  return rows.filter((r) => wallAllows(host, normDomain(r.domain)));
}

/**
 * DB-wall (tasks/projects/deals/comments) candidate code: the catalog code
 * verbatim (trimmed), so newly-created catalog domains filter correctly.
 * Distinct from `normDomain`, which only knows the literal wiki-wall values.
 */
export function normDbDomain(d: unknown): Domain | null {
  if (d === null || d === undefined) return null;
  const s = String(d).trim();
  return s ? s : null;
}

/** DB-wall filter: exact code match; rows with no domain co-display (same as `wallAllows`). */
export function filterByDbDomain<T extends { domain?: string | null }>(
  rows: T[],
  host: Domain | null | "all",
): T[] {
  if (!host || host === "all") return rows;
  return rows.filter((r) => {
    const c = normDbDomain(r.domain);
    return !c || c === host;
  });
}
