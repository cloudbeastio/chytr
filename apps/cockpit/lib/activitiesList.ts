/**
 * Activities list for Cockpit Relationships → Activities.
 *
 * Reads `public.activities` under the session JWT (RLS), enriches each row
 * with CRM links from `activity_links_v` (+ direct deal_id / project_id FKs)
 * and resolves display names for RelatedChips.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { safeLike } from "@/lib/mirrorListSearch";

export const ACTIVITIES_PAGE_LIMIT = 50;
export const ACTIVITIES_PAGE_MAX = 200;

export type ActivityLinkChip = {
  type: string;
  id: string;
  name: string;
};

export type ActivityListItem = {
  id: string;
  type: string;
  source: string | null;
  source_id: string | null;
  occurred_at: string | null;
  summary: string | null;
  quality_class: string | null;
  work_type: string | null;
  deal_id: string | null;
  project_id: string | null;
  domain_id: string | null;
  processing_status: string | null;
  links: ActivityLinkChip[];
};

export type ActivityListFilters = {
  /** Raw activities.type values (exact). Empty = all. */
  types?: string[];
  /** quality_class exact values. Empty = all. */
  quality?: string[];
  /** Case-insensitive summary substring. */
  q?: string;
  /** ISO lower bound on occurred_at (inclusive). */
  after?: string;
  /** ISO upper bound on occurred_at (exclusive). */
  before?: string;
  /**
   * Link presence filter applied after enrichment.
   * - all: no filter
   * - yes: at least one CRM link (or deal_id/project_id FK)
   * - no: no CRM links and no deal/project FK
   */
  linked?: "all" | "yes" | "no";
  /** Exact id — drawer lookup; skips date window. */
  id?: string;
  limit?: number;
  offset?: number;
};

/**
 * Hard cap: Activities never returns future-dated rows (calendar noise).
 * Callers may pass a tighter `before`; we take the earlier of the two.
 */
export function capBeforeNow(
  before: string | undefined,
  now = new Date(),
): string {
  const nowIso = now.toISOString();
  if (!before) return nowIso;
  const t = Date.parse(before);
  if (Number.isNaN(t) || t > now.getTime()) return nowIso;
  return before;
}

export type ActivityListResult = {
  activities: ActivityListItem[];
  total: number | null;
  returned: number;
  limit: number;
  offset: number;
  /** Pass as the next request's `offset` (accounts for linked-filter oversample). */
  next_offset: number;
  /** True when linked filter oversampled and may have more matches beyond returned. */
  has_more: boolean;
};

const EMAIL_TYPES = ["gmail_thread", "email"] as const;
const CALENDAR_TYPES = ["calendar_event"] as const;
const MEETING_TYPES = ["meeting_note", "wiki_meeting_brief"] as const;

/** Map UI type bucket → concrete activities.type values. */
export function typesForBucket(
  bucket: string | null | undefined,
): string[] | undefined {
  const b = (bucket || "").trim().toLowerCase();
  if (!b || b === "all") return undefined;
  if (b === "email") return [...EMAIL_TYPES];
  if (b === "calendar") return [...CALENDAR_TYPES];
  if (b === "meetings") return [...MEETING_TYPES];
  if (b === "other") {
    return ["topic", "story", "note", "account_merge"];
  }
  // Allow a single concrete type passthrough.
  return [b];
}

function asStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function clampLimit(n: number | undefined): number {
  if (n == null || !Number.isFinite(n)) return ACTIVITIES_PAGE_LIMIT;
  return Math.max(1, Math.min(ACTIVITIES_PAGE_MAX, Math.floor(n)));
}

type LinkRow = {
  activity_id: string;
  target_type: string;
  target_id: string;
};

