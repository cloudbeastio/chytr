#!/usr/bin/env bash
# agent-log.sh: send Claude Code and Cursor hook events to the Logs page of your Cockpit.
#
# Usage: agent-log.sh [event_type]      (the hook's JSON on stdin)
#   Claude Code: wired in the project's Claude Code settings.json. PostToolUse passes no event type; it is
#   derived from the tool (shell_execution, file_edit, mcp_execution, tool_failure, tool_call).
#   Cursor: wired in .cursor/hooks.json, which passes the event type.
#
# Settings (environment variables; set them yourself, never commit values):
#   COCKPIT_URL         your Cockpit origin, for example https://cockpit.example.com
#   COCKPIT_INGEST_PAT  an API token that holds ONLY the agent_logs:write scope
#   COCKPIT_AGENT_ID    optional label for this agent
#   COCKPIT_REPO        optional repo name, when the git remote is not the name you want
#
# With COCKPIT_URL or COCKPIT_INGEST_PAT unset this script does nothing: no network call,
# no file, no output. It never blocks or fails a session: it always exits 0 and never
# writes to stdout (Cursor reads stdout as the hook's answer).
#
# Cockpit links each session to its work item from the session's own work tool calls
# (work_clock_in, work_set_session, task_claim_work_item, task_pickup, work_item_checkin),
# so nothing else is needed. If .chytr/correlation.json exists, its cbmain object is sent too.

EVENT="${1:-}"
RAW="$(cat 2>/dev/null || true)"

[ -n "${COCKPIT_URL:-}" ] && [ -n "${COCKPIT_INGEST_PAT:-}" ] || exit 0
command -v jq >/dev/null 2>&1 || exit 0
command -v curl >/dev/null 2>&1 || exit 0

printf '%s' "$RAW" | jq -e 'type == "object"' >/dev/null 2>&1 || RAW="{}"

if [ -z "$EVENT" ]; then
  EVENT="$(printf '%s' "$RAW" | jq -r '
    (.tool_name // "") as $t
    | ((.tool_response // {}) | if type == "object" then (.error // .is_error // false) else false end) as $e
    | if ($e != false and $e != null and $e != "") then "tool_failure"
      elif $t == "Bash" then "shell_execution"
      elif ($t | test("^(Edit|Write|MultiEdit|NotebookEdit)$")) then "file_edit"
      elif ($t | startswith("mcp__")) then "mcp_execution"
      else "tool_call" end' 2>/dev/null || echo tool_call)"
fi

ROOT="${CLAUDE_PROJECT_DIR:-${CURSOR_PROJECT_DIR:-$PWD}}"
REPO="${COCKPIT_REPO:-$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)}"

CBMAIN="null"
CORR="$ROOT/.chytr/correlation.json"
if [ -f "$CORR" ]; then
  CBMAIN="$(jq -c 'if (.cbmain | type) == "object" then .cbmain else null end' "$CORR" 2>/dev/null || echo null)"
fi
printf '%s' "$CBMAIN" | jq -e 'type == "object" or . == null' >/dev/null 2>&1 || CBMAIN="null"

BODY="$(printf '%s' "$RAW" | jq -c \
  --arg ev "$EVENT" --arg repo "$REPO" --arg agent "${COCKPIT_AGENT_ID:-}" --argjson cbmain "$CBMAIN" \
  '{event_type: $ev, source_repo: $repo, agent_id: $agent, cbmain: $cbmain,
    conversation_id: (.conversation_id // .session_id // .composer_id // ""), raw_payload: .}' 2>/dev/null)" || exit 0

curl -s --max-time 5 -X POST \
  -H "Authorization: Bearer $COCKPIT_INGEST_PAT" \
  -H "Content-Type: application/json" \
  -d "$BODY" "${COCKPIT_URL%/}/api/v1/ingest" >/dev/null 2>&1 || true
exit 0
