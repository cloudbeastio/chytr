import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RpcEnvelope = { ok?: boolean; error?: string; bindings?: unknown; grants?: unknown };

/** GET — capability_bindings_list + specialist_grants_list for project drawer reads. */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const projectId = (id ?? "").trim().toLowerCase();
  if (!UUID_RE.test(projectId)) {
    return jsonErr("id must be a uuid", 400);
  }

  try {
    const [bindingsRes, grantsRes] = await Promise.all([
      auth.sb.rpc("capability_bindings_list", {
        p_project_id: projectId,
        p_viewer: null,
      }),
      auth.sb.rpc("specialist_grants_list", {
        p_project_id: projectId,
        p_viewer: null,
      }),
    ]);

    if (bindingsRes.error) {
      const msg = bindingsRes.error.message || "capability_bindings_list failed";
      if (bindingsRes.error.code === "42883") {
        return jsonOk({
          ok: true,
          unavailable: ["capability_bindings_list"],
          bindings: [],
          grants: [],
        });
      }
      throw new Error(msg);
    }
    if (grantsRes.error) {
      const msg = grantsRes.error.message || "specialist_grants_list failed";
      if (grantsRes.error.code === "42883") {
        const bindingsBody = (bindingsRes.data ?? {}) as RpcEnvelope;
        return jsonOk({
          ok: true,
          unavailable: ["specialist_grants_list"],
          bindings: bindingsBody.bindings ?? [],
          grants: [],
        });
      }
      throw new Error(msg);
    }

    const bindingsBody = (bindingsRes.data ?? {}) as RpcEnvelope;
    const grantsBody = (grantsRes.data ?? {}) as RpcEnvelope;
    if (bindingsBody.ok === false) {
      return jsonErr(bindingsBody.error || "bindings_read_failed", 400);
    }
    if (grantsBody.ok === false) {
      return jsonErr(grantsBody.error || "grants_read_failed", 400);
    }

    return jsonOk({
      ok: true,
      bindings: bindingsBody.bindings ?? [],
      grants: grantsBody.grants ?? [],
    });
  } catch (e) {
    console.error("[projects/capabilities]", e);
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}