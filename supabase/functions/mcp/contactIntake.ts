/**
 * T####### — argument builder for the contact_intake MCP tool.
 *
 * A PAT call runs on the service-role client, so auth.uid() is null inside
 * contact_intake_create. The RPC then accepts p_owner_user_id (the PAT's
 * owner, resolved by the MCP server from the token). It is never read from
 * tool args. An OAuth caller is signed in; auth.uid() wins there, so
 * p_owner_user_id is left null.
 */

function str(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
}

export function contactIntakeRpcArgs(
  args: Record<string, unknown>,
  patOwnerUserId: string | null | undefined,
  _authUserId: string | null | undefined,
): Record<string, unknown> {
  const metadata = args.metadata && typeof args.metadata === "object" && !Array.isArray(args.metadata)
    ? args.metadata
    : {};
  return {
    p_email: String(args.email ?? ""),
    p_company_name: String(args.company_name ?? ""),
    p_full_name: str(args.full_name),
    p_campaign_id: str(args.campaign_id),
    p_metadata: metadata,
    p_owner_user_id: str(patOwnerUserId),
    p_member_id: str(args.member_id),
  };
}
