/**
 * POST /api/v1/ingest request handler, dependency-injected so route-level tests
 * (tests/cockpit-ingest-route.test.mjs) can drive it with real Request objects and no DB.
 * app/api/v1/ingest/route.ts is a thin wrapper that supplies the Supabase-backed deps.
 */
import crypto from "node:crypto";
import { redactClaimTokensDeep } from "./redactClaimTokens.ts";
import { authorizeIngest, type PatResolver } from "./ingestAuth.ts";
import { clientIpFrom, type IngestRateLimiter } from "./ingestRateLimit.ts";
import {
  capPayload,
  deriveRepoName,
  ensureToolName,
  extractModel,
  normalizeEventType,
  resolveAgentId,
  resolveChytId,
  resolveConversationId,
  type IngestBody,
} from "./ingest.ts";
import { extractWorkItemHint } from "./ingestWorkItemLink.ts";

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export type IngestDeps = {
  resolvePat: PatResolver;
  /** Insert one log row; resolve to an error message or null. */
  insertLog: (row: Record<string, unknown>) => Promise<string | null>;
  /** Best-effort per-instance limiter (M5). Omitted in unit tests that don't exercise it. */
  limiter?: IngestRateLimiter;
};

/**
 * Attribution keys the SERVER owns on the stored `cbmain` object (M3). A caller-supplied
 * `cbmain` can never set these — they are stripped (case-insensitively) before the merge
 * (defence in depth), then re-stamped from server-derived values only.
 */
const SERVER_OWNED_CBMAIN_KEYS = new Set(["agent_id"]);
const SERVER_OWNED_CBMAIN_PREFIX = "ingest_";

export function stripServerOwnedCbmain(
  cbmain: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cbmain)) {
    const key = k.trim().toLowerCase();
    if (SERVER_OWNED_CBMAIN_KEYS.has(key) || key.startsWith(SERVER_OWNED_CBMAIN_PREFIX)) continue;
    out[k] = v;
  }
  return out;
}

function tooMany(retryAfterSec: number): Response {
  return new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
    status: 429,
    headers: {
      "content-type": "application/json",
      "retry-after": String(retryAfterSec),
      ...CORS_HEADERS,
    },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS },
  });
}

export async function handleIngest(
  request: Request,
  deps: IngestDeps,
): Promise<Response> {
  // Rate limit BEFORE any auth work: an IP that has burned its failed-auth budget is
  // refused here, so it cannot keep triggering the service-role token lookup.
  const ip = clientIpFrom(request.headers);
  if (deps.limiter) {
    const gate = deps.limiter.check(ip);
    if (!gate.ok) return tooMany(gate.retryAfterSec);
  }

  const principal = await authorizeIngest(
    request.headers.get("authorization"),
    { resolvePat: deps.resolvePat },
  );
  if (!principal) {
    deps.limiter?.recordFailure(ip);
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body: IngestBody;
  try {
    body = (await request.json()) as IngestBody;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const conversationId = resolveConversationId(body);
  const eventType = normalizeEventType(body.event_type);
  // T#######: read the claimed work item BEFORE the 64 KB cap can replace the payload.
  const workItemHint = extractWorkItemHint(eventType, body.raw_payload);
  const capped = capPayload(body.raw_payload);
  const rawCbmain =
    body.cbmain && typeof body.cbmain === "object" && !Array.isArray(body.cbmain)
      ? (body.cbmain as Record<string, unknown>)
      : null;
  // agent_id is the caller's SELF-DECLARED identity (same model as actor_runtime_id):
  // the top-level field wins, a string `cbmain.agent_id` is the legacy fallback. It is
  // normalised here and re-stamped below, never passed through as an arbitrary value.
  const declaredAgent = rawCbmain?.agent_id;
  const agentId =
    resolveAgentId(body) ??
    (typeof declaredAgent === "string" && declaredAgent.trim()
      ? declaredAgent.trim().slice(0, 200)
      : null);
  const cbmainBase = rawCbmain ? stripServerOwnedCbmain(rawCbmain) : null;
  // Token attribution comes from the PAT (token id + name), NEVER the body: every
  // `ingest_*` key was stripped above and is re-stamped here from the resolved token.
  const merged = {
    ...(cbmainBase ?? {}),
    ...(agentId ? { agent_id: agentId } : {}),
    ingest_token_id: principal.tokenId,
    ingest_token_name: principal.name,
  };
  const cbmain = Object.keys(merged).length ? merged : null;

  let ok = true;
  try {
    // T####### P1: scrub claim nonces/secrets before anything is persisted.
    const err = await deps.insertLog(redactClaimTokensDeep({
      chytr_log_id: crypto.randomUUID(),
      conversation_id: conversationId,
      chyt_id: resolveChytId(body),
      event_type: eventType,
      payload: ensureToolName(eventType, capped.payload),
      model: extractModel(body.raw_payload),
      source_repo_name: deriveRepoName(body.source_repo),
      cbmain,
      // Checked against ops.work_items in chytr_agent_logs_upsert; never trusted as-is.
      work_item_hint: workItemHint,
      created_at: new Date().toISOString(),
    }));
    if (err) {
      ok = false;
      console.error("[api/v1/ingest] insert", err);
    }
  } catch (e) {
    ok = false;
    console.error("[api/v1/ingest] unexpected", e instanceof Error ? e.message : e);
  }

  return json({
    ok,
    followup_message: null,
    conversation_id: conversationId,
    cbmain_stamped: ok && cbmain !== null,
  });
}
