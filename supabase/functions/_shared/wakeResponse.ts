/**
 * wakeResponse: parse the identity of an agent run out of a runtime's wake response.
 *
 * Both runtimes hand back a run identifier on every successful wake, so the dispatcher
 * already holds the live session before the agent does anything. Capturing it here is
 * what makes session linking independent of the agent self-reporting via work_set_session.
 *
 *   cursor_automation -> {"success":true,"backgroundComposerId":"bc-<uuid>"}
 *   grok_bot          -> same Cursor Automation webhook host / response
 *   claude_ccr        -> {"claude_code_session_id":"session_…",
 *                         "claude_code_session_url":"https://claude.ai/code/session_…"}
 *
 * Keep the regex path (not JSON.parse) — dispatch responses are stored truncated, and the
 * same helper is used by the SQL backfill over historical rows.
 */

const CURSOR_RUN_URL_BASE = "https://cursor.com/agents";
const CLAUDE_SESSION_URL_BASE = "https://claude.ai/code";

const CURSOR_RUN_ID_RE = /"backgroundComposerId"\s*:\s*"([^"]+)"/;
const CLAUDE_SESSION_ID_RE = /"claude_code_session_id"\s*:\s*"([^"]+)"/;
const CLAUDE_SESSION_URL_RE = /"claude_code_session_url"\s*:\s*"([^"]+)"/;

export type WakeSession = {
  /** Runtime-native run id: `bc-<uuid>` (Cursor) or `session_<id>` (Claude). */
  external_run_id: string | null;
  /** Deep link to watch the run. */
  session_url: string | null;
  /** Matches ops.work_items.session_kind vocabulary. */
  session_kind: string | null;
};

const EMPTY: WakeSession = {
  external_run_id: null,
  session_url: null,
  session_kind: null,
};

function firstMatch(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  const value = m?.[1]?.trim();
  return value ? value : null;
}

export function isClaudeRuntime(runtimeType: string | null | undefined): boolean {
  return runtimeType === "claude_ccr" || runtimeType === "claude_ccma";
}

export function cursorRunUrl(runId: string): string {
  return `${CURSOR_RUN_URL_BASE}/${runId}`;
}

/**
 * Never throws — a wake that succeeded must not be recorded as failed just because its
 * response shape drifted. Unparseable responses return all-null and the raw
 * `response_preview` remains the fallback record.
 */
export function parseWakeResponse(
  runtimeType: string | null | undefined,
  responseText: string | null | undefined,
): WakeSession {
  if (!responseText) return { ...EMPTY };
  try {
    if (isClaudeRuntime(runtimeType)) {
      const id = firstMatch(responseText, CLAUDE_SESSION_ID_RE);
      const url = firstMatch(responseText, CLAUDE_SESSION_URL_RE) ??
        (id ? `${CLAUDE_SESSION_URL_BASE}/${id}` : null);
      if (!id && !url) return { ...EMPTY };
      return { external_run_id: id, session_url: url, session_kind: "claude" };
    }
    const runId = firstMatch(responseText, CURSOR_RUN_ID_RE);
    if (!runId) return { ...EMPTY };
    return {
      external_run_id: runId,
      session_url: cursorRunUrl(runId),
      session_kind: "cursor",
    };
  } catch {
    return { ...EMPTY };
  }
}
