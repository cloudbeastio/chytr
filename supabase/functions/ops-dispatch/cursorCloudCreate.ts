/**
 * Pure helpers for Cursor Cloud Agents create (ops-dispatch early branch).
 *
 * Leave `_shared/wakeResponse.ts` untouched — Automation + SQL backfill keep
 * the regex/`backgroundComposerId` contract. Cloud uses JSON.parse here only.
 *
 * Live API (docs 2026-08): POST https://api.cursor.com/v1/agents
 *   - mcpServers is an **array** (not object)
 *   - agentId pattern: bc-<uuid>
 *   - auth: Basic -u KEY: or Bearer
 *   - no undocumented `metadata` on create (correlation → name + our DB)
 */

import type { WakeSession } from "../_shared/wakeResponse.ts";

export const CURSOR_CLOUD_API_BASE = "https://api.cursor.com/v1";
export const DEFAULT_STARTING_REF = "main";
export const CURSOR_CLOUD_SESSION_KIND = "cursor_cloud";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CursorCloudMcpServer = {
  name: string;
  type: "http" | "sse" | "stdio";
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
};

export type CursorCloudCreateBody = {
  agentId: string;
  prompt: { text: string };
  repos: Array<{ url: string; startingRef: string }>;
  name: string;
  autoCreatePR: false;
  mcpServers?: CursorCloudMcpServer[];
  model?: { id: string };
};

export type CursorCloudParseResult = WakeSession & {
  last_run_id: string | null;
  agent_status: string | null;
  run_status: string | null;
};

const EMPTY_PARSE: CursorCloudParseResult = {
  external_run_id: null,
  session_url: null,
  session_kind: null,
  last_run_id: null,
  agent_status: null,
  run_status: null,
};

/** Client agentId = bc- + work_item uuid (OpenAPI ^bc-<uuid>$). */
export function agentIdFromWorkItemId(workItemId: string): string {
  const id = workItemId.trim().toLowerCase();
  if (!UUID_RE.test(id)) {
    throw new Error(`invalid_work_item_id_for_agentId:${workItemId}`);
  }
  return `bc-${id}`;
}

/**
 * Deterministic bc-<uuid> when no work_item_id (e.g. unbound dry path).
 * FNV-1a 32-bit expanded into uuid-shaped hex — sync, no crypto dep.
 */
export function agentIdFromSeed(seed: string): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Expand to 32 hex chars via successive mixes.
  const parts: string[] = [];
  let x = h;
  for (let i = 0; i < 8; i++) {
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    parts.push((x >>> 0).toString(16).padStart(8, "0"));
  }
  const hex = parts.join("").slice(0, 32);
  const u =
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  return `bc-${u}`;
}

/** Display name ≤100 chars: cb:<job>:<wi8> */
export function buildCreateName(jobName: string, workItemId: string | null): string {
  const job = (jobName || "job").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 48);
  const wi8 = workItemId ? workItemId.replace(/-/g, "").slice(0, 8) : "none";
  const name = `cb:${job}:${wi8}`;
  return name.length <= 100 ? name : name.slice(0, 100);
}

export function basicAuthHeader(apiKey: string): string {
  // Deno / browsers: btoa; Node tests: Buffer.
  const raw = `${apiKey}:`;
  let b64: string;
  if (typeof btoa === "function") {
    b64 = btoa(raw);
  } else if (typeof Buffer !== "undefined") {
    b64 = Buffer.from(raw, "utf8").toString("base64");
  } else {
    throw new Error("no_base64");
  }
  return `Basic ${b64}`;
}

export function buildCbMainMcpServer(opts: {
  url?: string | null;
  pat?: string | null;
}): CursorCloudMcpServer | null {
  const url = (opts.url ?? "").trim().replace(/\/$/, "");
  if (!url) return null;
  const server: CursorCloudMcpServer = {
    name: "cb-main",
    type: "http",
    url,
  };
  const pat = (opts.pat ?? "").trim();
  if (pat) {
    server.headers = { Authorization: `Bearer ${pat}` };
  }
  return server;
}

