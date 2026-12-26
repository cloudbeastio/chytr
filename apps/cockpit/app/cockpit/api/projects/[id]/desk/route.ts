import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { NextResponse } from "next/server";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SCRATCHPAD_MAX_BYTES = 16 * 1024;
const MEMORY_BODY_MAX_BYTES = 64 * 1024;
const MEMORY_DEFAULT_DAYS = 30;

type DeskAction =
  | {
      action: "scratchpad";
      text: string;
      expected_updated_at?: string | null;
    }
  | {
      action: "append";
      body: string;
    }
  | {
      action: "pin";
      memory_id: string;
      pinned: boolean;
    };

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function rpcStatus(data: { ok?: boolean; error?: string } | null): number {
  if (!data || data.ok !== false) return 200;
  if (data.error === "conflict") return 409;
  if (data.error === "too_large" || data.error === "body_too_large") return 413;
  if (data.error === "not_found") return 404;
  if (data.error === "auth_required") return 401;
  if (data.error === "actor_mismatch") return 403;
  return 400;
}

function rpcResponse(data: unknown, errorMessage: string | null): NextResponse {
  if (errorMessage) {
    console.error("[desk] rpc", errorMessage);
    return jsonErr("desk_rpc_failed", 500);
  }
  const body = (data ?? { ok: false, error: "empty" }) as {
    ok?: boolean;
    error?: string;
  };
  const status = rpcStatus(body);
  if (status === 200) return jsonOk(body);
  return NextResponse.json(body, { status });
}

/**
 * GET /cockpit/api/projects/:id/desk
 * Scratch pad + memory for the project drawer. days defaults to 30.
 * include_all=1 adds archived memory rows.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!UUID_RE.test(id ?? "")) return jsonErr("id must be a uuid", 400);

  const url = new URL(request.url);
  const daysRaw = url.searchParams.get("days");
  const days = daysRaw == null ? MEMORY_DEFAULT_DAYS : Number(daysRaw);
  if (!Number.isFinite(days)) return jsonErr("days_invalid", 400);
  const includeAll = url.searchParams.get("include_all") === "1";

  try {
    const { data, error } = await auth.sb.rpc("desk_context_get", {
      p_desk_id: id,
      p_days: Math.trunc(days),
      p_include_all: includeAll,
    });
    return rpcResponse(data, error?.message ?? null);
  } catch (e) {
    console.error("[desk] context", e instanceof Error ? e.message : e);
    return jsonErr("desk_rpc_failed", 500);
  }
}

/**
 * POST /cockpit/api/projects/:id/desk
 * action=scratchpad | append | pin. Session JWT. The RPCs apply admin/member access.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!UUID_RE.test(id ?? "")) return jsonErr("id must be a uuid", 400);

  const body = await readJson<DeskAction>(request);
  if (!body || typeof body.action !== "string") return jsonErr("action required", 400);

  try {
    if (body.action === "scratchpad") {
      if (typeof body.text !== "string") return jsonErr("text_required", 400);
      if (byteLength(body.text) > SCRATCHPAD_MAX_BYTES) {
        return jsonErr("too_large", 413);
      }
      const { data, error } = await auth.sb.rpc("desk_scratchpad_set", {
        p_desk_id: id,
        p_text: body.text,
        p_expected_updated_at: body.expected_updated_at || null,
      });
      return rpcResponse(data, error?.message ?? null);
    }

    if (body.action === "append") {
      if (typeof body.body !== "string" || !body.body.trim()) {
        return jsonErr("body_required", 400);
      }
      if (byteLength(body.body) > MEMORY_BODY_MAX_BYTES) {
        return jsonErr("body_too_large", 413);
      }
      const { data, error } = await auth.sb.rpc("desk_memory_append", {
        p_desk_id: id,
        p_body: body.body,
      });
      return rpcResponse(data, error?.message ?? null);
    }

    if (body.action === "pin") {
      if (!UUID_RE.test(body.memory_id ?? "") || typeof body.pinned !== "boolean") {
        return jsonErr("memory_id_and_pinned_required", 400);
      }
      const { data, error } = await auth.sb.rpc("desk_memory_pin", {
        p_desk_id: id,
        p_memory_id: body.memory_id,
        p_pinned: body.pinned,
      });
      return rpcResponse(data, error?.message ?? null);
    }

    return jsonErr("action required", 400);
  } catch (e) {
    console.error("[desk] post", e instanceof Error ? e.message : e);
    return jsonErr("desk_rpc_failed", 500);
  }
}
