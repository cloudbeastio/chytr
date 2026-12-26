/**
 * Pure helpers for POST /api/v1/ingest (T####### Stage 1 — Cockpit-hosted
 * chytr-hook ingest, replacing the external chytr `/api/v1/ingest`
 * endpoint). Kept side-effect-free so tests/cockpit-ingest.test.mjs can
 * exercise them without a live DB or Next.js runtime.
 *
 * Contract source: T####### (public.comments id
 * 00000000-0000-4000-a000-f1fe6bec0fd0) + the T####### task description.
 */

const KNOWN_EVENT_TYPES = new Set([
  "session_start",
  "tool_call",
  "tool_result",
  "tool_failure",
  "shell_execution",
  "file_edit",
  "mcp_execution",
  "skill_load",
  "agent_thought",
  "agent_response",
  "subagent_start",
  "subagent_stop",
  "approval_requested",
  "error",
  "session_end",
  "pre_compact",
  "stop",
]);

export const MAX_PAYLOAD_BYTES = 64_000;

export type IngestBody = {
  event_type?: unknown;
  chyt_id?: unknown;
  work_order_id?: unknown; // deprecated alias of chyt_id
  agent_id?: unknown;
  source_repo?: unknown;
  conversation_id?: unknown;
  runtime_run_id?: unknown;
  cbmain?: unknown;
  raw_payload?: unknown;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/**
 * preCompact -> pre_compact; anything else passes through as-given — an
 * unrecognized event_type is still logged, never rejected ("accept every
 * current event_type" + "never break hooks"). Missing/blank -> "unknown".
 */
export function normalizeEventType(v: unknown): string {
  const t = asText(v);
  if (!t) return "unknown";
  if (t === "preCompact") return "pre_compact";
  return t;
}

export function isKnownEventType(t: string): boolean {
  return KNOWN_EVENT_TYPES.has(t);
}

/** Top-level agent_id from the hook body. Stored on cbmain so dash can group by agent. */
export function resolveAgentId(body: IngestBody): string | null {
  return asText(body.agent_id);
}

/**
 * chyt_id, falling back to the deprecated `work_order_id` alias. A
 * non-UUID value is dropped to null rather than rejected — per the task
 * spec, chyt_id "is stored as-is and nothing acts on it," so a malformed
 * value is simply lost, never a 4xx.
 */
export function resolveChytId(body: IngestBody): string | null {
  const raw = asText(body.chyt_id) ?? asText(body.work_order_id);
  if (!raw) return null;
  return UUID_RE.test(raw) ? raw : null;
}

/**
 * Priority order per the ingest-contract report (§C.3): explicit
 * conversation_id > runtime_run_id > the same keys nested in raw_payload.
 */
export function resolveConversationId(body: IngestBody): string | null {
  const rp = asRecord(body.raw_payload);
  return (
    asText(body.conversation_id) ??
    asText(body.runtime_run_id) ??
    asText(rp.conversation_id) ??
    asText(rp.runtime_run_id) ??
    asText(rp.external_run_id) ??
    asText(rp.session_id) ??
    asText(rp.composer_id) ??
    null
  );
}

/**
 * Redaction rule (carried over from ops.chytr_agent_logs' own column
 * comment): store the repo NAME only, never a raw source_repo URL — a
 * token-leak class if a private-repo URL ever embeds credentials.
 */
export function deriveRepoName(v: unknown): string | null {
  const t = asText(v);
  if (!t) return null;
  let s = t.replace(/\.git$/i, "");
  const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  const hadSsh = /^[^@/\s]+@/.test(s);
  if (hadScheme) s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  if (hadSsh) s = s.replace(/^[^@/\s]+@/, "");
  if (hadScheme || hadSsh) {
    s = s.replace(/^[^:/]+[:/]/, "");
  }
  const parts = s.split("/").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join("/") : t;
}

/** Cap the stored payload at MAX_PAYLOAD_BYTES; replace an oversized one with a small marker object rather than rejecting the request. */
export function capPayload(raw: unknown): {
  payload: Record<string, unknown>;
  truncated: boolean;
} {
  const obj = asRecord(raw);
  const json = JSON.stringify(obj);
  if (Buffer.byteLength(json, "utf8") <= MAX_PAYLOAD_BYTES) {
    return { payload: obj, truncated: false };
  }
  return {
    payload: {
      truncated: true,
      original_bytes: Buffer.byteLength(json, "utf8"),
      keys: Object.keys(obj).slice(0, 20),
    },
    truncated: true,
  };
}

/** Best-effort "tool name"/"provider" style detail lives in the payload's own raw_payload.model, when a caller (e.g. session_end) sends one. */
export function extractModel(raw: unknown): string | null {
  return asText(asRecord(raw).model);
}

/**
 * Stable tool label for dashboards (T#######). Prefer the payload's own
 * tool_name; file_edit / shell_execution often omit it (Cursor afterFileEdit
 * / Claude PostToolUse Bash mapping already set event_type).
 * Mirrors public.chytr_agent_tool_name.
 */
export function extractToolName(
  eventType: string,
  raw: unknown,
): string {
  const obj = asRecord(raw);
  const named = asText(obj.tool_name) ?? asText(obj.tool);
  if (named) return named;
  if (eventType === "file_edit") {
    return asText(obj.edit_type) ?? "file_edit";
  }
  if (eventType === "shell_execution") return "Shell";
  if (
    eventType === "mcp_execution" ||
    eventType === "tool_call" ||
    eventType === "tool_result" ||
    eventType === "tool_failure"
  ) {
    return eventType;
  }
  return eventType || "unknown";
}

/** Stamp tool_name onto a (possibly capped) payload when the hook omitted it. */
export function ensureToolName(
  eventType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (asText(payload.tool_name)) return payload;
  const tool = extractToolName(eventType, payload);
  if (!tool) return payload;
  return { ...payload, tool_name: tool };
}
