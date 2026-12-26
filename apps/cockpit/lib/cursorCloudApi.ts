/**
 * Cursor Cloud Agents REST helpers for Cockpit API routes.
 * Auth: Basic -u KEY: (also accepts Bearer). Never log the key.
 */

export const CURSOR_CLOUD_API_BASE = "https://api.cursor.com/v1";

export function basicAuthFromApiKey(apiKey: string): string {
  return `Basic ${Buffer.from(`${apiKey}:`, "utf8").toString("base64")}`;
}

export type CursorCloudSessionRow = {
  id: string;
  owner_user_id: string;
  runtime_id: string;
  work_item_id: string | null;
  bc_id: string;
  agent_url: string;
  last_run_id: string | null;
  agent_status: string | null;
  run_status: string | null;
  state: string;
  model: string | null;
  repo_url: string | null;
  starting_ref: string | null;
  prompt_preview: string | null;
  tool_events: unknown;
  correlation: unknown;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

export function isBusyRunStatus(runStatus: string | null | undefined): boolean {
  const s = (runStatus ?? "").toUpperCase();
  return s === "CREATING" || s === "RUNNING" || s === "QUEUED" || s === "PENDING" ||
    s === "IN_PROGRESS";
}

export function isBusySessionState(state: string | null | undefined): boolean {
  return state === "creating" || state === "running";
}
