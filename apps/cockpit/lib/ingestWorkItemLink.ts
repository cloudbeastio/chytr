/**
 * T#######: name the work item a logged tool call claims or reports on, so the ingest can link
 * the agent session to it on the server, with no `.chytr/correlation.json` written by the agent.
 *
 * Read from the RAW hook payload, before `capPayload` replaces an oversized payload with a marker
 * (a `task_pickup` response is often over 64 KB). The id goes to `chytr_agent_logs_upsert` as
 * `work_item_hint`; the database checks it exists in `ops.work_items` before it links anything.
 *
 * The same rules run in SQL as `ops.chytr_agent_log_work_item_hint(event_type, payload)` (migration
 * 20261231005500), which the backfill uses on stored payloads. Keep the two in step:
 *   - tool name (after any `mcp__<server>__` prefix) is one of WORK_TOOLS;
 *   - the event is not a `tool_failure`, and the response is not an error and not `{"ok": false}`
 *     (a refused or conflicting clock-in names an item this session does not hold);
 *   - the id is `tool_input.work_item_id`, else the response's `work_item_id` (a `work_clock_in`
 *     by kind + ref only names the item in its answer);
 *   - the id is uuid-shaped.
 */

export const WORK_TOOLS = new Set([
  "work_clock_in",
  "work_set_session",
  "task_claim_work_item",
  "task_pickup",
  "work_item_checkin",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A JSON object given as an object or as a JSON string (Cursor sends tool_input as a string). */
function asObject(v: unknown): Record<string, unknown> | null {
  const rec = asRecord(v);
  if (rec) return rec;
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(t));
  } catch {
    return null;
  }
}

/** Bare tool name: `mcp__cb-main-db__work_clock_in` -> `work_clock_in`. */
export function baseToolName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const t = name.trim();
  if (!t) return null;
  const parts = t.split("__");
  return parts[parts.length - 1] || null;
}

/**
 * The tool's answer as an object, when it is JSON. Claude sends MCP results as
 * `[{type:"text", text:"{...}"}]` (or `{content:[...]}`); Cursor as `result_json` / `tool_output`.
 */
export function toolResponseObject(payload: Record<string, unknown>): Record<string, unknown> | null {
  const raw = payload.tool_response ?? payload.result_json ?? payload.tool_output ?? payload.result;
  if (raw === undefined || raw === null) return null;
  const direct = asObject(raw);
  if (direct) {
    const content = direct.content;
    if (Array.isArray(content)) return asObject(asRecord(content[0])?.text) ?? direct;
    return direct;
  }
  if (Array.isArray(raw)) return asObject(asRecord(raw[0])?.text);
  return null;
}

function responseRefused(resp: Record<string, unknown> | null): boolean {
  if (!resp) return false;
  if (resp.ok === false) return true;
  if (resp.is_error === true || resp.isError === true) return true;
  return false;
}

export function extractWorkItemHint(eventType: string, raw: unknown): string | null {
  if (eventType === "tool_failure") return null;
  const payload = asRecord(raw);
  if (!payload) return null;
  const tool = baseToolName(payload.tool_name ?? payload.tool);
  if (!tool || !WORK_TOOLS.has(tool)) return null;
  const resp = toolResponseObject(payload);
  if (responseRefused(resp)) return null;
  const input = asObject(payload.tool_input ?? payload.input ?? payload.arguments);
  const fromInput = typeof input?.work_item_id === "string" ? input.work_item_id.trim() : "";
  const fromResp = typeof resp?.work_item_id === "string" ? resp.work_item_id.trim() : "";
  const id = fromInput || fromResp;
  return UUID_RE.test(id) ? id.toLowerCase() : null;
}
