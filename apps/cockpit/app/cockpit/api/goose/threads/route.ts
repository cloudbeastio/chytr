// POST /cockpit/api/goose/threads (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid } from "@/lib/goose/server";

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  if (!isUuid(body.source_message_id)) return jsonErr("source_message_id must be a uuid");
  const source_message_id = body.source_message_id;

  const title =
    typeof body.title === "string" && body.title.trim().length > 0
      ? body.title.trim().slice(0, 200)
      : null;

  const purpose =
    typeof body.purpose === "string" && body.purpose.trim().length > 0
      ? body.purpose.trim().slice(0, 4000)
      : null;

  const { data, error } = await auth.sb.rpc("goose_thread_spin_off", {
    p_actor: null,
    p_source_message_id: source_message_id,
    p_title: title,
    p_purpose: purpose,
    p_started_by: "user",
  });

  if (error) return gooseRpcError(error, "goose_thread_spin_off failed");

  if (typeof data !== "string") return jsonErr("goose_thread_spin_off returned no id", 500);

  return jsonOk({ ok: true, thread_id: data });
}
