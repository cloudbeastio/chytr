// POST /cockpit/api/goose/voice/turn (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { NextResponse } from "next/server";
import { gooseRpcError, isObject, isUuid, parseContextRef } from "@/lib/goose/server";

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const client_msg_id = body.client_msg_id;
  if (!isUuid(client_msg_id)) return jsonErr("client_msg_id must be a uuid");

  const role = body.role;
  if (role !== "user" && role !== "assistant") return jsonErr("role must be user or assistant");

  const text = body.text;
  if (typeof text !== "string") return jsonErr("text is required");
  if (text.length > 8000) return jsonErr("text exceeds 8000 characters", 413);

  const context = parseContextRef(body.context);
  if (!context) return jsonErr("invalid context");

  const rawSurface = body.surface;
  const surface: "page" | "drawer" | "approval" | "task_card" | "voice" =
    rawSurface === "page" || rawSurface === "drawer" || rawSurface === "approval" || rawSurface === "task_card" || rawSurface === "voice"
      ? rawSurface
      : "voice";

  const seconds =
    typeof body.seconds === "number" && Number.isFinite(body.seconds)
      ? Math.max(0, Math.min(600, Math.round(body.seconds)))
      : 0;

  const { data, error } = await auth.sb.rpc("goose_voice_turn", {
    p_actor: null,
    p_client_msg_id: client_msg_id,
    p_role: role,
    p_text: text,
    p_context: context,
    p_surface: surface,
    p_seconds: seconds,
  });
  if (error) return gooseRpcError(error, "goose_voice_turn failed");

  const r = isObject(data) ? data : {};
  const remaining_voice_seconds = typeof r.remaining_voice_seconds === "number" ? r.remaining_voice_seconds : 0;

  if (r.ok !== true) {
    return NextResponse.json(
      { ok: false, error: typeof r.reason === "string" ? r.reason : "voice_budget", remaining_voice_seconds: 0 },
      { status: 429 },
    );
  }

  return jsonOk({
    ok: true,
    message_id: typeof r.message_id === "string" ? r.message_id : null,
    remaining_voice_seconds,
  });
}
