import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/icp-fit-intent — the Fit x Intent 2x2 (T####### Phase 2
 * item 9). Reads `account_fit_intent_v`
 * (supabase/migrations/(earlier migration)), one row per
 * account that has ever been scored (icp_tier IS NOT NULL) with its current
 * decaying intent_level computed at read time.
 */
export type FitIntentRow = {
  account_id: string;
  name: string | null;
  slug: string | null;
  icp_tier: string | null;
  fit_score: number | null;
  intent_level: string | null;
  intent_score: number | null;
};

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { data, error } = await auth.sb
    .from("account_fit_intent_v")
    .select("account_id,name,slug,icp_tier,fit_score,intent_level,intent_score")
    .order("fit_score", { ascending: false, nullsFirst: false })
    .limit(500);
  if (error) return jsonErr(error.message, 500);

  const rows = (data || []) as FitIntentRow[];
  return jsonOk({ ok: true, rows, total: rows.length });
}
