/**
 * Pull-request filter contract — `GET /cockpit/api/pull-requests` (design §7b.2–7b.3,
 * `(internal design doc)`).
 *
 * Deliberately dependency-free so the contract can be exercised directly by
 * `tests/cockpit-pr-filters.test.mjs` (node --experimental-strip-types) without booting
 * Next or Supabase. Everything the route decides about a request is decided here.
 */

/**
 * The five states the cache actually supports.
 *
 * `ready` is `open AND NOT is_draft` — NOT "ready to review". `public.github_pull_requests`
 * carries no `head_sha` and no checks column, so no CI-green predicate is evaluated; the UI
 * label must stay "Ready (non-draft)" so it does not overclaim a check.
 *
 * `closed` is closed-unmerged ONLY. `merged` is its own state in the cache and is never
 * folded into `closed`.
 */
export const PR_STATES = ["open", "ready", "merged", "closed", "all"] as const;
export type PrStateFilter = (typeof PR_STATES)[number];

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 200;
export const DEFAULT_SINCE_DAYS = 30;

/**
 * States bounded by a default `since` window. merged/closed grow monotonically (573 merged
 * rows on 2026-08-06), so an unbounded read gets slower forever. open/ready stay UNBOUNDED —
 * they are worklists, and truncating a worklist is worse than a slow page.
 */
export const BOUNDED_STATES: ReadonlySet<PrStateFilter> = new Set<PrStateFilter>([
  "merged",
  "closed",
  "all",
]);

export type PullRequestFilters = {
  state: PrStateFilter;
  /** A `github_repos.full_name`, or `all`. Validated against the cache by the caller. */
  repo: string;
  /** ISO timestamp applied to `github_updated_at`, or null for an unbounded read. */
  since: string | null;
  limit: number;
};

export type ParseResult =
  | { ok: true; filters: PullRequestFilters }
  | { ok: false; error: string };

export function isPrState(value: string): value is PrStateFilter {
  return (PR_STATES as readonly string[]).includes(value);
}

/**
 * Parse + validate the four query params. An unknown value is always a 400 — never a
 * silent fallback to `all`, which would quietly widen a filter the operator thinks is narrow.
 */
export function parsePullRequestFilters(
  params: URLSearchParams,
  now: Date = new Date(),
): ParseResult {
  const stateParam = (params.get("state") ?? "").trim() || "open";
  if (!isPrState(stateParam)) {
    return {
      ok: false,
      error: `invalid state "${stateParam}" — expected one of ${PR_STATES.join(", ")}`,
    };
  }
  const state: PrStateFilter = stateParam;

  const repo = (params.get("repo") ?? "").trim() || "all";

  const limitParam = (params.get("limit") ?? "").trim();
  let limit = DEFAULT_LIMIT;
  if (limitParam) {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      return {
        ok: false,
        error: `invalid limit "${limitParam}" — expected an integer 1..${MAX_LIMIT}`,
      };
    }
    limit = parsed;
  }

  const sinceParam = (params.get("since") ?? "").trim();
  let since: string | null = null;
  if (sinceParam) {
    const parsed = new Date(sinceParam);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: `invalid since "${sinceParam}" — expected an ISO date` };
    }
    since = parsed.toISOString();
  } else if (BOUNDED_STATES.has(state)) {
    since = new Date(now.getTime() - DEFAULT_SINCE_DAYS * 86_400_000).toISOString();
  }

  return { ok: true, filters: { state, repo, since, limit } };
}

/**
 * The subset of the PostgREST builder these predicates need. Structurally self-referential
 * rather than generic — a `Q extends PrQueryBuilder<Q>` constraint makes TypeScript
 * instantiate the real Supabase builder type infinitely deep (TS2589).
 */
export type PrQueryBuilder = {
  eq(column: string, value: unknown): PrQueryBuilder;
  gte(column: string, value: unknown): PrQueryBuilder;
};

/**
 * Apply state/repo/since to a `github_pull_requests` query. Replaces the route's former
 * hardcoded `.eq("state","open")`.
 *
 * `Q` is preserved through the cast so the caller keeps the builder's own type and can go
 * on chaining `.order()` / `.limit()`.
 */
export function applyPullRequestFilters<Q>(query: Q, filters: PullRequestFilters): Q {
  let q = query as PrQueryBuilder;
  if (filters.state === "ready") q = q.eq("state", "open").eq("is_draft", false);
  else if (filters.state !== "all") q = q.eq("state", filters.state);
  if (filters.repo !== "all") q = q.eq("repo_full_name", filters.repo);
  if (filters.since) q = q.gte("github_updated_at", filters.since);
  return q as Q;
}

/**
 * Split a `limit + 1` fetch into the page plus a has_more flag — one query, no count.
 */
export function splitPage<T>(rows: T[], limit: number): { page: T[]; hasMore: boolean } {
  const hasMore = rows.length > limit;
  return { page: hasMore ? rows.slice(0, limit) : rows, hasMore };
}
