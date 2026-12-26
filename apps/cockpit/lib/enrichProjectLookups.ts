import type { SupabaseClient } from "@supabase/supabase-js";

type WithProjectLookups = {
  deal_id?: string | null;
  campaign_id?: string | null;
};

/**
 * Attach deal_name / campaign_name for project list cards so RelatedChips
 * can label those pills. cockpit_projects_list ships the ids only.
 */
export async function enrichProjectLookups<T extends WithProjectLookups>(
  sb: SupabaseClient,
  rows: T[],
): Promise<
  Array<T & { deal_name?: string | null; campaign_name?: string | null }>
> {
  if (!rows.length) return rows;

  const dealIds = new Set<string>();
  const campIds = new Set<string>();
  for (const r of rows) {
    if (typeof r.deal_id === "string" && r.deal_id) dealIds.add(r.deal_id);
    if (typeof r.campaign_id === "string" && r.campaign_id) {
      campIds.add(r.campaign_id);
    }
  }
  if (dealIds.size === 0 && campIds.size === 0) {
    return rows.map((r) => ({
      ...r,
      deal_name: null,
      campaign_name: null,
    }));
  }

  const [dealsRes, campsRes] = await Promise.all([
    dealIds.size
      ? sb.from("deals").select("id,name").in("id", [...dealIds])
      : Promise.resolve({ data: [] as Array<{ id: string; name: string | null }>, error: null }),
    campIds.size
      ? sb.from("campaigns").select("id,name").in("id", [...campIds])
      : Promise.resolve({ data: [] as Array<{ id: string; name: string | null }>, error: null }),
  ]);

  if (dealsRes.error) {
    console.error("enrichProjectLookups.deals:", dealsRes.error.message);
  }
  if (campsRes.error) {
    console.error("enrichProjectLookups.campaigns:", campsRes.error.message);
  }

  const dealById = new Map<string, string>();
  for (const d of dealsRes.data ?? []) {
    if (d?.id && d.name) dealById.set(String(d.id), String(d.name));
  }
  const campById = new Map<string, string>();
  for (const c of campsRes.data ?? []) {
    if (c?.id && c.name) campById.set(String(c.id), String(c.name));
  }

  return rows.map((r) => ({
    ...r,
    deal_name:
      typeof r.deal_id === "string" ? dealById.get(r.deal_id) ?? null : null,
    campaign_name:
      typeof r.campaign_id === "string"
        ? campById.get(r.campaign_id) ?? null
        : null,
  }));
}
