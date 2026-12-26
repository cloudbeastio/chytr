// POST /cockpit/api/goose/voice/brief (T#######, design §5.3; T####### record context)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { loadActor, actorRpc } from "@/lib/goose/engine/actor";
import { loadGooseRecordContext } from "@/lib/goose/recordContext";
import {
  GOOSE_VOICE_BRIEF_RULES,
  isObject,
  isUuid,
  parseContextRef,
  readGooseSettings,
} from "@/lib/goose/server";

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const context = parseContextRef(body.context);
  if (!context) return jsonErr("invalid context");

  let approvalId: string | null = null;
  if (body.approval_id != null) {
    if (!isUuid(body.approval_id)) return jsonErr("approval_id must be a uuid");
    approvalId = body.approval_id;
  }

  let actor;
  try {
    actor = await loadActor(auth.user.id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg.includes("inactive") ? "actor inactive" : msg, 403);
  }

  const rpc = actorRpc(actor);
  const { contextFound, contextBlock } = await loadGooseRecordContext(rpc, context, { approvalId });

  let voice: string | null = null;
  let orgInstructions = "";
  try {
    const settings = await readGooseSettings(auth.sb, auth.user.id);
    const org = settings.org;
    voice = org && typeof org.voice === "string" && org.voice ? org.voice : null;
    orgInstructions = org && typeof org.instructions === "string" ? org.instructions.trim() : "";
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }

  let grounding: string;
  if (context.kind === "route") {
    grounding = contextBlock || `The user is on the page ${context.label ?? context.route}.`;
  } else if (contextFound && contextBlock.trim()) {
    grounding = contextBlock;
  } else if (context.kind === "record") {
    grounding = `The user has ${context.table} open, but its details are not available on this call.`;
  } else {
    grounding = "No record is open. Answer general questions and say what you cannot see.";
  }

  const recordContextBlock = grounding.trim()
    ? `Current record context (authoritative for what the user is viewing; use these IDs when they say "this" record or approval):\n${grounding.trim()}`
    : "";

  const instructions = [
    GOOSE_VOICE_BRIEF_RULES,
    recordContextBlock,
    orgInstructions ? `Workspace instructions:\n${orgInstructions}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return jsonOk({ ok: true, grounding, instructions, voice });
}