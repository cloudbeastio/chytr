/**
 * `?rel=` — the related-records list filter (T#######, design §4.2).
 *
 * §4.2: *"'View all' goes to the type's list page, pre-filtered to this host,
 * via a `?rel=` query param that each list page reads."* This module is that
 * param: one spelling, one parser, one path builder, shared by the panel that
 * mints the link and by every board that honours it.
 *
 * **Why the board filters by an id SET rather than re-deriving the filter.**
 * The edge is declared once in `lib/relationRegistry.ts` and both ends read it
 * — that is the whole point of the registry. A board that re-expressed
 * "tasks of this desk" as its own `.eq("project_id", …)` would be a second
 * source of truth for the same edge, free to drift from the panel's, and it
 * could not express a `poly`/`jsonb`/`rpc` edge at all. So the board asks the
 * SAME reader the panel used (`GET /cockpit/api/related/[table]/[id]?rel=`),
 * gets the ids back with the LD/CB wall already applied server-side, and
 * narrows its own rows to that set. One edge, one answer, on both surfaces.
 *
 * Param shape: `rel=<hostTable>:<hostId>:<relKey>`.
 *   e.g. `/tasks?rel=projects:0f1e…:desk.tasks`
 *
 * Parsing is first-colon / last-colon, never a 3-way split, because the middle
 * field can itself contain a colon: a host id is usually a uuid, but
 * `metric_catalog` is keyed by a dotted string and `STRING_KEYED_TABLES` lets
 * a colon through. The two outer fields cannot: a table name is `[a-z_]+`, and
 * every registry key is `[a-z0-9_.]+` — asserted in
 * `tests/cockpit-rel-filter.test.mjs` so a future key with a colon in it fails
 * the suite instead of silently mis-parsing a link.
 */

export type RelFilterSpec = {
  /** The record the list is being filtered to — the panel's host. */
  hostTable: string;
  hostId: string;
  /** The `RelEdge.key` whose rows the list should show. */
  rel: string;
};

/**
 * How many related ids a filtered list pulls.
 *
 * Deliberately equal to the reader's `COUNT_SCAN_LIMIT` (200): every count the
 * panel shows is derived from rows that reader actually walled and reffed, so
 * a count can never exceed 200 either. Asking for more ids than the scan can
 * produce would not widen the list, it would only make the limit two numbers
 * that are free to drift. A literal rather than an import because
 * `relatedReader` is server-side and this module is bundled into every board;
 * `tests/cockpit-rel-filter.test.mjs` asserts the two stay equal.
 */
export const REL_FILTER_LIMIT = 200;

const TABLE_RE = /^[a-z][a-z_]*$/;
const REL_KEY_RE = /^[a-z0-9_.]+$/i;

/** Builds the `rel=` query VALUE (unencoded) for an edge seen from one host. */
export function relFilterParamValue(
  hostTable: string,
  hostId: string,
  rel: string,
): string {
  return `${hostTable}:${hostId}:${rel}`;
}

/** Parses a `rel=` value, or `null` when it is absent or malformed. Never throws. */
export function parseRelFilterValue(raw: string | null | undefined): RelFilterSpec | null {
  const v = String(raw ?? "").trim();
  if (!v) return null;
  const first = v.indexOf(":");
  const last = v.lastIndexOf(":");
  // Needs both separators, and they must be distinct — `a:b` has no rel key.
  if (first <= 0 || last <= first) return null;
  const hostTable = v.slice(0, first).trim();
  const hostId = v.slice(first + 1, last).trim();
  const rel = v.slice(last + 1).trim();
  if (!hostTable || !hostId || !rel) return null;
  if (!TABLE_RE.test(hostTable)) return null;
  if (!REL_KEY_RE.test(rel)) return null;
  return { hostTable, hostId, rel };
}

/** Parses the `rel=` param out of a query string or `URLSearchParams`. */
export function parseRelFilter(
  search: string | URLSearchParams | null | undefined,
): RelFilterSpec | null {
  if (!search) return null;
  const sp = typeof search === "string" ? new URLSearchParams(search) : search;
  return parseRelFilterValue(sp.get("rel"));
}

/**
 * target table → the board that LISTS that type and honours `?rel=`.
 *
 * Deliberately its own map rather than a read of `DEEP_LINK_PAGE`, which
 * answers a different question — "where should a fresh deep link land before
 * the drawer opens over it" — and therefore carries placeholders that do not
 * list the type at all (`files: "/tasks"`, `engagement_outcomes: "/cases"`).
 * Sending "View all files" to the tasks board would be precisely the §4.1
 * generic-list dead end this task abolishes, so the absence of a real board is
 * a reason NOT to link, never a reason to guess one: `relListPath` returns
 * `null` and the panel keeps expanding that group in place.
 *
 * `tests/cockpit-rel-filter.test.mjs` asserts every entry here points at a page
 * whose board actually calls `useRelFilter`, so an entry can never promise a
 * filter the board does not apply.
 */
