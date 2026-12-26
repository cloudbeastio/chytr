/**
 * Marketing Content list for Cockpit Marketing → Content (Task 7b, T#######).
 *
 * Reads `public.marketing_content_items` under the session JWT (RLS) —
 * modeled on `lib/activitiesList.ts`. Depends on Task 7a's RLS SELECT policy
 * (`is_owner() OR is_admin()`) landing separately; until it does, this route
 * returns zero rows (no error — see the design plan §4.1's silent-empty
 * warning), which is expected, not a bug in this lane.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

const ISO_BOUND_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Validate a date bound and return it in canonical `toISOString()` form, or null when
 * it is not a real ISO-8601 date / date-time. The canonical form contains no PostgREST
 * filter delimiters, so it is safe to interpolate into an `.or()` string.
 */
export function normalizeIsoBound(raw: string): string | null {
  const v = raw.trim();
  if (!ISO_BOUND_RE.test(v)) return null;
  const t = Date.parse(v.replace(" ", "T"));
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export const MARKETING_CONTENT_PAGE_LIMIT = 50;
export const MARKETING_CONTENT_PAGE_MAX = 200;

/** `marketing_content_items.content_type` CHECK enum (live schema). */
export const CONTENT_TYPES = [
  "blog",
  "x_post",
  "instagram",
  "tiktok",
  "meme",
  "weekly_update",
  "quarterly_pillar",
  "newsletter",
] as const;

/**
 * `marketing_content_items.status` CHECK enum — live schema (8 values).
 * `(internal agent config)` documents 7 (no `publishing`); the
 * status check was widened to include it by
 * `supabase/migrations/(earlier migration)`
 * (`marketing_content_items_status_chk`) and the rule file was not updated —
 * this list follows the live DB constraint, not the stale doc.
 */
export const CONTENT_STATUSES = [
  "planned",
  "drafted",
  "review",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "cancelled",
] as const;

export type ContentChannel = {
  id: string;
  label: string;
};

export type MarketingContentListItem = {
  id: string;
  title: string | null;
  slug: string | null;
  content_type: string | null;
  status: string | null;
  icp: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  external_post_url: string | null;
  published_url: string | null;
  connection_id: string | null;
  channel_label: string | null;
};

export type MarketingContentListFilters = {
  /** content_type exact values. Empty = all. */
  types?: string[];
  /** status exact values. Empty = all. */
  statuses?: string[];
  /** user_provider_connections.id — exact match. */
  channel?: string;
  /** ISO lower bound, matched against published_at OR scheduled_for. */
  after?: string;
  /** ISO upper bound, matched against published_at OR scheduled_for. */
  before?: string;
  limit?: number;
  offset?: number;
};

export type MarketingContentListResult = {
  items: MarketingContentListItem[];
  total: number | null;
  returned: number;
  limit: number;
  offset: number;
  next_offset: number;
  has_more: boolean;
  channels: ContentChannel[];
};

function asStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function clampLimit(n: number | undefined): number {
  if (n == null || !Number.isFinite(n)) return MARKETING_CONTENT_PAGE_LIMIT;
  return Math.max(1, Math.min(MARKETING_CONTENT_PAGE_MAX, Math.floor(n)));
}

/** The 1-2 active X connections (`chytr` / `personal`) — a filter dropdown, not a section (design plan §2.5). */
export async function listContentChannels(
  sb: SupabaseClient,
): Promise<ContentChannel[]> {
  const { data, error } = await sb
    .from("user_provider_connections")
    .select("id,label,account_email,provider")
    .is("revoked_at", null)
    .order("label", { ascending: true });
  if (error) {
    console.error("marketingContentList.channels", error.message);
    return [];
  }
  return (data || []).map((r) => {
    const row = r as Record<string, unknown>;
    const id = asStr(row.id) || "";
    const label =
      asStr(row.label) || asStr(row.account_email) || asStr(row.provider) || id;
    return { id, label };
  });
}

/**
 * List marketing content items with optional filters.
 *
 * Sort: `updated_at desc`. The design plan's "coalesce(published_at,
 * scheduled_for) desc" column-default-sort is not expressible as a
 * PostgREST `.order()` (no arbitrary SQL expressions without a view/RPC,
 * which is out of scope for a read-only v1 list route) — `updated_at`
 * approximates "most recently touched" and is monotonic on every row,
 * unlike the two nullable date columns. The Scheduled/Published *column*
 * still reads `published_at ?? scheduled_for` per-row; only the sort key
 * is approximated.
 */
export async function listMarketingContent(
  sb: SupabaseClient,
  filters: MarketingContentListFilters = {},
): Promise<MarketingContentListResult> {
  const limit = clampLimit(filters.limit);
  const offset = Math.max(0, Math.floor(filters.offset || 0));

  let query = sb
    .from("marketing_content_items")
    .select(
      "id,title,slug,content_type,status,icp,scheduled_for,published_at,external_post_url,published_url,connection_id",
      { count: "exact" },
    )
    .order("updated_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);

  if (filters.types?.length) {
    query = query.in("content_type", filters.types);
  }
  if (filters.statuses?.length) {
    query = query.in("status", filters.statuses);
  }
  if (filters.channel) {
    query = query.eq("connection_id", filters.channel);
  }
  if (filters.after || filters.before) {
    // L5: these are interpolated into a PostgREST `.or()` filter string, so only a
    // canonical ISO timestamp (digits, `-`, `:`, `.`, `T`, `Z`) may ever reach it.
    const after = filters.after ? normalizeIsoBound(filters.after) : undefined;
    const before = filters.before ? normalizeIsoBound(filters.before) : undefined;
    if (after === null || before === null) {
      throw new Error("after/before must be ISO-8601 dates");
    }
    const clause = (col: string) => {
      const parts: string[] = [];
      if (after) parts.push(`${col}.gte.${after}`);
      if (before) parts.push(`${col}.lte.${before}`);
      return `and(${parts.join(",")})`;
    };
    query = query.or(`${clause("published_at")},${clause("scheduled_for")}`);
  }

  const [{ data, error, count }, channels] = await Promise.all([
    query,
    listContentChannels(sb),
  ]);
  if (error) throw new Error(error.message);

  const channelLabel = new Map(channels.map((c) => [c.id, c.label]));
  const raw = (data || []) as Array<Record<string, unknown>>;
  const items: MarketingContentListItem[] = raw.map((r) => {
    const connectionId = asStr(r.connection_id);
    return {
      id: asStr(r.id) || "",
      title: asStr(r.title),
      slug: asStr(r.slug),
      content_type: asStr(r.content_type),
      status: asStr(r.status),
      icp: asStr(r.icp),
      scheduled_for: asStr(r.scheduled_for),
      published_at: asStr(r.published_at),
      external_post_url: asStr(r.external_post_url),
      published_url: asStr(r.published_url),
      connection_id: connectionId,
      channel_label: connectionId ? channelLabel.get(connectionId) || null : null,
    };
  });

  const nextOffset = offset + raw.length;
  const hasMore = (count ?? 0) > nextOffset;

  return {
    items,
    total: count ?? null,
    returned: items.length,
    limit,
    offset,
    next_offset: nextOffset,
    has_more: hasMore,
    channels,
  };
}