async function loadLinksForActivities(
  sb: SupabaseClient,
  activityIds: string[],
): Promise<Map<string, LinkRow[]>> {
  const out = new Map<string, LinkRow[]>();
  if (!activityIds.length) return out;

  // PostgREST `.in()` caps; chunk to stay safe.
  const CHUNK = 200;
  for (let i = 0; i < activityIds.length; i += CHUNK) {
    const slice = activityIds.slice(i, i + CHUNK);
    const { data, error } = await sb
      .from("activity_links_v")
      .select("activity_id,target_type,target_id")
      .in("activity_id", slice)
      .limit(2000);
    if (error) {
      console.error("activitiesList.links", error.message);
      continue;
    }
    for (const row of data || []) {
      const aid = asStr((row as { activity_id?: unknown }).activity_id);
      const typ = asStr((row as { target_type?: unknown }).target_type);
      const tid = asStr((row as { target_id?: unknown }).target_id);
      if (!aid || !typ || !tid) continue;
      const list = out.get(aid) || [];
      list.push({ activity_id: aid, target_type: typ, target_id: tid });
      out.set(aid, list);
    }
  }
  return out;
}

type NameTable =
  | "contacts"
  | "accounts"
  | "deals"
  | "projects"
  | "campaigns"
  | "custom_domains";

const TARGET_TABLE: Record<string, NameTable> = {
  contact: "contacts",
  account: "accounts",
  deal: "deals",
  project: "projects",
  campaign: "campaigns",
  custom_domain: "custom_domains",
};

async function resolveLinkNames(
  sb: SupabaseClient,
  links: LinkRow[],
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!links.length) return names;

  const byTable = new Map<NameTable, Set<string>>();
  for (const l of links) {
    const table = TARGET_TABLE[l.target_type];
    if (!table) continue;
    if (!byTable.has(table)) byTable.set(table, new Set());
    byTable.get(table)!.add(l.target_id);
  }

  await Promise.all(
    [...byTable.entries()].map(async ([table, ids]) => {
      const idList = [...ids];
      if (!idList.length) return;
      let select = "id,name";
      if (table === "contacts") select = "id,full_name,email";
      if (table === "custom_domains") select = "id,name";

      const CHUNK = 200;
      for (let i = 0; i < idList.length; i += CHUNK) {
        const slice = idList.slice(i, i + CHUNK);
        // Dynamic select string → untyped rows; cast via unknown.
        const { data, error } = await sb
          .from(table)
          .select(select)
          .in("id", slice);
        if (error) {
          console.error("activitiesList.names", table, error.message);
          continue;
        }
        for (const row of (data || []) as unknown as Array<Record<string, unknown>>) {
          const id = asStr(row.id);
          if (!id) continue;
          let label: string | null = null;
          if (table === "contacts") {
            label = asStr(row.full_name) || asStr(row.email);
          } else {
            label = asStr(row.name);
          }
          if (label) names.set(`${table}:${id}`, label);
        }
      }
    }),
  );

  return names;
}

