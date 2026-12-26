// POST /cockpit/api/goose/voice/tool (T#######) — owner-authed Goose tool execution for voice.
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { executeGooseVoiceTool } from "@/lib/goose/voiceToolExecute";
import { isObject, isUuid, parseContextRef } from "@/lib/goose/server";

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const name = body.name;
  if (typeof name !== "string" || !name.trim()) return jsonErr("name is required");

  const context = parseContextRef(body.context);
  if (!context) return jsonErr("invalid context");

  const rawSurface = body.surface;
  const surface: "page" | "drawer" | "approval" | "task_card" | "voice" =
    rawSurface === "page" ||
    rawSurface === "drawer" ||
    rawSurface === "approval" ||
    rawSurface === "task_card" ||
    rawSurface === "voice"
      ? rawSurface
      : "voice";

  let approvalId: string | null = null;
  if (body.approval_id != null) {
    if (!isUuid(body.approval_id)) return jsonErr("approval_id must be a uuid");
    approvalId = body.approval_id;
  }

  let threadId = typeof body.thread_id === "string" && isUuid(body.thread_id) ? body.thread_id : null;
  const sourceMessageId =
    typeof body.source_message_id === "string" && isUuid(body.source_message_id) ? body.source_message_id : null;
  const toolCallId = typeof body.tool_call_id === "string" && body.tool_call_id.length <= 120 ? body.tool_call_id : null;

  if (!threadId) {
    const { gooseWriter, loadActor } = await import("@/lib/goose/engine/actor");
    const actor = await loadActor(auth.user.id);
    threadId = await gooseWriter(actor).mainEnsure();
  }

  const out = await executeGooseVoiceTool({
    sb: auth.sb,
    userId: auth.user.id,
    name: name.trim(),
    args: body.args,
    context,
    surface,
    approvalId,
    threadId,
    sourceMessageId,
    toolCallId,
  });

  if (!out.ok) {
    const status = out.wallDenied ? 403 : 400;
    return jsonErr(out.message, status);
  }

  return jsonOk({
    ok: true,
    message: out.message,
    result: out.result,
    effects: out.effects,
  });
}