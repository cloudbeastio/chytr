import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  ACTIVITIES_PAGE_LIMIT,
  capBeforeNow,
  listActivities,
  typesForBucket,
  type ActivityListFilters,
} from "@/lib/activitiesList";
import { parseSearchQ } from "@/lib/mirrorListSearch";
import {
  activityDateTabRange,
  parseActivityDateTab,
} from "@/lib/timelineFormat";

/**
 * GET /cockpit/api/activities — paginated activities feed for Relationships.
 *
 * Query params:
 * - type / bucket: `all|email|calendar|meetings|other` or a concrete activities.type
 * - types: comma-separated concrete types (overrides bucket when set)
 * - quality: comma-separated quality_class values
 * - q: summary substring
 * - range: `today|this_week|this_month|all` (Pacific; default today) — sets
 *   after/before unless both are supplied explicitly
 * - after / before: ISO occurred_at bounds (override range when both set)
 * - linked: `all|yes|no`
 * - limit / offset: page controls (default 50)
 *
 * Future `occurred_at` rows are always excluded (capped at now).
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const q = parseSearchQ(url);

  const rawTypes = (url.searchParams.get("types") || "").trim();
  const bucket = (url.searchParams.get("type") || url.searchParams.get("bucket") || "")
    .trim()
    .toLowerCase();
  const types = rawTypes
    ? rawTypes
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
    : typesForBucket(bucket);

  const rawQuality = (url.searchParams.get("quality") || "").trim();
  const quality = rawQuality
    ? rawQuality
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
    : undefined;

  const linkedRaw = (url.searchParams.get("linked") || "all").trim().toLowerCase();
  const linked: ActivityListFilters["linked"] =
    linkedRaw === "yes" || linkedRaw === "no" ? linkedRaw : "all";

  const rangeTab = parseActivityDateTab(url.searchParams.get("range"));
  const afterRaw = (url.searchParams.get("after") || "").trim();
  const beforeRaw = (url.searchParams.get("before") || "").trim();
  let after = afterRaw || undefined;
  let before = beforeRaw || undefined;
  // Explicit after+before wins; otherwise derive from range tab (Pacific).
  if (!afterRaw && !beforeRaw) {
    const bounds = activityDateTabRange(rangeTab);
    if (bounds) {
      after = bounds.start.toISOString();
      before = bounds.end.toISOString();
    }
  }
  // Hard cap — never return future calendar/email rows.
  before = capBeforeNow(before);

  let limit = ACTIVITIES_PAGE_LIMIT;
  const rawLimit = url.searchParams.get("limit");
  if (rawLimit !== null && rawLimit !== "") {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) {
      return jsonErr("limit must be a positive integer");
    }
    limit = n;
  }

  let offset = 0;
  const rawOffset = url.searchParams.get("offset");
  if (rawOffset !== null && rawOffset !== "") {
    const n = Number(rawOffset);
    if (!Number.isInteger(n) || n < 0) {
      return jsonErr("offset must be a non-negative integer");
    }
    offset = n;
  }

  const id = (url.searchParams.get("id") || "").trim();

  try {
    const result = await listActivities(auth.sb, {
      id: id || undefined,
      types: id ? undefined : types,
      quality: id ? undefined : quality,
      q: id ? undefined : q || undefined,
      after: id ? undefined : after,
      before: id ? undefined : before,
      linked: id ? "all" : linked,
      limit: id ? 1 : limit,
      offset: id ? 0 : offset,
    });
    return jsonOk({
      ok: true,
      range: rangeTab,
      after: after ?? null,
      before: before ?? null,
      ...result,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
