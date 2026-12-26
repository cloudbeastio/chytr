// POST /cockpit/api/goose/memory/[id]/decide (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid } from "@/lib/goose/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonErr("memory id must be a uuid");

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  if (typeof body.keep !== "boolean") return jsonErr("keep must be true or false");

  const domain = typeof body.domain === "string" && body.domain.trim() ? body.domain.trim() : null;

  const { error } = await auth.sb.rpc("goose_memory_decide", {
    p_actor: null,
    p_id: id,
    p_keep: body.keep,
    p_domain: domain,
  });
  if (error) return gooseRpcError(error, "goose_memory_decide failed");

  return jsonOk({ ok: true });
}
