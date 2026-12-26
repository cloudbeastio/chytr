import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  MIRROR_SEARCH_LIMIT,
  parseSearchQ,
  searchAccountsForMirror,
} from "@/lib/mirrorListSearch";

/**
 * GET /cockpit/api/accounts — CRM accounts slice.
 *
 * Default: `cockpit_data` CRM accounts (capped at 50, recent-first).
 * `?q=` — DB-direct name/domain/slug search that bypasses that cache so the
 * Accounts quick-search can reach rows the RPC never returned.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const q = parseSearchQ(new URL(request.url));
    if (q) {
      const accounts = await searchAccountsForMirror(auth.sb, q);
      return jsonOk({
        ok: true,
        accounts,
        total: accounts.length,
        returned: accounts.length,
        limit: MIRROR_SEARCH_LIMIT,
        q,
        search: true,
      });
    }
    const data = await getCockpitData(auth.sb);
    return jsonOk({ ok: true, accounts: data.crm?.accounts ?? [] });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
