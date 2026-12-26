// POST /cockpit/api/goose/chat (T#######, design §5.1). The interactive Goose turn.
// The actor is the verified session user. Body: GooseChatRequest. 200: AI SDK UI message stream
// with the typed data parts in GooseDataParts. 4xx/5xx: JSON { ok: false, error }.
// Runs on Vercel by the operator's explicit exception (D-the operator-3); all state stays in cb-main.
import { after } from "next/server";
import { jsonErr, readJson, requireUser } from "@/lib/api/http";
import { GooseActorInactiveError, loadActor } from "@/lib/goose/engine/actor";
import { GooseTurnError, runMainTurn } from "@/lib/goose/engine/turn";
import type { GooseChatRequest, GooseContextRef, GooseSurface } from "@/lib/goose/contracts";
import { parseDeskId } from "@/lib/goose/deskId";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const GOOSE_TEXT_MAX = 4000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE_RE = /^[a-z_]{1,64}$/;
const SURFACES: readonly GooseSurface[] = ["page", "drawer", "approval", "task_card", "voice"];

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function label(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined;
}

function parseContext(v: unknown): GooseContextRef | null {
  if (!isObject(v)) return null;
  if (v.kind === "record") {
    if (typeof v.table !== "string" || !TABLE_RE.test(v.table)) return null;
    if (typeof v.id !== "string" || !UUID_RE.test(v.id)) return null;
    const l = label(v.label);
    return l ? { kind: "record", table: v.table, id: v.id, label: l } : { kind: "record", table: v.table, id: v.id };
  }
  if (v.kind === "route") {
    if (typeof v.route !== "string" || !v.route.startsWith("/") || v.route.length > 300) return null;
    const ref: GooseContextRef = { kind: "route", route: v.route };
    const l = label(v.label);
    if (l) ref.label = l;
    if (typeof v.capability_key === "string" && v.capability_key.length <= 80) ref.capability_key = v.capability_key;
    const deskId = parseDeskId(v.desk_id);
    if (deskId !== undefined) ref.desk_id = deskId;
    return ref;
  }
  return null;
}

type Parsed = { ok: true; req: GooseChatRequest } | { ok: false; status: 400 | 413; error: string };

function parseChatRequest(body: unknown): Parsed {
  const bad = (error: string, status: 400 | 413 = 400): Parsed => ({ ok: false, status, error });
  if (!isObject(body)) return bad("invalid request body");
  if (typeof body.client_msg_id !== "string" || !UUID_RE.test(body.client_msg_id)) return bad("client_msg_id must be a uuid");
  if (typeof body.text !== "string" || !body.text.trim()) return bad("text is required");
  const text = body.text.trim();
  if (text.length > GOOSE_TEXT_MAX) return bad(`text exceeds ${GOOSE_TEXT_MAX} characters`, 413);
  if (typeof body.surface !== "string" || !(SURFACES as readonly string[]).includes(body.surface)) return bad("invalid surface");
  const context = parseContext(body.context);
  if (!context) return bad("invalid context");

  const req: GooseChatRequest = { client_msg_id: body.client_msg_id, text, context, surface: body.surface as GooseSurface };

  if (body.approval_id != null) {
    if (typeof body.approval_id !== "string" || !UUID_RE.test(body.approval_id)) return bad("approval_id must be a uuid");
    req.approval_id = body.approval_id;
  }
  if (body.extra_context != null) {
    if (!Array.isArray(body.extra_context) || body.extra_context.length > 10) return bad("invalid extra_context");
    const extra: GooseContextRef[] = [];
    for (const raw of body.extra_context) {
      const ref = parseContext(raw);
      if (!ref) return bad("invalid extra_context");
      extra.push(ref);
    }
    req.extra_context = extra;
  }
  if (body.attachments != null) {
    if (!Array.isArray(body.attachments) || body.attachments.length > 10) return bad("invalid attachments");
    const attachments: NonNullable<GooseChatRequest["attachments"]> = [];
    for (const raw of body.attachments) {
      if (!isObject(raw) || typeof raw.file_id !== "string" || !UUID_RE.test(raw.file_id)) return bad("invalid attachments");
      if (typeof raw.mime !== "string" || typeof raw.name !== "string") return bad("invalid attachments");
      attachments.push({ file_id: raw.file_id, mime: raw.mime.slice(0, 120), name: raw.name.slice(0, 200) });
    }
    req.attachments = attachments;
  }
  return { ok: true, req };
}

export async function POST(request: Request): Promise<Response> {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const parsed = parseChatRequest(await readJson<unknown>(request));
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);

  let actor;
  try {
    actor = await loadActor(auth.user.id);
  } catch (e) {
    if (e instanceof GooseActorInactiveError) return jsonErr("actor inactive", 403);
    console.error("[goose/chat] actor load failed", e instanceof Error ? e.message : e);
    return jsonErr("goose is unavailable", 503);
  }

  try {
    return await runMainTurn(actor, parsed.req, { defer: (fn) => after(fn), signal: request.signal });
  } catch (e) {
    if (e instanceof GooseTurnError) {
      return Response.json({ ok: false, error: e.code, ...e.extra }, { status: e.status });
    }
    console.error("[goose/chat] turn failed", e instanceof Error ? e.message : e);
    return jsonErr("goose turn failed", 500);
  }
}
