/**
 * Cockpit deep-link scheme (T#######). One query param, works on ANY page
 * because `EntityDrawerProvider` (mounted once, at the `(cockpit)` layout
 * level) owns the sync — the landing page below is just where a fresh tab
 * lands before the drawer opens over it, never load-bearing for the open
 * itself.
 *
 * Canonical form: `?open=<table>:<id>` where `<table>` is exactly the string
 * `openEntity(table, id)` already accepts (an entity table per
 * `normalizeEntityTable`, or one of `EntityDrawer`'s `NON_ENTITY_TABLES`).
 *
 * Backward-compatible forms (pre-existing hrefs minted by
 * `short_id_resolve` before this task; no DB migration needed to keep them
 * working):
 *   - `?open=<uuid>`      → `tasks:<uuid>`      (the old `/tasks?open=` link)
 *   - `?item=<uuid>`      → `work_items:<uuid>` (the old `/work-items?item=` link)
 *   - `?open=T#######`    → resolved via the short-id API, then whichever
 *                            entity/table it names (`task` → tasks,
 *                            `work_item` → work_items).
 */

export type DeepLinkTarget = { table: string; id: string };

/** Strips any number of leading `<table>:` prefixes from an id, so an
 * already-prefixed ref (`projects:<uuid>`, or the compounded
 * `projects:projects:<uuid>` minted by the old bug) collapses to the bare id.
 * Table names are `[a-z_]+`, so a bare id (uuid / short id) never matches.
 * Not prefixes: the one letter of a calendar event key (`f:…`, `m:…`, see eventKey.ts) and the `new:` of a
 * create drawer. Stripping them made every calendar event "Event not found" (T#######). */
export function stripEntityPrefix(id: string): string {
  let out = (id || "").trim();
  for (;;) {
    const m = /^(?!new:)[a-z][a-z_]+:(.+)$/i.exec(out);
    if (!m) return out;
    out = m[1].trim();
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** table → the list page a fresh deep link lands on before the drawer opens
 * over it. Only used to build outbound links (MCP `url`, Copy link is just
 * `location.href`) — never consulted when *reading* a deep link, since the
 * drawer opens on every `(cockpit)` page regardless of path. */
export const DEEP_LINK_PAGE: Record<string, string> = {
  tasks: "/tasks",
  work_items: "/work-items",
  approvals: "/approvals",
  accounts: "/accounts",
  contacts: "/contacts",
  deals: "/sales",
  projects: "/projects",
  campaigns: "/campaigns",
  territories: "/territories",
  activities: "/activities",
  marketing_assets: "/assets",
  marketing_content_items: "/marketing-content",
  comments: "/comments",
  pull_requests: "/pull-requests",
  cases: "/cases",
  workflows: "/settings/workflows",
  charters: "/goals",
  metric_catalog: "/goals",
  agent_sessions: "/logs",
  // T####### — agents land on the Organization directory, which lists them.
  agent_runtimes: "/org",
  // T####### (G11) — these types were drawer-openable but had no landing page,
  // so every link to one fell through to the `/tasks` default and opened the
  // right drawer over the WRONG page. `marketing_content_items` was already
  // mapped above; the design's §2 note that it was missing is wrong.
  products: "/products",
  icp_profiles: "/marketing-icp",
  calendar_events: "/calendar",
  ops_jobs: "/settings/routines",
  skills: "/settings/knowledge",
  engagement_outcomes: "/cases",
  files: "/tasks",
  users: "/settings/users",
};

/** Parses the `open=`/`item=` search params into a `{table, id}` target, or
 * `null` when nothing recognizable is present. Never throws. Short-id tokens
 * (`T#######`) are NOT resolved here (that needs a network round trip) — the
 * caller checks `looksLikeShortId`/`normalizeShortId` on `id` when `table` is
 * empty-string and resolves before opening. */
export function parseDeepLinkParam(
  search: URLSearchParams,
): { raw: string; table: string | null } | null {
  const open = (search.get("open") || "").trim();
  if (open) {
    const colon = open.indexOf(":");
    if (colon > 0) {
      const table = open.slice(0, colon).trim();
      const id = stripEntityPrefix(open.slice(colon + 1));
      if (table && id) return { raw: id, table };
    }
    // Legacy `/tasks?open=<uuid>` (short_id_resolve, pre-T#######) and a bare
    // short id typed straight into the URL both had no table prefix.
    return { raw: open, table: UUID_RE.test(open) ? "tasks" : null };
  }
  const item = (search.get("item") || "").trim();
  if (item) {
    // Legacy `/work-items?item=<uuid>` (short_id_resolve, pre-T#######).
    return { raw: item, table: UUID_RE.test(item) ? "work_items" : null };
  }
  return null;
}

/** Builds the `open=` query value for a resolved `{table, id}` pair. */
export function deepLinkParamValue(table: string, id: string): string {
  return `${table}:${stripEntityPrefix(id)}`;
}

/** Builds a full deep link path (page + query) for the given table/id — used
 * for the MCP-facing `url` field and anywhere a link needs to be minted
 * outside the drawer itself (Copy link just reads `location.href`). */
export function deepLinkPath(table: string, id: string): string {
  const page = DEEP_LINK_PAGE[table] || "/tasks";
  return `${page}?open=${encodeURIComponent(deepLinkParamValue(table, id))}`;
}

/** The id a board should open as ITS OWN entity type from a legacy bare
 * `?open=<id>` link (e.g. `/projects?open=<uuid>`), or `null`. A `<table>:<id>`
 * value is owned by `EntityDrawerProvider` (which opens the right table) — a
 * board that re-opened it as its own type would turn `tasks:<id>` into
 * `projects:<id>` (T#######). */
export function legacyBareOpenId(search: string | URLSearchParams): string | null {
  const sp = typeof search === "string" ? new URLSearchParams(search) : search;
  const open = (sp.get("open") || "").trim();
  if (!open || open.includes(":")) return null;
  return open;
}
