import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIMIT = 20;

/**
 * GET /cockpit/api/records/search?table=&q=&ids=&slugs= — the typeahead source
 * behind `EntitySelect`, the one picker every entity-reference field in Cockpit
 * uses (2026-08-10, task 234e3c5f: *"never hand-type an id again"*).
 *
 * Originally deals+campaigns only, for the project drawer (2026-08-09, task
 * dce44e94). Widened here to every non-account CRUD table, because the drawer's
 * DB-direct edit form (`EntityDbEditForm`) rendered EVERY `fk_slug` field as a
 * free-text box — a contact's account, a project's deal/campaign, a territory's
 * parent — and a picker for one reference next to a text box for another is the
 * confusing half-fix, not a fix.
 *
 * The accounts twin (`/cockpit/api/accounts/search`) is deliberately NOT folded
 * in: it selects an account-specific column (`domain`) as its subtitle and its
 * docstring carries the 1,372-row argument for predictive-over-`<select>`.
 * `EntitySelect` speaks to both from one client by reading the same
 * `{ id, name, slug, secondary }` option shape off either route.
 *
 * Three modes:
 *   - `?q=`     — name match, capped at 20, ordered by name. A *ranking* cap,
 *     not a hidden truncation: the caller keeps typing to narrow, which is what
 *     a typeahead is for.
 *   - `?ids=`   — resolve uuids the form ALREADY holds back to labels.
 *   - `?slugs=` — the same, for forms whose committed value is the slug rather
 *     than the uuid. `EntityDbEditForm` is exactly that: an `fk_slug` field
 *     submits `{ slug }` (resolved server-side by `lib/api/entityWrite.ts`), so
 *     without this mode the picker would hold a slug it could not turn into a
 *     name. A picker that cannot display what is already set trains the
 *     operator to clear it, and clearing a link is a silent relationship edit.
 *
 * `secondary` is whatever a human uses to tell two same-named rows apart — a
 * deal's stage, a contact's email, a territory's partner FY. It is rendered as
 * the option's subtitle.
 *
 * This queries the base tables under the session JWT, so RLS is the boundary —
 * it does not read `cockpit_data`, whose slices are owner-scoped AND capped
 * (the same two blind spots PR #476 hit on projects).
 */
const CFG = {
  contacts: {
    select: "id, full_name, slug, email",
    // contacts have no `name` column — full_name is the display name, and both
    // the ordering and the ilike must follow it or the route 500s on a column
    // that does not exist.
    nameColumn: "full_name",
    secondary: "email",
  },
  deals: { select: "id, name, slug, stage", nameColumn: "name", secondary: "stage" },
  projects: { select: "id, name, slug, status", nameColumn: "name", secondary: "status" },
  campaigns: { select: "id, name, slug, status", nameColumn: "name", secondary: "status" },
  territories: {
    select: "id, name, slug, partner_fy",
    nameColumn: "name",
    secondary: "partner_fy",
  },
} as const;

type SearchTable = keyof typeof CFG;

function isSearchTable(v: string): v is SearchTable {
  return Object.prototype.hasOwnProperty.call(CFG, v);
}

/** Escape the PostgREST filter delimiters that would otherwise break out of the
 * expression rather than matching literally — same treatment as the accounts
 * route. */
function safeLike(q: string): string {
  return q.replace(/[(),]/g, " ").replace(/%/g, "\\%");
}

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const table = (url.searchParams.get("table") || "").trim();
  const q = (url.searchParams.get("q") || "").trim();
  const rawIds = (url.searchParams.get("ids") || "").trim();
  const rawSlugs = (url.searchParams.get("slugs") || "").trim();

  if (!isSearchTable(table)) {
    return jsonErr(
      `table must be one of: ${Object.keys(CFG).join(", ")} — accounts have ` +
        `their own route at /cockpit/api/accounts/search`,
      400,
    );
  }
  const cfg = CFG[table];

  type Row = Record<string, unknown> & { id: string };
  const shape = (rows: Row[] | null) =>
    (rows ?? []).map((r) => ({
      id: r.id,
      name: typeof r[cfg.nameColumn] === "string" ? (r[cfg.nameColumn] as string) : null,
      slug: typeof r.slug === "string" ? (r.slug as string) : null,
      secondary:
        typeof r[cfg.secondary] === "string" ? (r[cfg.secondary] as string) : null,
    }));

  try {
    if (rawIds || rawSlugs) {
      // Resolve-by-key mode. Slugs are matched exactly (`in`), never `ilike` —
      // a fuzzy resolve of a committed value could label a field with a row it
      // does not actually point at.
      const column = rawIds ? "id" : "slug";
      const keys = (rawIds || rawSlugs)
        .split(",")
        .map((s) => s.trim())
        .filter((s) => (rawIds ? UUID_RE.test(s) : s.length > 0))
        .slice(0, 50);
      if (!keys.length) return jsonOk({ ok: true, table, records: [] });
      const { data, error } = await auth.sb
        .from(table)
        .select(cfg.select)
        .in(column, keys);
      if (error) throw new Error(error.message);
      return jsonOk({ ok: true, table, records: shape(data as unknown as Row[] | null) });
    }

    let query = auth.sb
      .from(table)
      .select(cfg.select)
      .order(cfg.nameColumn)
      .limit(LIMIT);
    if (q) {
      const safe = safeLike(q);
      // Slug is searchable too: an operator who knows the wiki slug should not
      // have to remember the display name to find the row.
      query = query.or(`${cfg.nameColumn}.ilike.%${safe}%,slug.ilike.%${safe}%`);
    }
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return jsonOk({
      ok: true,
      table,
      records: shape(data as unknown as Row[] | null),
      limit: LIMIT,
      q: q || null,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
