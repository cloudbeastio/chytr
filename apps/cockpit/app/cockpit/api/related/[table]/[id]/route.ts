import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  HOSTLESS_TABLES,
  loadOneRelation,
  loadRelated,
  STRING_KEYED_TABLES,
  TABLE_SPEC,
} from "@/lib/relatedReader";
import { relationTables } from "@/lib/relationRegistry";

/**
 * GET /cockpit/api/related/[table]/[id] — the one related-records reader
 * (T#######, design §4.3).
 *
 * Returns `{ belongs_to, groups, not_linked }` for any registered host type.
 * The edge set comes from `lib/relationRegistry.ts`; this handler only
 * authenticates, validates the host, and hands off to `loadRelated`.
 *
 * Reads with the caller's session JWT (never service role), so RLS is the
 * outer boundary and the LD/CB wall is applied on top, inside the reader.
 */

/** Only tables the registry knows are addressable — never a caller-supplied table name. */
const ALLOWED = new Set<string>([...relationTables(), ...Object.keys(TABLE_SPEC)]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ table: string; id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { table, id } = await params;
  const t = String(table || "").trim();
  const rid = String(id || "").trim();

  if (!ALLOWED.has(t)) return jsonErr(`unsupported table: ${t}`, 400);
  if (!rid) return jsonErr("id required", 400);
  // Hosts are keyed by uuid, except the string-keyed ones: a routine's drawer
  // id is its `name` (JobsSettings opens `openEntity("ops_jobs", job.name)`)
  // and a metric's is its dotted `key` (`cpo.product_tasks_done_weekly`), since
  // metric_catalog's PK is (key, version) and it has no uuid at all. Demanding
  // a uuid of those 400'd every metric host. Rejecting anything else still
  // keeps a stray short_id or slug from reaching a `.eq()` as a half-valid
  // filter — the character class allows a dot for the key's namespace prefix.
  if (HOSTLESS_TABLES.has(t)) return jsonErr(`${t} is a related target, not a host`, 400);
  if (STRING_KEYED_TABLES.has(t)) {
    if (!/^[\w .:-]{1,120}$/.test(rid)) return jsonErr("invalid string key", 400);
  } else if (!UUID_RE.test(rid)) {
    return jsonErr("id must be a uuid", 400);
  }

  try {
    // `?rel=<key>` expands ONE group ("View all"); without it, the whole panel.
    const url = new URL(request.url);
    const relKey = (url.searchParams.get("rel") || "").trim();
    if (relKey) {
      const limit = Number.parseInt(url.searchParams.get("limit") || "", 10);
      const one = await loadOneRelation(
        auth.sb,
        t,
        rid,
        relKey,
        Number.isFinite(limit) ? limit : 100,
      );
      return jsonOk({ ok: true, table: t, id: rid, relation: one });
    }
    const payload = await loadRelated(auth.sb, t, rid);
    return jsonOk(payload);
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
