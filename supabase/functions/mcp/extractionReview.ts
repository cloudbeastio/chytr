/**
 * Extraction verdicts go through resolve_approval so a cbpat_ (service role,
 * no session) is an attributed agent. A direct approvals.status update is
 * refused by trg_approvals_zz_resolve_chokepoint.
 */

type RpcResult = { data: unknown; error: { message: string } | null };

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>;
};

export function extractionActor(patOwnerUserId: string | null, authUserId: string | null): string {
  return `mcp:${patOwnerUserId ?? authUserId ?? "unknown"}`;
}

export async function resolveExtractionDecision(
  sb: RpcClient,
  args: { id: string; status: string; notes: string | null; actor: string },
): Promise<unknown> {
  const { data, error } = await sb.rpc("resolve_approval", {
    p_id: args.id,
    p_status: args.status,
    p_notes: args.notes,
    p_actor: args.actor,
    p_actor_kind: "agent",
  });
  if (error) throw error;
  return data;
}

export async function setExtractionThreshold(
  sb: RpcClient,
  actionType: string,
  threshold: number,
  actorId: string | null,
): Promise<unknown> {
  if (!actorId) {
    throw new Error("extraction_threshold_set: actor required");
  }
  const { data, error } = await sb.rpc("extraction_threshold_set", {
    p_action_type: actionType,
    p_threshold: threshold,
    p_actor: actorId,
  });
  if (error) throw error;
  return data;
}