export function buildCreateBody(input: {
  agentId: string;
  promptText: string;
  jobName: string;
  workItemId: string | null;
  /** Required: there is no default. A Cursor agent started in the wrong repository is worse than none. */
  repoUrl: string;
  startingRef?: string | null;
  modelId?: string | null;
  mcpServers?: CursorCloudMcpServer[] | null;
}): CursorCloudCreateBody {
  const body: CursorCloudCreateBody = {
    agentId: input.agentId,
    prompt: { text: input.promptText },
    repos: [{
      url: input.repoUrl.trim().replace(/\/$/, ""),
      startingRef: input.startingRef?.trim() || DEFAULT_STARTING_REF,
    }],
    name: buildCreateName(input.jobName, input.workItemId),
    autoCreatePR: false,
  };
  const model = input.modelId?.trim();
  if (model) body.model = { id: model };
  if (input.mcpServers && input.mcpServers.length) {
    body.mcpServers = input.mcpServers;
  }
  return body;
}

/**
 * Append cloud-specific claim/session lines onto a wakeText build (reuse, don't fork).
 */
export function appendCursorCloudPromptFooter(wakeText: string): string {
  return [
    wakeText,
    "",
    "--- Cursor Cloud (Cockpit) ---",
    "This wake runs as a Cursor Cloud Agent (session_kind=cursor_cloud).",
    "After work_clock_in, call work_set_session(work_item_id, repo, branch, " +
      "session_url=<this agent url>, session_kind='cursor_cloud').",
    "Claim the work_item_id(s) listed above via work_clock_in / task_claim_work_item — " +
      "do NOT hunt for other tickets under this job.",
    "autoCreatePR is false — open PRs deliberately; do not push to main.",
    ...(/claim_nonce=cn_/.test(wakeText)
      ? [
        "claim_nonce is single-use: call task_pickup with work_item_id and claim_nonce; " +
          "keep the returned claim.secret; never paste claim values into comments, PRs or Bus messages.",
      ]
      : []),
  ].join("\n");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Parse create (or GET agent) JSON → WakeSession + run fields.
 * Prefer agent.url verbatim. Never throws.
 */
export function parseCreateResponse(
  body: string | null | undefined,
): CursorCloudParseResult {
  if (!body) return { ...EMPTY_PARSE };
  try {
    const root = asRecord(JSON.parse(body));
    if (!root) return { ...EMPTY_PARSE };

    // Create: { agent, run }; GET: { agent } or bare agent.
    const agent = asRecord(root.agent) ?? (str(root.id) && str(root.url) ? root : null);
    if (!agent) return { ...EMPTY_PARSE };

    const run = asRecord(root.run);
    const id = str(agent.id);
    const url = str(agent.url);
    if (!id && !url) return { ...EMPTY_PARSE };

    return {
      external_run_id: id,
      session_url: url,
      session_kind: CURSOR_CLOUD_SESSION_KIND,
      last_run_id: str(run?.id) ?? str(agent.latestRunId),
      agent_status: str(agent.status),
      run_status: str(run?.status),
    };
  } catch {
    return { ...EMPTY_PARSE };
  }
}

export function isAgentIdConflict(
  httpStatus: number,
  responseText: string,
): boolean {
  if (httpStatus !== 409) return false;
  const t = responseText.toLowerCase();
  return t.includes("agent_id_conflict") || t.includes("already exists") ||
    t.includes("conflict");
}

/** State for ops.cursor_cloud_sessions from agent/run status. */
export function deriveSessionState(
  agentStatus: string | null,
  runStatus: string | null,
): "creating" | "running" | "done" | "failed" | "cancelled" {
  const a = (agentStatus ?? "").toUpperCase();
  const r = (runStatus ?? "").toUpperCase();
  if (a === "ARCHIVED") return "done";
  if (r === "CANCELLED" || r === "CANCELED") return "cancelled";
  if (r === "FAILED" || r === "ERROR") return "failed";
  if (r === "FINISHED" || r === "COMPLETED" || r === "DONE") return "done";
  if (r === "RUNNING" || r === "IN_PROGRESS") return "running";
  if (r === "CREATING" || r === "QUEUED" || r === "PENDING" || !r) return "creating";
  return "running";
}
