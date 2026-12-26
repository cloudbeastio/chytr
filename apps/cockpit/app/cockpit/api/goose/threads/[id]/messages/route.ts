// POST /cockpit/api/goose/threads/[id]/messages (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid, parseContextRef } from "@/lib/goose/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonErr("thread id must be a uuid");

  const body = await readJson<Record<string, unknown>>(request);
  if (body === null || !isObject(body)) return jsonErr("invalid request body");

  const client_msg_id = body.client_msg_id;
  if (!isUuid(client_msg_id)) return jsonErr("client_msg_id must be a uuid");

  const content = body.content;
  if (typeof content !== "string" || content.trim().length < 1) return jsonErr("content is required");
  if (content.trim().length > 4000) return jsonErr("content exceeds 4000 characters", 413);

  const context = parseContextRef(body.context);
  if (context === null) return jsonErr("invalid context");

  const source = typeof body.source === "string" ? body.source.slice(0, 40) : "typed";

  const { data, error } = await auth.sb.rpc("goose_thread_reply", {
    p_actor: null,
    p_thread_id: id,
    p_client_msg_id: client_msg_id,
    p_content: content.trim(),
    p_parts: [],
    p_context: context,
    p_source: source,
  });
  if (error) return gooseRpcError(error, "goose_thread_reply failed");

  const r = isObject(data) ? data : {};
  return jsonOk({
    ok: true,
    message_id: typeof r.message_id === "string" ? r.message_id : null,
    run_id: typeof r.run_id === "string" ? r.run_id : null,
    merged: r.merged === true,
  });
}
