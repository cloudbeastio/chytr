import { jsonErr, requireUser } from "@/lib/api/http";
import { resolveWorkspaceId } from "@/lib/workflows";
import { registryFailStatus } from "@/lib/workflowTrigger";

type Authed = Extract<Awaited<ReturnType<typeof requireUser>>, { ok: true }>;

export type RegistryCtx =
  | { ok: true; auth: Authed; workspaceId: string }
  | { ok: false; response: Response };

/**
 * Session user + workspace (session membership / `x-workspace` header, same
 * resolver as the Phase A dry-run route). A body `workspace_id` is the caller's
 * job to refuse via `refuseBodyWorkspace`.
 */
export async function requireRegistryCtx(request: Request): Promise<RegistryCtx> {
  const auth = await requireUser();
  if (!auth.ok) return { ok: false, response: auth.response };
  try {
    const ws = await resolveWorkspaceId(auth.sb, auth.user.id, {
      header: request.headers.get("x-workspace"),
    });
    if (!ws) return { ok: false, response: jsonErr("workspace not found", 404) };
    return { ok: true, auth, workspaceId: ws };
  } catch (e) {
    return {
      ok: false,
      response: jsonErr(e instanceof Error ? e.message : String(e), 500),
    };
  }
}

export function refuseBodyWorkspace(body: Record<string, unknown> | null): Response | null {
  if (body && "workspace_id" in body) return jsonErr("workspace_id_forbidden", 400);
  return null;
}

/** Run an RPC and normalise `{ok:false,error}` / transport errors into a Response. */
export async function callRegistryRpc(
  ctx: Extract<RegistryCtx, { ok: true }>,
  fn: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  try {
    const { data, error } = await ctx.auth.sb.rpc(fn, args);
    if (error) {
      return { ok: false, response: jsonErr(error.message, registryFailStatus(error.message)) };
    }
    const r = (data ?? {}) as Record<string, unknown>;
    if (r.ok === false) {
      const err = String(r.error ?? "rpc_failed");
      return {
        ok: false,
        response: Response.json(
          { ok: false, error: err, ...(r.details !== undefined ? { details: r.details } : {}) },
          { status: registryFailStatus(err) },
        ),
      };
    }
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, response: jsonErr(e instanceof Error ? e.message : String(e), 500) };
  }
}
