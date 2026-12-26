/**
 * POST /api/v1/ingest — Cockpit-hosted replacement for the external chytr
 * `/api/v1/ingest` endpoint (T####### Stage 1). Repo hooks (`(internal agent config)`
 * in this repo, the chytr Cursor/Claude hooks-skill packages, and the MCP
 * `chytrIngest` writer in `supabase/functions/mcp/index.ts`) keep POSTing
 * the exact same body shape and the same env var name (`CHYTR_API_KEY`) —
 * only the base URL changes (`CHYTR_URL` -> this host). Full contract this
 * reproduces: T####### (public.comments id
 * 00000000-0000-4000-a000-f1fe6bec0fd0). What is deliberately OUT of scope
 * for this stage (per the task description, not the report): no chyt
 * lookups/done-checks/status flips, no `GET /api/v1/knowledge/query`.
 *
 * Auth (T#######): `Authorization: Bearer <PAT>` — a `cbpat_` token holding the
 * dedicated write-only `agent_logs:write` scope (one per agent runtime), resolved via
 * `resolve_pat_token` (scopes re-checked at resolve time). PAT-only: the static
 * shared-secret fallback was removed (T#######). Hooks never authenticate as a Cockpit user,
 * so this is NOT `requireUser()`. See lib/ingestAuth.ts; logic in lib/ingestHandler.ts.
 *
 * Write path: service-role client -> the EXISTING
 * `public.chytr_agent_logs_upsert` RPC -> `ops.chytr_agent_logs` (the
 * 2026-08-16 chytr-log-mirror table — reused here as the "documented
 * successor" the task asks for; it is now also the write target of this
 * native endpoint, not merely a drain mirror).
 *
 * Abuse controls (M5): a per-IP in-memory limiter (per instance, best effort) returns
 * 429 + Retry-After, and a `cbpat_` token that is not the issued shape is rejected
 * before any RPC.
 *
 * Never 5xx: any unexpected failure still returns 200 `{ok:false}` so hooks
 * — which fire-and-forget with `--max-time 5/10` and only ever inspect the
 * body on `stop` (followup_message) and `session_start` (knowledge query,
 * not implemented here) — never see a hard failure.
 */
import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import { CORS_HEADERS, handleIngest } from "@/lib/ingestHandler";
import { IngestRateLimiter } from "@/lib/ingestRateLimit";

export const runtime = "nodejs";

/**
 * Best-effort, PER-INSTANCE limiter (M5): module state, so each warm serverless
 * instance keeps its own counters and a cold start resets them. No shared store
 * exists; see lib/ingestRateLimit.ts for the budgets.
 */
const limiter = new IngestRateLimiter();

/** One round trip: token id + scopes + name (public.agent_log_ingest_resolve). */
async function resolvePat(token: string) {
  const sb = createServiceRoleClient();
  const { data, error } = await sb.rpc("agent_log_ingest_resolve", { p_token: token });
  if (error || !Array.isArray(data) || data.length === 0) return null;
  const row = data[0] as { out_id: string; out_scopes: string[] | null; out_name: string | null };
  return { id: row.out_id, scopes: row.out_scopes ?? [], name: row.out_name ?? null };
}

async function insertLog(row: Record<string, unknown>): Promise<string | null> {
  const sb = createServiceRoleClient();
  const { error } = await sb.rpc("chytr_agent_logs_upsert", { p_rows: [row] });
  return error ? error.message : null;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  return NextResponse.json(
    { ok: false, error: "method_not_allowed" },
    { status: 405, headers: CORS_HEADERS },
  );
}

export async function POST(request: Request) {
  return handleIngest(request, {
    resolvePat,
    insertLog,
    limiter,
  });
}
