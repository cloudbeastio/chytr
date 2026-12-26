import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  CONTENT_STATUSES,
  CONTENT_TYPES,
  MARKETING_CONTENT_PAGE_LIMIT,
  listMarketingContent,
  normalizeIsoBound,
  type MarketingContentListFilters,
} from "@/lib/marketingContentList";

/**
 * GET /cockpit/api/marketing-content — paginated Marketing → Content feed
 * (Task 7b, T#######). See `lib/marketingContentList.ts`.
 *
 * Query params:
 * - status: comma-separated content_type status values (multi)
 * - type: comma-separated content_type values (multi)
 * - channel: user_provider_connections.id (single)
 * - after / before: ISO bounds, matched against published_at OR scheduled_for
 * - limit / offset: page controls (default 50)
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);

  const rawStatus = (url.searchParams.get("status") || "").trim();
  const statuses = rawStatus
    ? rawStatus
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is (typeof CONTENT_STATUSES)[number] =>
          (CONTENT_STATUSES as readonly string[]).includes(s),
        )
    : undefined;

  const rawType = (url.searchParams.get("type") || "").trim();
  const types = rawType
    ? rawType
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter((t): t is (typeof CONTENT_TYPES)[number] =>
          (CONTENT_TYPES as readonly string[]).includes(t),
        )
    : undefined;

  const channel = (url.searchParams.get("channel") || "").trim() || undefined;
  const rawAfter = (url.searchParams.get("after") || "").trim();
  const rawBefore = (url.searchParams.get("before") || "").trim();
  const after = rawAfter ? normalizeIsoBound(rawAfter) : undefined;
  const before = rawBefore ? normalizeIsoBound(rawBefore) : undefined;
  if (after === null || before === null) {
    return jsonErr("after/before must be ISO-8601 dates");
  }

  let limit = MARKETING_CONTENT_PAGE_LIMIT;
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

  const filters: MarketingContentListFilters = {
    statuses,
    types,
    channel,
    after,
    before,
    limit,
    offset,
  };

  try {
    const result = await listMarketingContent(auth.sb, filters);
    return jsonOk({ ok: true, ...result });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
