// POST /cockpit/api/goose/show (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { SHOW_SPECS, validateShowPayload, type ShowFilterDef } from "@/lib/goose/showSpec";
import { gooseRpcError, gooseWallKept } from "@/lib/goose/server";

const SHOW_CANDIDATES = 200;
const SHOW_LIMIT = 50;

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<unknown>(request);
  const checked = validateShowPayload(body);
  if (!checked.ok) return jsonErr(checked.error, 400);

  const spec = SHOW_SPECS[checked.payload.key];

  let query = auth.sb.from(spec.table).select(spec.columns.join(", "));

  for (const [name, value] of Object.entries(checked.payload.filters)) {
    const def: ShowFilterDef | undefined = spec.filters[name];
    if (!def) continue;
    switch (def.op) {
      case "eq":
        query = query.eq(def.column, value as string | number | boolean);
        break;
      case "ilike":
        query = query.ilike(def.column, `%${escapeLike(String(value))}%`);
        break;
      case "in":
        query = query.in(def.column, Array.isArray(value) ? value : [String(value)]);
        break;
      case "gte":
        query = query.gte(def.column, value as string | number);
        break;
      case "lte":
        query = query.lte(def.column, value as string | number);
        break;
    }
  }

  const ids = (checked.payload.record_refs ?? [])
    .filter((r) => r.table === spec.table)
    .map((r) => r.id);
  if (ids.length > 0) {
    query = query.in("id", ids);
  }

  const { data, error } = await query
    .order(spec.orderBy.column, { ascending: spec.orderBy.ascending })
    .limit(SHOW_CANDIDATES);
  if (error) return jsonErr(error.message, 500);

  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  const candidateIds = rows.map((r) => String(r.id));

  // Review finding 2: RLS is not the wall. goose_wall_filter keeps only rows this person may see
  // through Goose (visible, and inside the member's allowed_domains). Fail closed: no wall answer, no rows.
  const wall = await gooseWallKept(auth.sb, spec.table, candidateIds);
  if (!wall.ok) return gooseRpcError(wall.error, "goose_wall_filter failed");
  const kept = wall.kept;

  const visible = rows.filter((r) => kept.has(String(r.id))).slice(0, SHOW_LIMIT);

  return jsonOk({
    ok: true,
    key: checked.payload.key,
    columns: [...spec.columns],
    rows: visible,
  });
}
