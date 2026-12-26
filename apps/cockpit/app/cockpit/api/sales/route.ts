import { enrichAccountNames } from "@/lib/enrichAccountNames";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  MIRROR_SEARCH_LIMIT,
  parseSearchQ,
  searchDealsForMirror,
} from "@/lib/mirrorListSearch";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * GET /cockpit/api/sales — deals list for the Deals kanban.
 *
 * Default: DB-direct (uncapped / optional `?limit=`), not the `cockpit_data`
 * 50-row sales slice — a kanban that silently truncates is the same failure
 * mode as the old Projects cap (rollout 7c-0a).
 *
 * `?q=` — name/slug search (same needle path as EntityMirror quick-search).
 *
 * Also returns `campaigns` (id/name/slug) so the board filter + create
 * prefill don't need a second marketing round-trip.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const url = new URL(request.url);
    const q = parseSearchQ(url);
    const rawLimit = url.searchParams.get("limit");
    let limit = 500;
    if (rawLimit !== null && rawLimit !== "") {
      const n = Number(rawLimit);
      if (!Number.isInteger(n) || n < 1) {
        return jsonErr("limit must be a positive integer");
      }
      limit = Math.min(n, 1000);
    }

    const campsPromise = auth.sb
      .from("campaigns")
      .select("id, name, slug, status")
      .order("name")
      .limit(200);

    if (q) {
      const hits = await searchDealsForMirror(auth.sb, q);
      const deals = await enrichDealRows(auth.sb, hits);
      const { data: camps } = await campsPromise;
      return jsonOk({
        ok: true,
        deals,
        campaigns: (camps || []).map(mapCampaign),
        total: deals.length,
        returned: deals.length,
        limit: MIRROR_SEARCH_LIMIT,
        q,
        search: true,
      });
    }

    const { data, error } = await auth.sb
      .from("deals")
      .select(
        "id, name, stage, status, amount_cents, value, account_id, campaign_id, close_date, closed, lead_source, scorecard, deal_summary, deal_details, product_offering, strategic_questions, next_steps, updated_at, created_at, slug",
      )
      .order("updated_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);

    const deals = await enrichDealRows(auth.sb, data || []);
    const { data: camps, error: campErr } = await campsPromise;
    if (campErr) throw new Error(campErr.message);

    return jsonOk({
      ok: true,
      deals,
      campaigns: (camps || []).map(mapCampaign),
      total: deals.length,
      returned: deals.length,
      limit,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

function mapCampaign(c: {
  id: string;
  name?: string | null;
  slug?: string | null;
  status?: string | null;
}) {
  return {
    id: String(c.id),
    name: c.name ?? null,
    slug: c.slug ?? null,
    status: c.status ?? null,
  };
}

type DealRaw = {
  id: string;
  name?: string | null;
  stage?: string | null;
  status?: string | null;
  amount_cents?: number | null;
  value?: number | null;
  account_id?: string | null;
  campaign_id?: string | null;
  close_date?: string | null;
  closed?: boolean | null;
  lead_source?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  slug?: string | null;
};

async function enrichDealRows(sb: SupabaseClient, rows: DealRaw[]) {
  const withAccounts = await enrichAccountNames(sb, rows);

  const campaignIds = [
    ...new Set(
      withAccounts
        .map((r) =>
          typeof r.campaign_id === "string" && r.campaign_id
            ? r.campaign_id
            : null,
        )
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  const accountIds = [
    ...new Set(
      withAccounts
        .map((r) =>
          typeof r.account_id === "string" && r.account_id ? r.account_id : null,
        )
        .filter((v): v is string => Boolean(v)),
    ),
  ];

  const [{ data: camps }, { data: accts }] = await Promise.all([
    campaignIds.length
      ? sb
          .from("campaigns")
          .select("id, name, exclude_deals_from_board")
          .in("id", campaignIds)
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            name: string | null;
            exclude_deals_from_board?: boolean | null;
          }>,
        }),
    accountIds.length
      ? sb
          .from("accounts")
          .select("id, extraction_metadata, agent_state")
          .in("id", accountIds)
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            extraction_metadata?: Record<string, unknown> | null;
            agent_state?: Record<string, unknown> | null;
          }>,
        }),
  ]);

  const campById = new Map(
    (camps || []).map((c) => [
      String(c.id),
      {
        name: c.name ?? null,
        exclude: Boolean(c.exclude_deals_from_board),
      },
    ]),
  );
  const domainByAcct = new Map<string, string | null>();
  for (const a of accts || []) {
    const meta = a.extraction_metadata || {};
    const state = a.agent_state || {};
    const tag =
      (typeof meta.domain === "string" && meta.domain) ||
      (typeof state.domain === "string" && state.domain) ||
      null;
    domainByAcct.set(String(a.id), tag);
  }

  return withAccounts.map((r) => {
    const camp =
      typeof r.campaign_id === "string"
        ? campById.get(r.campaign_id)
        : undefined;
    return {
      ...r,
      campaign_name: camp?.name ?? null,
      campaign_exclude_deals: camp?.exclude === true,
      domain:
        typeof r.account_id === "string"
          ? domainByAcct.get(r.account_id) ?? null
          : null,
    };
  });
}
