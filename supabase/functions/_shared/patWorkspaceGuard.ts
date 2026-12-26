/**
 * PAT workspace boundary (T#######).
 *
 * A personal access token is bound to one workspace at issuance
 * (`api_tokens.workspace_id`). Callers never supply that workspace:
 * tool args named workspace_id / p_workspace_id are rejected, and RPCs
 * receive the id resolved from the token (or null for a non-PAT session,
 * which keeps the pre-binding fallback). A PAT with no binding fails closed.
 */

export type PatWorkspaceRejection = { error: "workspace_id_forbidden"; message: string };

const SUPPLIED_KEYS = ["workspace_id", "p_workspace_id"] as const;

/** True when the tool args try to name a workspace. Presence is enough — the value is ignored. */
export function patArgsSupplyWorkspace(
  args: Record<string, unknown> | null | undefined,
): boolean {
  if (!args) return false;
  return SUPPLIED_KEYS.some((key) => Object.prototype.hasOwnProperty.call(args, key));
}

/**
 * PAT requests may not carry a workspace argument. Non-PAT (OAuth / session)
 * callers are unchanged — this guard is the token boundary, not member RLS.
 */
export function rejectPatSuppliedWorkspace(
  isPat: boolean,
  args: Record<string, unknown> | null | undefined,
): PatWorkspaceRejection | null {
  if (!isPat || !patArgsSupplyWorkspace(args)) return null;
  return {
    error: "workspace_id_forbidden",
    message: "workspace is bound to the token; do not pass workspace_id",
  };
}

export type RpcWorkspace =
  | { ok: true; workspaceId: string | null }
  | { ok: false; error: "workspace_unbound"; message: string };

/**
 * Workspace argument for a service-role RPC.
 * - no PAT (OAuth): null, so existing single-tenant fallbacks stay
 * - PAT with a binding: that id, never the tool args
 * - PAT without a binding: fail closed (do not pass null — null falls through
 *   to the Chytr default inside cockpit_flow_start and its siblings)
 */
export function rpcWorkspaceForCaller(
  patId: string | null | undefined,
  patWorkspaceId: string | null | undefined,
): RpcWorkspace {
  if (!patId) return { ok: true, workspaceId: null };
  if (!patWorkspaceId) {
    return { ok: false, error: "workspace_unbound", message: "token has no workspace binding" };
  }
  return { ok: true, workspaceId: patWorkspaceId };
}