function chipsForActivity(
  activityId: string,
  row: {
    deal_id: string | null;
    project_id: string | null;
  },
  linkRows: LinkRow[],
  names: Map<string, string>,
): ActivityLinkChip[] {
  const chips: ActivityLinkChip[] = [];
  const seen = new Set<string>();

  const push = (type: string, id: string, fallback: string) => {
    const key = `${type}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const table = TARGET_TABLE[type];
    const name =
      (table && names.get(`${table}:${id}`)) || fallback;
    chips.push({ type, id, name });
  };

  for (const l of linkRows) {
    if (l.activity_id !== activityId) continue;
    push(l.target_type, l.target_id, l.target_type);
  }
  if (row.deal_id) push("deal", row.deal_id, "deal");
  if (row.project_id) push("project", row.project_id, "project");

  return chips;
}

/**
 * List activities newest-first with optional filters + CRM link enrichment.
 */
export async function listActivities(
  sb: SupabaseClient,
  filters: ActivityListFilters = {},
): Promise<ActivityListResult> {
  const limit = clampLimit(filters.limit);
  const offset = Math.max(0, Math.floor(filters.offset || 0));
  const linked = filters.linked || "all";

  // When filtering by link presence we oversample then trim — PostgREST can't
  // express "has rows in activity_links_v" without a dedicated RPC.
  const fetchLimit = linked === "all" ? limit : Math.min(ACTIVITIES_PAGE_MAX, limit * 4);
  const fetchOffset = linked === "all" ? offset : offset;

  let query = sb
    .from("activities")
    .select(
      "id,type,source,source_id,occurred_at,summary,quality_class,work_type,deal_id,project_id,domain_id,processing_status",
      { count: "exact" },
    )
    .order("occurred_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .range(fetchOffset, fetchOffset + fetchLimit - 1);

  if (filters.id) {
    query = query.eq("id", filters.id);
  } else {
    if (filters.types?.length) {
      query = query.in("type", filters.types);
    }
    if (filters.quality?.length) {
      query = query.in("quality_class", filters.quality);
    }
    if (filters.q) {
      const needle = safeLike(filters.q);
      query = query.ilike("summary", `%${needle}%`);
    }
    if (filters.after) {
      query = query.gte("occurred_at", filters.after);
    }
    // Always exclude future events (the operator, 2026-08-13) — even on range=all.
    query = query.lt("occurred_at", capBeforeNow(filters.before));
  }

  const { data, error, count } = await query;
  if (error) throw new Error(error.message);

  const raw = (data || []) as Array<Record<string, unknown>>;
  const ids = raw.map((r) => asStr(r.id)).filter((x): x is string => Boolean(x));
  const linkMap = await loadLinksForActivities(sb, ids);

  // Collect FK link rows so name resolution covers deal_id/project_id too.
  const allLinkRows: LinkRow[] = [];
  for (const id of ids) {
    allLinkRows.push(...(linkMap.get(id) || []));
  }
  for (const r of raw) {
    const id = asStr(r.id);
    if (!id) continue;
    const dealId = asStr(r.deal_id);
    const projectId = asStr(r.project_id);
    if (dealId) {
      allLinkRows.push({
        activity_id: id,
        target_type: "deal",
        target_id: dealId,
      });
    }
    if (projectId) {
      allLinkRows.push({
        activity_id: id,
        target_type: "project",
        target_id: projectId,
      });
    }
  }
  const names = await resolveLinkNames(sb, allLinkRows);

  let activities: ActivityListItem[] = raw.map((r) => {
    const id = asStr(r.id) || "";
    const dealId = asStr(r.deal_id);
    const projectId = asStr(r.project_id);
    const links = chipsForActivity(
      id,
      { deal_id: dealId, project_id: projectId },
      linkMap.get(id) || [],
      names,
    );
    return {
      id,
      type: asStr(r.type) || "activity",
      source: asStr(r.source),
      source_id: asStr(r.source_id),
      occurred_at: asStr(r.occurred_at),
      summary: asStr(r.summary),
      quality_class: asStr(r.quality_class),
      work_type: asStr(r.work_type),
      deal_id: dealId,
      project_id: projectId,
      domain_id: asStr(r.domain_id),
      processing_status: asStr(r.processing_status),
      links,
    };
  });

  if (linked === "yes") {
    activities = activities.filter((a) => a.links.length > 0);
  } else if (linked === "no") {
    activities = activities.filter((a) => a.links.length === 0);
  }

  const trimmed = activities.slice(0, limit);
  // Advance past every row we scanned (not just matches) so linked=yes/no
  // pagination does not re-read the same oversample window.
  const nextOffset = fetchOffset + raw.length;
  const hasMore =
    linked === "all"
      ? (count ?? 0) > nextOffset
      : activities.length > limit || raw.length >= fetchLimit;

  return {
    activities: trimmed,
    total: linked === "all" ? count : null,
    returned: trimmed.length,
    limit,
    offset,
    next_offset: nextOffset,
    has_more: hasMore,
  };
}
