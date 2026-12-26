import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT = "id, name, domain, slug";
const LIMIT = 20;

/**
 * GET /cockpit/api/accounts/search?q=&ids= — typeahead source for account
 * pickers (the operator, 2026-08-07: *"in the edit project it needs a dropdown for
 * account — or predictive search"*).
 *
 * Predictive rather than a plain `<select>` on purpose: cb-main holds **1,372**
 * accounts (measured 2026-08-07 — not the 349 markdown files under
 * `entities/accounts/`, which is a much smaller set). A 1,372-option dropdown is
 * a list you scroll, not a control you use, and shipping the whole table to the
 * browser to filter client-side would make every drawer open pay for a list most
 * opens never touch.
 *
 * Three modes, deliberately in one route so the picker needs one client:
 *   - `?q=` — match on name OR domain, capped at 20, ordered by name. The cap is
 *     a *ranking* cap, not a hidden truncation: the caller keeps typing to
 *     narrow, which is what a typeahead is for.
 *   - `?ids=` — resolve ids the form ALREADY holds back to labels. Without this,
 *     an edit form opened on a project whose account is not in the first 20
 *     would render its current value as a bare uuid, and a picker that cannot
 *     display what is already set invites clearing it by accident.
 *   - `?slugs=` — the same resolve, keyed by slug (2026-08-10, task 234e3c5f).
 *     `EntityDbEditForm`'s `fk_slug` fields commit a SLUG, not a uuid (the
 *     `{ slug }` shorthand `lib/api/entityWrite.ts` resolves server-side), so
 *     without this mode the shared picker would hold a value it could not turn
 *     into a name on that form.
 *
 * No mode reads `cockpit_data`: its accounts slice is owner-scoped and
 * capped, the same two blind spots PR #476 hit on projects. This queries
 * `public.accounts` under the session JWT, so RLS (`accounts_select`) is the
 * boundary.
 *
 * The response carries the rows twice under two keys, on purpose:
 *   - `accounts` — the original shape (`domain` as its own field).
 *   - `records`  — the table-agnostic `{ id, name, slug, secondary }` shape the
 *     sibling `/cockpit/api/records/search` returns, so `EntitySelect` reads one
 *     option shape regardless of which of the two routes served it. Duplicating
 *     ≤20 small rows is cheaper than a second client branch, and keeps the
 *     account-specific `domain` field available to anything that wants it.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim();
  const rawIds = (url.searchParams.get("ids") || "").trim();
  const rawSlugs = (url.searchParams.get("slugs") || "").trim();

  type AccountRow = {
    id: string;
    name: string | null;
    domain: string | null;
    slug: string | null;
  };

  /** The table-agnostic option shape shared with /cockpit/api/records/search. */
  const asRecords = (rows: AccountRow[]) =>
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      secondary: r.domain,
    }));

  try {
    if (rawIds || rawSlugs) {
      // Resolve-by-key mode. Slugs match exactly (`in`), never `ilike` — a fuzzy
      // resolve of a committed value could label a field with a row it does not
      // actually point at.
      const column = rawIds ? "id" : "slug";
      const keys = (rawIds || rawSlugs)
        .split(",")
        .map((s) => s.trim())
        .filter((s) => (rawIds ? UUID_RE.test(s) : s.length > 0))
        .slice(0, 50);
      if (!keys.length) return jsonOk({ ok: true, accounts: [], records: [] });
      const { data, error } = await auth.sb
        .from("accounts")
        .select(SELECT)
        .in(column, keys);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as AccountRow[];
      return jsonOk({ ok: true, accounts: rows, records: asRecords(rows) });
    }

    let query = auth.sb.from("accounts").select(SELECT).order("name").limit(LIMIT);
    if (q) {
      // PostgREST `or` — escape the delimiters that would otherwise break out of
      // the filter expression rather than matching literally.
      const safe = q.replace(/[(),]/g, " ").replace(/%/g, "\\%");
      query = query.or(`name.ilike.%${safe}%,domain.ilike.%${safe}%,slug.ilike.%${safe}%`);
    }
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as AccountRow[];
    return jsonOk({
      ok: true,
      accounts: rows,
      records: asRecords(rows),
      limit: LIMIT,
      q: q || null,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
