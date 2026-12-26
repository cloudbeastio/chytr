import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { MetricCatalogItem } from "@/lib/goals";

const SELECT_COLS =
  "key,version,name,owning_role,source_tables,unit,direction,kind,filter_schema,drilldown_note,availability,blocked_reason,provisional,provisional_note";

function toItem(row: Record<string, unknown>): MetricCatalogItem {
  return {
    key: String(row.key),
    version: Number(row.version ?? 1),
    name: String(row.name ?? row.key),
    owning_role: row.owning_role as MetricCatalogItem["owning_role"],
    source_tables: Array.isArray(row.source_tables) ? (row.source_tables as string[]) : [],
    unit: String(row.unit ?? "count"),
    direction: row.direction === "down" ? "down" : "up",
    kind: String(row.kind ?? "code_defined"),
    filter_schema:
      row.filter_schema && typeof row.filter_schema === "object"
        ? (row.filter_schema as Record<string, unknown>)
        : {},
    drilldown_note: typeof row.drilldown_note === "string" ? row.drilldown_note : null,
    availability: row.availability === "not_yet_available" ? "not_yet_available" : "available",
    blocked_reason: typeof row.blocked_reason === "string" ? row.blocked_reason : null,
    provisional: row.provisional === true,
    provisional_note: typeof row.provisional_note === "string" ? row.provisional_note : null,
  };
}

/** GET /cockpit/api/goals/metrics — latest catalog row per key. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const role = (url.searchParams.get("owning_role") || "").trim();
  const availability = (url.searchParams.get("availability") || "").trim();
  const key = (url.searchParams.get("key") || "").trim();

  let q = auth.sb.from("metric_catalog").select(SELECT_COLS).order("key").order("version", { ascending: false });
  if (role) q = q.eq("owning_role", role);
  if (availability) q = q.eq("availability", availability);
  if (key) q = q.eq("key", key);

  const { data, error } = await q;
  if (error) return jsonErr(error.message, 500);

  const latest = new Map<string, MetricCatalogItem>();
  for (const row of data || []) {
    const item = toItem(row as Record<string, unknown>);
    if (!latest.has(item.key)) latest.set(item.key, item);
  }
  const items = [...latest.values()];
  return jsonOk({ ok: true, items, total: items.length });
}
