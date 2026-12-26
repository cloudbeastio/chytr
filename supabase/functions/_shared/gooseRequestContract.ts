/** T####### §5.2 — Goose request body validation for Edge MCP (mirrors apps/cockpit/lib/goose/engine/request.ts). */

export const GOOSE_REQUEST_INTENTS = ["ask", "plan", "investigate", "brief"] as const;
export type GooseRequestIntent = (typeof GOOSE_REQUEST_INTENTS)[number];

export const GOOSE_RECORD_VISIBLE_TABLES = [
  "accounts",
  "contacts",
  "deals",
  "projects",
  "campaigns",
  "activities",
  "entity_notes",
  "tasks",
  "approvals",
  "files",
  "agent_outputs",
  "comments",
] as const;

const DEFAULT_DEADLINE_MS = 600_000;
const MIN_DEADLINE_MS = 5_000;
const MAX_DEADLINE_MS = 86_400_000;
const MAX_SOURCE_REFS = 20;
const MAX_QUESTION_BYTES = 8192;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GooseRequestScope = {
  project_id?: string;
  task_id?: string;
  work_item_id?: string;
};

export type GooseRequestBody = {
  request_key: string;
  intent: GooseRequestIntent;
  question: string;
  scope?: GooseRequestScope;
  source_refs?: { table: string; id: string }[];
  deadline_ms?: number;
  actor_runtime_id?: string;
};

export type GooseRequestValidation =
  | { ok: true; normalized: GooseRequestBody & { deadline_ms: number; source_refs: { table: string; id: string }[] } }
  | { ok: false; error: "bad_request"; detail: string };

function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

export function clampDeadlineMs(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_DEADLINE_MS;
  return Math.min(MAX_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, n));
}

export function validateGooseRequestBody(raw: unknown): GooseRequestValidation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "bad_request", detail: "body must be an object" };
  }
  const body = raw as Record<string, unknown>;
  const requestKey = typeof body.request_key === "string" ? body.request_key.trim() : "";
  if (requestKey.length < 1 || requestKey.length > 200) {
    return { ok: false, error: "bad_request", detail: "request_key length" };
  }
  const intent = body.intent;
  if (typeof intent !== "string" || !GOOSE_REQUEST_INTENTS.includes(intent as GooseRequestIntent)) {
    return { ok: false, error: "bad_request", detail: "intent" };
  }
  const question = typeof body.question === "string" ? body.question : "";
  if (!question || utf8ByteLength(question) > MAX_QUESTION_BYTES) {
    return { ok: false, error: "bad_request", detail: "question" };
  }
  const scopeRaw = body.scope;
  const scope: GooseRequestScope = {};
  if (scopeRaw && typeof scopeRaw === "object" && !Array.isArray(scopeRaw)) {
    const s = scopeRaw as Record<string, unknown>;
    if (typeof s.project_id === "string" && UUID_RE.test(s.project_id)) scope.project_id = s.project_id;
    if (typeof s.task_id === "string" && UUID_RE.test(s.task_id)) scope.task_id = s.task_id;
    if (typeof s.work_item_id === "string" && UUID_RE.test(s.work_item_id)) scope.work_item_id = s.work_item_id;
  }
  const refsIn = Array.isArray(body.source_refs) ? body.source_refs : [];
  if (refsIn.length > MAX_SOURCE_REFS) {
    return { ok: false, error: "bad_request", detail: "source_refs" };
  }
  const source_refs: { table: string; id: string }[] = [];
  for (const item of refsIn) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "bad_request", detail: "source_refs item" };
    }
    const row = item as Record<string, unknown>;
    const table = typeof row.table === "string" ? row.table : "";
    const id = typeof row.id === "string" ? row.id : "";
    if (!GOOSE_RECORD_VISIBLE_TABLES.includes(table as (typeof GOOSE_RECORD_VISIBLE_TABLES)[number]) || !UUID_RE.test(id)) {
      return { ok: false, error: "bad_request", detail: "source_refs table/id" };
    }
    source_refs.push({ table, id });
  }
  const deadline_ms = clampDeadlineMs(body.deadline_ms);
  let actor_runtime_id: string | undefined;
  if (typeof body.actor_runtime_id === "string" && UUID_RE.test(body.actor_runtime_id)) {
    actor_runtime_id = body.actor_runtime_id;
  }
  return {
    ok: true,
    normalized: {
      request_key: requestKey,
      intent: intent as GooseRequestIntent,
      question,
      scope: Object.keys(scope).length ? scope : undefined,
      source_refs,
      deadline_ms,
      actor_runtime_id,
    },
  };
}

export function requestJsonForEnqueue(
  normalized: GooseRequestBody & { deadline_ms: number; source_refs: { table: string; id: string }[] },
) {
  return {
    request_key: normalized.request_key,
    intent: normalized.intent,
    question: normalized.question,
    scope: normalized.scope ?? {},
    source_refs: normalized.source_refs,
    deadline_ms: normalized.deadline_ms,
    actor_runtime_id: normalized.actor_runtime_id ?? null,
  };
}