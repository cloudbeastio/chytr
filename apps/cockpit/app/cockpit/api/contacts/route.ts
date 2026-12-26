import { getCockpitData } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { enrichAccountNames } from "@/lib/enrichAccountNames";
import {
  MIRROR_SEARCH_LIMIT,
  parseSearchQ,
  searchContactsForMirror,
} from "@/lib/mirrorListSearch";

/**
 * GET /cockpit/api/contacts — CRM contacts slice.
 *
 * Default: `cockpit_data` CRM contacts (capped at 50, masters only).
 * `?q=` — DB-direct name/email/slug search that bypasses that cache so the
 * Contacts quick-search can reach rows the RPC never returned.
 *
 * Account names are attached here so RelatedChips on contact cards can open
 * the employer with a real label (RPC only ships account_id).
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const q = parseSearchQ(new URL(request.url));
    if (q) {
      const hits = await searchContactsForMirror(auth.sb, q);
      const contacts = await enrichAccountNames(auth.sb, hits);
      return jsonOk({
        ok: true,
        contacts,
        total: contacts.length,
        returned: contacts.length,
        limit: MIRROR_SEARCH_LIMIT,
        q,
        search: true,
      });
    }
    const data = await getCockpitData(auth.sb);
    const contacts = await enrichAccountNames(
      auth.sb,
      data.crm?.contacts ?? [],
    );
    return jsonOk({ ok: true, contacts });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
