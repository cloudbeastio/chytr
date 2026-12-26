/**
 * Cockpit deep-link builder for MCP tool responses (T####### Part A item 6 —
 * "expose the link format to agents ... so agents can send the operator clickable
 * links"). Mirrors `apps/cockpit/lib/deepLink.ts`'s scheme
 * (`?open=<table>:<id>`, opened by `EntityDrawerProvider` on every
 * `(cockpit)` page) — the two files can't literally share code (this one
 * runs on Deno/Edge, that one in the Next.js app), so keep them in sync by
 * hand if the scheme ever changes; there is no third implementation to fall
 * out of step.
 *
 * The base origin comes from `COCKPIT_APP_URL` (set this in the Supabase
 * project's Edge Function secrets to the Cockpit Vercel deployment's public
 * URL — e.g. `https://cockpit.example.com` or its custom domain). Falling
 * back to `MCP_PUBLIC_ORIGIN` covers a deploy where Cockpit and the MCP
 * resource happen to share an origin; when neither is set, `cockpitDeepLink`
 * returns `null` rather than guessing a domain and minting a broken link.
 */

const COCKPIT_APP_URL = (
  Deno.env.get("COCKPIT_APP_URL") ?? Deno.env.get("MCP_PUBLIC_ORIGIN") ?? ""
)
  .replace(/\/$/, "")
  .trim();

/** table → the list page a fresh deep link lands on before the drawer opens
 * over it — kept identical to `apps/cockpit/lib/deepLink.ts`'s
 * `DEEP_LINK_PAGE`. Only tables MCP tools actually mint links for are
 * listed; anything else falls back to `/tasks` (harmless — the drawer opens
 * regardless of which page the query param lands on). */
const DEEP_LINK_PAGE: Record<string, string> = {
  tasks: "/tasks",
  work_items: "/work-items",
  approvals: "/approvals",
  accounts: "/accounts",
  contacts: "/contacts",
  deals: "/sales",
  projects: "/projects",
  campaigns: "/campaigns",
  comments: "/comments",
  engagement_outcomes: "/outcomes",
  cases: "/cases",
  charters: "/goals",
  metric_catalog: "/goals",
};

/** Builds a Cockpit deep link for `table:id`, or `null` when `COCKPIT_APP_URL`
 * / `MCP_PUBLIC_ORIGIN` are both unset (never emit a guessed-domain link). */
export function cockpitDeepLink(table: string, id: string | null | undefined): string | null {
  if (!COCKPIT_APP_URL || !id) return null;
  const page = DEEP_LINK_PAGE[table] || "/tasks";
  return `${COCKPIT_APP_URL}${page}?open=${encodeURIComponent(`${table}:${id}`)}`;
}
