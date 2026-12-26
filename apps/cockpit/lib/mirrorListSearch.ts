/**
 * DB-direct list search for EntityMirror surfaces (the operator, 2026-08-10).
 *
 * The default list path reads `cockpit_data`, which caps CRM / sales / marketing
 * slices at 50. A client-side filter on that cache can never find a row the
 * RPC did not return. These helpers query the base tables under the session
 * JWT (RLS is the boundary) so the quick-search box at the top of each
 * surface can reach every row the operator owns.
 *
 * Ranking cap (not a silent truncation): keep typing to narrow — same contract
 * as `/cockpit/api/accounts/search` and `/cockpit/api/records/search`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const MIRROR_SEARCH_LIMIT = 50;

/** Escape PostgREST `or` / `ilike` delimiters so they match literally. */
export function safeLike(q: string): string {
  return q.replace(/[(),]/g, " ").replace(/%/g, "\\%");
}

export function parseSearchQ(url: URL): string {
  return (url.searchParams.get("q") || "").trim();
}

type JsonObj = Record<string, unknown> | null | undefined;

function domainTagFrom(
  extraction: JsonObj,
  agentState: JsonObj,
): string | null {
  const fromExtraction =
    extraction && typeof extraction.domain === "string"
      ? extraction.domain
      : null;
  if (fromExtraction) return fromExtraction;
  const fromAgent =
    agentState && typeof agentState.domain === "string"
      ? agentState.domain
      : null;
  return fromAgent;
}

export type MirrorAccountHit = {
  id: string;
  name: string | null;
  domain: string | null;
  website: string | null;
  industry: string | null;
  lifecycle_stage: string | null;
  summary: string | null;
  last_enriched_at: string | null;
  updated_at: string | null;
  domain_tag: string | null;
};

export async function searchAccountsForMirror(
  sb: SupabaseClient,
  q: string,
): Promise<MirrorAccountHit[]> {
  const safe = safeLike(q);
  const { data, error } = await sb
    .from("accounts")
    .select(
      "id, name, domain, website, industry, lifecycle_stage, summary, last_enriched_at, updated_at, extraction_metadata, agent_state",
    )
    .or(`name.ilike.%${safe}%,domain.ilike.%${safe}%,slug.ilike.%${safe}%`)
    .order("name")
    .limit(MIRROR_SEARCH_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    name: r.name ?? null,
    domain: r.domain ?? null,
    website: r.website ?? null,
    industry: r.industry ?? null,
    lifecycle_stage: r.lifecycle_stage ?? null,
    summary: r.summary ?? null,
    last_enriched_at: r.last_enriched_at ?? null,
    updated_at: r.updated_at ?? null,
    domain_tag: domainTagFrom(
      r.extraction_metadata as JsonObj,
      r.agent_state as JsonObj,
    ),
  }));
}

export type MirrorContactHit = {
  id: string;
  full_name: string | null;
  email: string | null;
  title: string | null;
  account_id: string | null;
  lifecycle_stage: string | null;
  contact_kind: string | null;
  updated_at: string | null;
  domain_tag: string | null;
};

export async function searchContactsForMirror(
  sb: SupabaseClient,
  q: string,
): Promise<MirrorContactHit[]> {
  const safe = safeLike(q);
  // Masters only — same rule as cockpit_data CRM contacts (Phase 4 / D-the operator-2).
  // Subs stay reachable from the master's identities panel, never as top-level
  // search hits. PostgREST cannot express `canonical_contact_id = id` as a
  // column-to-column filter, so over-fetch then drop subs before the ranking
  // cap — the operator keeps typing if the first page is short.
  const { data, error } = await sb
    .from("contacts")
    .select(
      "id, full_name, email, title, account_id, lifecycle_stage, contact_kind, updated_at, extraction_metadata, agent_state, canonical_contact_id",
    )
    .or(
      `full_name.ilike.%${safe}%,email.ilike.%${safe}%,slug.ilike.%${safe}%`,
    )
    .order("full_name")
    .limit(MIRROR_SEARCH_LIMIT * 3);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter(
      (r) =>
        r.canonical_contact_id == null || r.canonical_contact_id === r.id,
    )
    .slice(0, MIRROR_SEARCH_LIMIT)
    .map((r) => ({
      id: String(r.id),
      full_name: r.full_name ?? null,
      email: r.email ?? null,
      title: r.title ?? null,
      account_id: r.account_id ?? null,
      lifecycle_stage: r.lifecycle_stage ?? null,
      contact_kind: r.contact_kind ?? null,
      updated_at: r.updated_at ?? null,
      domain_tag: domainTagFrom(
        r.extraction_metadata as JsonObj,
        r.agent_state as JsonObj,
      ),
    }));
}

export type MirrorDealHit = {
  id: string;
  name: string | null;
  stage: string | null;
  status: string | null;
  amount_cents: number | null;
  value: number | null;
  account_id: string | null;
  campaign_id: string | null;
  close_date: string | null;
  closed: boolean | null;
  lead_source: string | null;
  updated_at: string | null;
};

export async function searchDealsForMirror(
  sb: SupabaseClient,
  q: string,
): Promise<MirrorDealHit[]> {
  const safe = safeLike(q);
  const { data, error } = await sb
    .from("deals")
    .select(
      "id, name, stage, status, amount_cents, value, account_id, campaign_id, close_date, closed, lead_source, updated_at",
    )
    .or(`name.ilike.%${safe}%,slug.ilike.%${safe}%`)
    .order("name")
    .limit(MIRROR_SEARCH_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    name: r.name ?? null,
    stage: r.stage ?? null,
    status: r.status ?? null,
    amount_cents: r.amount_cents ?? null,
    value: r.value ?? null,
    account_id: r.account_id ?? null,
    campaign_id: r.campaign_id ?? null,
    close_date: r.close_date ?? null,
    closed: r.closed ?? null,
    lead_source: r.lead_source ?? null,
    updated_at: r.updated_at ?? null,
  }));
}

export type MirrorCampaignHit = {
  id: string;
  name: string | null;
  status: string | null;
  campaign_type: string | null;
  goal: string | null;
  start_date: string | null;
  end_date: string | null;
  updated_at: string | null;
  metadata: Record<string, unknown> | null;
};

export async function searchCampaignsForMirror(
  sb: SupabaseClient,
  q: string,
): Promise<MirrorCampaignHit[]> {
  const safe = safeLike(q);
  const { data, error } = await sb
    .from("campaigns")
    .select(
      "id, name, status, campaign_type, goal, start_date, end_date, updated_at, metadata",
    )
    .or(`name.ilike.%${safe}%,slug.ilike.%${safe}%`)
    .order("name")
    .limit(MIRROR_SEARCH_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    name: r.name ?? null,
    status: r.status ?? null,
    campaign_type: r.campaign_type ?? null,
    goal: r.goal ?? null,
    start_date: r.start_date ?? null,
    end_date: r.end_date ?? null,
    updated_at: r.updated_at ?? null,
    metadata: (r.metadata as Record<string, unknown> | null) ?? null,
  }));
}

/** Case-insensitive name/slug needle match for an already-loaded projects list. */
export function filterProjectsByQuery<
  T extends { name?: string | null; slug?: string | null },
>(items: T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((p) => {
    const name = (p.name || "").toLowerCase();
    const slug = (p.slug || "").toLowerCase();
    return name.includes(needle) || slug.includes(needle);
  });
}
