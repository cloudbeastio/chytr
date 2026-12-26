// GET /cockpit/api/goose/stream (T#######, design §5.3)
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { gooseRpcError, loadRankedApprovals, parseContextParam, toMessageRow } from "@/lib/goose/server";
import type { GooseMessageRow } from "@/lib/goose/contracts";

const PAGE = 50;

export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const scope: "record" | "all" = url.searchParams.get("scope") === "record" ? "record" : "all";

  const ctx = parseContextParam(url.searchParams.get("context"));
  if (scope === "record" && ctx === null) return jsonErr("context must be table:id");

  const rawQ = url.searchParams.get("q");
  const q = rawQ ? (rawQ.trim().slice(0, 200) || null) : null;

  const before = url.searchParams.get("before");
  if (before !== null && Number.isNaN(Date.parse(before))) return jsonErr("before must be an ISO timestamp");

  const { data, error } = await auth.sb.rpc("goose_history", {
    p_scope: scope,
    p_context_table: scope === "record" && ctx ? ctx.table : null,
    p_context_id: scope === "record" && ctx ? ctx.id : null,
    p_query: q,
    p_before: before,
    p_limit: PAGE,
  });
  if (error) return gooseRpcError(error, "goose_history failed");

  const rows: unknown[] = Array.isArray(data) ? data : [];
  const desc: GooseMessageRow[] = rows
    .map((r) => toMessageRow(r))
    .filter((r): r is GooseMessageRow => r !== null);

  const next_before = rows.length === PAGE && desc.length > 0 ? desc[desc.length - 1].created_at : null;
  const messages = [...desc].reverse();

  let approvals: { top: Awaited<ReturnType<typeof loadRankedApprovals>>; more_count: number };
  try {
    const ranked = await loadRankedApprovals(auth.sb, auth.user.id, ctx);
    approvals = { top: ranked.slice(0, 5), more_count: Math.max(0, ranked.length - 5) };
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }

  return jsonOk({ ok: true, messages, approvals, next_before });
}