export const REL_LIST_PAGE: Record<string, string> = {
  tasks: "/tasks",
  work_items: "/work-items",
  approvals: "/approvals",
  accounts: "/accounts",
  contacts: "/contacts",
  deals: "/sales",
  // `/projects` is a server redirect that drops unknown params (T####### moved
  // the project table onto Desks), so the link goes straight to the board.
  projects: "/desks?view=list",
  campaigns: "/campaigns",
  territories: "/territories",
  activities: "/activities",
  marketing_assets: "/assets",
  marketing_content_items: "/marketing-content",
  comments: "/comments",
  pull_requests: "/pull-requests",
  cases: "/cases",
  products: "/products",
  icp_profiles: "/marketing-icp",
  ops_jobs: "/settings/routines",
  skills: "/settings/knowledge",
  workflows: "/settings/workflows",
  users: "/settings/users",
  charters: "/goals?tab=charters",
  metric_catalog: "/goals?tab=metrics",
};

/**
 * Types with a drawer but NO board that lists them as records, so a "View all"
 * has nowhere honest to go and the panel expands the group in place instead:
 *
 * - `agent_runtimes` — `/org` is the capability DIRECTORY (static sections with
 *   a few preview rows), not a runtime list; filtering it to a runtime subset
 *   would show a directory pretending to be a list.
 * - `calendar_events` — `/calendar` is a grid keyed by a composite event key,
 *   not by `calendar_events.id`.
 * - `files` / `engagement_outcomes` — their `DEEP_LINK_PAGE` entries (`/tasks`,
 *   `/cases`) are landing-page placeholders that do not list the type.
 *
 * Listed here only so the omission reads as a decision rather than an
 * oversight; nothing consults it.
 */
export const REL_NO_LIST_PAGE = [
  "agent_runtimes",
  "calendar_events",
  "files",
  "engagement_outcomes",
] as const;

/**
 * The list page a "View all" lands on, pre-filtered — or `null` when the
 * target type has no board that lists it (see `REL_LIST_PAGE`).
 */
export function relListPath(
  targetTable: string,
  hostTable: string,
  hostId: string,
  rel: string,
): string | null {
  const page = REL_LIST_PAGE[targetTable];
  if (!page) return null;
  const value = relFilterParamValue(hostTable, hostId, rel);
  // A couple of entries already carry a query (`/desks?view=list`), so the
  // separator is chosen, not assumed.
  const sep = page.includes("?") ? "&" : "?";
  return `${page}${sep}rel=${encodeURIComponent(value)}`;
}

/** True when the target type can be shown on a `?rel=`-filtered list page. */
export function hasRelListPage(targetTable: string): boolean {
  return Boolean(REL_LIST_PAGE[targetTable]);
}

/**
 * The event a "View all" fires so an ALREADY-MOUNTED board re-reads `?rel=`.
 *
 * A "View all" that stays on the same pathname — `/tasks` → `/tasks?rel=…`,
 * `/goals?tab=charters` → `/goals?tab=metrics&rel=…`, or simply `?rel=A` →
 * `?rel=B` on the board you are already looking at — is a query-only
 * navigation. It does not remount the board and it fires no `popstate`, so
 * the two mount-time reads this feature leans on (`useRelFilter`'s param read,
 * the drawer's pathname watch) never run and the user lands on an unfiltered
 * page with the drawer still sitting over it. This event is the missing edge:
 * the panel announces the href it is navigating to, and whoever cares reacts.
 *
 * It carries the href's own parsed parts rather than asking listeners to read
 * `window.location`, because the handler runs synchronously inside the click —
 * before the router has moved the URL — so `location` is still the old page.
 */
export const REL_CHANGE_EVENT = "cockpit:rel-change";

export type RelChangeDetail = {
  /** The pathname being navigated to. */
  pathname: string;
  /** The `rel=` value of the destination, or null when it carries none. */
  rel: string | null;
};

/**
 * Splits an app href into the two fields `RelChangeDetail` carries. Pure, and
 * total: a malformed href yields an empty pathname, which matches no page.
 */
export function parseRelHref(href: string): RelChangeDetail {
  // `relListPath` always returns a rooted path. Anything else is not a
  // destination this event describes, and must NOT fall through to `/`: an
  // empty href resolved against a base yields the home page, which is a real
  // pathname a listener could match.
  if (typeof href !== "string" || !href.startsWith("/")) return { pathname: "", rel: null };
  try {
    // A base is required because the href is a path, not a URL; the host is
    // discarded and never reaches a listener.
    const u = new URL(href, "http://cockpit.invalid");
    return { pathname: u.pathname, rel: u.searchParams.get("rel") };
  } catch {
    return { pathname: "", rel: null };
  }
}

/** Announces a same-page `?rel=` navigation. No-op on the server. */
export function emitRelChange(href: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<RelChangeDetail>(REL_CHANGE_EVENT, { detail: parseRelHref(href) }),
  );
}
