import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/icp-win-rate — win rate by ICP tier per quarter
 * (T####### Phase 2 item 10). Reads `icp_win_rate_by_tier_quarter_v`
 * (supabase/migrations/(earlier migration)) — deals with an
 * icp_tier snapshot, grouped by (tier, quarter), most recent quarter first.
 */
export type WinRateRow = {
  icp_tier: string | null;
  quarter: string | null;
  won: number;
  lost: number;
  closed_total: number;
  win_rate_pct: number | null;
};

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { data, error } = await auth.sb
    .from("icp_win_rate_by_tier_quarter_v")
    .select("icp_tier,quarter,won,lost,closed_total,win_rate_pct")
    .order("quarter", { ascending: false })
    .limit(200);
  if (error) return jsonErr(error.message, 500);

  const rows = (data || []) as WinRateRow[];
  return jsonOk({ ok: true, rows, total: rows.length });
}
