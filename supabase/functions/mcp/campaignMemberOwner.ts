/**
 * Resolve owner_user_id for campaign_members inserts.
 * PAT MCP uses the service-role client, so auth.uid() is null.
 * Prefer the MCP token user; fall back to the campaign owner.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

function nonEmpty(v: string | null | undefined): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s.length > 0 ? s : null;
}

/** Pure owner pick: MCP token user, then campaign owner. */
export function pickCampaignMemberOwner(
  patOwnerUserId: string | null | undefined,
  authUserId: string | null | undefined,
  campaignOwnerUserId: string | null | undefined,
): string | null {
  return nonEmpty(patOwnerUserId) ?? nonEmpty(authUserId) ?? nonEmpty(campaignOwnerUserId);
}

export async function resolveCampaignMemberOwner(opts: {
  sb: SupabaseClient;
  campaignId: string;
  patOwnerUserId: string | null;
  authUserId: string | null;
}): Promise<string> {
  const fromAuth = pickCampaignMemberOwner(opts.patOwnerUserId, opts.authUserId, null);
  if (fromAuth) return fromAuth;

  const { data, error } = await opts.sb
    .from("campaigns")
    .select("owner_user_id")
    .eq("id", opts.campaignId)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  const fromCampaign = pickCampaignMemberOwner(
    null,
    null,
    (data as { owner_user_id?: string | null } | null)?.owner_user_id,
  );
  if (fromCampaign) return fromCampaign;
  throw new Error("owner_user_id unresolved: MCP auth and campaign owner both null");
}
