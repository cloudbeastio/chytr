// GET | POST | PATCH | DELETE /cockpit/api/goose/memory (T#######, design §5.3)
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { gooseRpcError, isObject, isUuid, type Sb } from "@/lib/goose/server";

const COLUMNS = "id, content, domain, status, created_by, source_message_id, created_at, updated_at";

async function listItems(sb: Sb): Promise<{ items: Record<string, unknown>[]; error: string | null }> {
  const { data, error } = await sb
    .from("goose_memory")
    .select(COLUMNS)
    .order("created_at", { ascending: false })
    .limit(200);
  return { items: (data ?? []) as Record<string, unknown>[], error: error ? error.message : null };
}

async function respond(sb: Sb) {
  const { items, error } = await listItems(sb);
  if (error) return jsonErr(error, 500);
  return jsonOk({ ok: true, items });
}

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  return respond(auth.sb);
}

export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const content = body.content;
  if (typeof content !== "string" || content.trim().length < 1 || content.trim().length > 500) {
    return jsonErr("content must be 1 to 500 characters");
  }

  const domain = typeof body.domain === "string" && body.domain.trim() ? body.domain.trim() : null;

  const { error } = await auth.sb.rpc("goose_memory_add", {
    p_actor: null,
    p_content: content.trim(),
    p_domain: domain,
  });
  if (error) return gooseRpcError(error, "goose_memory_add failed");

  return respond(auth.sb);
}

export async function PATCH(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<Record<string, unknown>>(request);
  if (!body || !isObject(body)) return jsonErr("invalid request body");

  const id = body.id;
  if (!isUuid(id)) return jsonErr("id must be a uuid");

  const patch: { content?: string; domain?: string } = {};

  if (body.content !== undefined) {
    if (typeof body.content !== "string" || body.content.trim().length < 1 || body.content.trim().length > 500) {
      return jsonErr("content must be 1 to 500 characters");
    }
    patch.content = body.content.trim();
  }

  if (body.domain !== undefined) {
    if (typeof body.domain !== "string" || !body.domain.trim()) {
      return jsonErr("domain must be a non-empty string");
    }
    patch.domain = body.domain.trim();
  }

  if (Object.keys(patch).length === 0) return jsonErr("nothing to change");

  const { data, error } = await auth.sb.from("goose_memory").update(patch).eq("id", id).select("id");
  if (error) return gooseRpcError(error, "memory update failed");
  if (!data || data.length === 0) return jsonErr("memory item not found", 404);

  return respond(auth.sb);
}

export async function DELETE(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  let id = url.searchParams.get("id");

  if (!id) {
    const body = await readJson<Record<string, unknown>>(request);
    if (!body || !isObject(body)) return jsonErr("invalid request body");
    id = typeof body.id === "string" ? body.id : null;
  }

  if (!isUuid(id)) return jsonErr("id must be a uuid");

  const { error } = await auth.sb.from("goose_memory").delete().eq("id", id);
  if (error) return gooseRpcError(error, "memory delete failed");

  return respond(auth.sb);
}
