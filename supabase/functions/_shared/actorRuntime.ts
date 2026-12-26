/**
 * T####### — agent self-identification on shared-token cb-main writes.
 *
 * the operator (2026-11-11): no per-agent tokens. Every agent stays on the operator's token scope and declares
 * which ops.agent_runtimes row it is by passing `actor_runtime_id` on any MCP tool call. The
 * MCP dispatcher resolves that ONCE per call (this module), refuses an unknown/malformed id
 * before the tool runs, stamps it on mcp_audit_log, and hands the validated id to the tool so
 * it lands on the row it writes (comments.author_runtime_id, tasks.metadata.field_updates,
 * approvals.actor_runtime_id, ops.work_items.claimed_by, desk_memory.author_runtime_id, and
 * the PR-check gate's declared identity).
 *
 * Self-declaration is not authentication — a caller can claim any existing runtime. the operator
 * accepted that trade ("better than today"); the PR-check gate still requires the declared
 * runtime to BE the check's assignee, so a declaration cannot widen who may pass a check.
 *
 * Pure helpers (no Deno globals) so tests import this file directly under node.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** JSON-schema property injected into every write tool's advertised inputSchema. */
export const ACTOR_RUNTIME_ARG_SCHEMA = {
  type: "string",
  description:
    "T####### — your ops.agent_runtimes id (uuid). Declare it on every write when you share a token: " +
    "it is validated (unknown id = refused), recorded in mcp_audit_log and stamped on what you write " +
    "so Cockpit shows which agent did it.",
} as const;

export type ActorArg =
  | { kind: "none" }
  | { kind: "invalid"; value: string }
  | { kind: "uuid"; id: string };

/** Read the optional `actor_runtime_id` tool argument. Empty / missing = none. */
export function parseActorRuntimeArg(args: Record<string, unknown> | null | undefined): ActorArg {
  const raw = args?.actor_runtime_id;
  if (raw === undefined || raw === null) return { kind: "none" };
  const v = typeof raw === "string" ? raw.trim() : String(raw).trim();
  if (!v) return { kind: "none" };
  if (!UUID_RE.test(v)) return { kind: "invalid", value: v };
  return { kind: "uuid", id: v.toLowerCase() };
}

export type RuntimeRow = { id: string; name: string | null; enabled?: boolean | null };

export type ActorResolution =
  | { ok: true; id: string | null; name: string | null; disabled?: boolean }
  | { ok: false; error: "invalid_actor_runtime_id" | "unknown_actor_runtime" | "actor_runtime_lookup_failed"; detail: string };

/**
 * Validate a declared actor against ops.agent_runtimes. `lookup` returns the row or null
 * (injected so tests need no Supabase client). No declaration resolves to {ok, id:null}.
 * A disabled runtime is still accepted (it exists and attribution is the point) but flagged.
 * A lookup error fails CLOSED — the call is refused rather than written unattributed.
 */
export async function resolveActorRuntime(
  args: Record<string, unknown> | null | undefined,
  lookup: (id: string) => Promise<RuntimeRow | null>,
): Promise<ActorResolution> {
  const parsed = parseActorRuntimeArg(args);
  if (parsed.kind === "none") return { ok: true, id: null, name: null };
  if (parsed.kind === "invalid") {
    return { ok: false, error: "invalid_actor_runtime_id", detail: `actor_runtime_id must be a uuid, got "${parsed.value.slice(0, 60)}"` };
  }
  let row: RuntimeRow | null;
  try {
    row = await lookup(parsed.id);
  } catch (e) {
    return { ok: false, error: "actor_runtime_lookup_failed", detail: e instanceof Error ? e.message : String(e) };
  }
  if (!row) {
    return { ok: false, error: "unknown_actor_runtime", detail: `actor_runtime_id ${parsed.id} is not an ops.agent_runtimes id` };
  }
  return { ok: true, id: row.id, name: row.name ?? null, ...(row.enabled === false ? { disabled: true } : {}) };
}

/** Minimal client surface the RPC-backed lookups need (a supabase-js client satisfies it). */
export type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

/**
 * T####### fix-forward: the dispatcher's runtime lookup, routed through the service-role-only
 * public.ops_agent_runtime_identity RPC. PostgREST does not expose the `ops` schema (PGRST106),
 * so a `.schema("ops")` read always errored and — fail-closed — refused every declared actor.
 * An RPC error throws (resolveActorRuntime turns it into actor_runtime_lookup_failed = refused).
 */
export function rpcRuntimeLookup(sb: RpcClient): (id: string) => Promise<RuntimeRow | null> {
  return async (id: string) => {
    const { data, error } = await sb.rpc("ops_agent_runtime_identity", { p_id: id });
    if (error) throw new Error(error.message ?? String(error));
    const rows = Array.isArray(data) ? data : data ? [data] : [];
    const row = rows[0] as { id?: unknown; name?: unknown; enabled?: unknown } | undefined;
    if (!row || typeof row.id !== "string") return null;
    return {
      id: row.id,
      name: typeof row.name === "string" ? row.name : null,
      enabled: typeof row.enabled === "boolean" ? row.enabled : null,
    };
  };
}

/**
 * T####### fix-forward: a work item's `ref` via the service-role-only public.ops_work_item_ref
 * RPC (no `.schema("ops")`). A malformed id resolves to null without a call; an RPC error
 * THROWS so the caller surfaces it instead of silently recording nothing.
 */
export async function workItemRefViaRpc(sb: RpcClient, workItemId: string): Promise<string | null> {
  const id = workItemId.trim();
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await sb.rpc("ops_work_item_ref", { p_id: id });
  if (error) throw new Error(error.message ?? String(error));
  return typeof data === "string" && data ? data : null;
}

/** A tool writes when any required scope is a write/bind/reassign scope. */
export function isWriteTool(scopes: readonly string[]): boolean {
  return scopes.some((s) => /:(write|reassign|bind)$/.test(s));
}

/** Add the actor_runtime_id property to a write tool's advertised inputSchema (non-mutating). */
export function withActorRuntimeArg(inputSchema: Record<string, unknown>): Record<string, unknown> {
  const props = (inputSchema.properties ?? {}) as Record<string, unknown>;
  if ("actor_runtime_id" in props) return inputSchema;
  return { ...inputSchema, properties: { ...props, actor_runtime_id: ACTOR_RUNTIME_ARG_SCHEMA } };
}

export const ACTOR_MISSING_WARNING =
  "actor_runtime_id not declared: this write is attributed only to the token owner. " +
  "Pass actor_runtime_id = your ops.agent_runtimes id on every write (T#######).";

/**
 * Item 4 (optional warn): a write on a PAT with no declared runtime gets a soft warning on a
 * plain-object result. Arrays/primitives are returned untouched so no consumer shape changes.
 */
export function attachActorWarning(result: unknown, opts: { isPat: boolean; isWrite: boolean; actorRuntimeId: string | null }): unknown {
  if (!opts.isPat || !opts.isWrite || opts.actorRuntimeId) return result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  return { ...(result as Record<string, unknown>), actor_warning: ACTOR_MISSING_WARNING };
}

/**
 * Status-moving task tools: the dispatcher snapshots each referenced task's status before and
 * after the call and appends a field_updates entry (with actor_runtime_id) for every change.
 * task_update is NOT here — it writes its own field_updates entry in-line.
 */
export const TASK_STATUS_TOOLS: ReadonlySet<string> = new Set([
  "task_claim",
  "task_claim_work_item",
  "task_pickup",
  "task_start",
  "task_resume",
  "task_complete",
  "task_stuck",
  "task_escalate",
  "task_escalation_resolve",
  "task_demote",
  "task_reopen",
  "task_cancel",
  "task_request_close",
  "task_request_promote",
  "task_review_verdict",
  "task_move_to_verify",
  "task_pr_check_complete",
  "task_reassign",
  "work_item_checkin",
]);

/** Task refs (uuid or T-short id) named in a status tool's args. */
export function taskRefsFromArgs(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
  };
  push(args.task_id);
  push(args.task);
  if (Array.isArray(args.task_ids)) for (const v of args.task_ids) push(v);
  return [...new Set(out)].slice(0, 50);
}

export type FieldUpdateEntry = {
  at: string;
  actor: string;
  actor_runtime_id: string | null;
  /** T#######: where the runtime identity came from (null = no runtime, a user action). */
  actor_source?: string | null;
  via: string;
  fields: Record<string, { before: unknown; after: unknown }>;
};

/** The field_updates entry for one status transition made by a tool call. */
export function statusChangeEntry(opts: {
  at: string;
  tool: string;
  actor: string;
  actorRuntimeId: string | null;
  actorSource?: string | null;
  before: string | null;
  after: string | null;
}): FieldUpdateEntry {
  return {
    at: opts.at,
    actor: opts.actor,
    actor_runtime_id: opts.actorRuntimeId,
    actor_source: opts.actorRuntimeId ? (opts.actorSource ?? "declared") : null,
    via: opts.tool,
    fields: { status: { before: opts.before, after: opts.after } },
  };
}

/** Diff two id→status maps into entries (only changed statuses). */
export function statusChangeEntries(
  before: Map<string, string | null>,
  after: Map<string, string | null>,
  base: { at: string; tool: string; actor: string; actorRuntimeId: string | null; actorSource?: string | null },
): Array<{ taskId: string; entry: FieldUpdateEntry }> {
  const out: Array<{ taskId: string; entry: FieldUpdateEntry }> = [];
  for (const [taskId, b] of before) {
    if (!after.has(taskId)) continue;
    const a = after.get(taskId) ?? null;
    if (a === b) continue;
    out.push({ taskId, entry: statusChangeEntry({ ...base, before: b, after: a }) });
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════════════════════════════
// T####### — AUTO-attach the runtime when the agent omits actor_runtime_id.
//
// the operator (2026-11-15): self-identification must be automatic, still on one shared token. The
// dispatcher now resolves the actor in a fixed order and records WHERE the identity came from
// (`actor_source`, stamped on mcp_audit_log and on every field_updates entry):
//
//   1. declared  — the `actor_runtime_id` tool argument (validated; a bad id refuses the call).
//   2. header    — the `x-cb-actor-runtime-id` request header, for clients that can set one
//                  (Cursor/scripts). Same validation and refusal rules as a declared id.
//   3. session   — the MCP session (`Mcp-Session-Id`, minted by the server on the first
//                  response) was bound to a runtime by an earlier declared / header /
//                  work_item call in the SAME session, by the SAME token principal.
//   4. work_item — the call is an agent work-lifecycle tool (work_log, work_clock_out,
//                  task_claim_work_item, …) naming a `work_item_id` that ops-dispatch issued to
//                  a runtime (ops.work_item_claims.dispatch_runtime_id).
//
// Stages 1, 2 and 4 bind the MCP session, so one identified call covers the rest of the
// session. Stages 3 and 4 are best-effort: a lookup error never refuses the call, it just
// leaves the write attributed to the user — exactly today's behaviour. A session that never
// identified itself (the operator in claude.ai, a human script) is never bound and never auto-stamped.
// ════════════════════════════════════════════════════════════════════════════════════════════

export type ActorSource = "declared" | "header" | "session" | "work_item";

/** Request header a client may set instead of the per-call argument. */
export const ACTOR_RUNTIME_HEADER = "x-cb-actor-runtime-id";
/** Streamable-HTTP MCP session header (spec 2025-03-26). */
export const MCP_SESSION_HEADER = "mcp-session-id";

/** Spec: a session id is visible ASCII (0x21–0x7E). Bounded so it is safe as a key. */
const SESSION_ID_RE = /^[\x21-\x7E]{8,128}$/;

/** A usable Mcp-Session-Id from a request header value, or null. */
export function sanitizeMcpSessionId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  return SESSION_ID_RE.test(v) ? v : null;
}

/**
 * Tools that ONLY a dispatched agent calls about its own work item. A work_item_id on one of
 * these is strong evidence of which runtime is calling (ops-dispatch issued that unit to it).
 * Deliberately narrow: generic tools that merely mention a work item are excluded so a human
 * looking something up is never stamped as an agent.
 */
export const WORK_ITEM_RUNTIME_TOOLS: ReadonlySet<string> = new Set([
  "work_clock_in", // first call on every dispatched ticket (T#######)
  "work_item_checkin", // the one finish call for task/QA/review/escalation tickets (T#######)
  "work_set_session",
  "work_log",
  "work_heartbeat",
  "work_clock_out",
  "work_block",
  "work_register_pr",
  "task_claim_work_item",
  "task_pickup",
  "task_request_close",
  "agent_bus_subscribe",
]);

export type EffectiveActor =
  | { ok: true; id: string | null; name: string | null; source: ActorSource | null; bind: boolean; disabled?: boolean }
  | { ok: false; error: "invalid_actor_runtime_id" | "unknown_actor_runtime" | "actor_runtime_lookup_failed"; detail: string; source: "declared" | "header" };

/**
 * Resolve the effective actor for one MCP call (order above). Lookups are injected so the
 * function is pure and testable. `bind` = the caller should bind the MCP session to `id`.
 */
export async function resolveEffectiveActor(opts: {
  args: Record<string, unknown> | null | undefined;
  tool: string;
  headerValue?: string | null;
  sessionId?: string | null;
  lookup: (id: string) => Promise<RuntimeRow | null>;
  sessionLookup?: ((sessionId: string) => Promise<string | null>) | null;
  workItemLookup?: ((workItemId: string) => Promise<string | null>) | null;
}): Promise<EffectiveActor> {
  // 1. declared — authoritative, fail-closed (unchanged T####### contract).
  const declared = await resolveActorRuntime(opts.args, opts.lookup);
  if (!declared.ok) return { ...declared, source: "declared" };
  if (declared.id) {
    return { ok: true, id: declared.id, name: declared.name, source: "declared", bind: true, ...(declared.disabled ? { disabled: true } : {}) };
  }
  // 2. header — explicit too, so same refusal rules.
  if (opts.headerValue != null && String(opts.headerValue).trim()) {
    const viaHeader = await resolveActorRuntime({ actor_runtime_id: opts.headerValue }, opts.lookup);
    if (!viaHeader.ok) return { ...viaHeader, source: "header" };
    if (viaHeader.id) {
      return { ok: true, id: viaHeader.id, name: viaHeader.name, source: "header", bind: true, ...(viaHeader.disabled ? { disabled: true } : {}) };
    }
  }
  // 3/4 are inferred — best-effort, never refuse.
  const validated = async (rid: string | null): Promise<RuntimeRow | null> => {
    if (!rid || !UUID_RE.test(rid)) return null;
    try {
      return await opts.lookup(rid.toLowerCase());
    } catch {
      return null;
    }
  };
  // 3. session binding.
  if (opts.sessionId && opts.sessionLookup) {
    let rid: string | null = null;
    try {
      rid = await opts.sessionLookup(opts.sessionId);
    } catch {
      rid = null;
    }
    const row = await validated(rid);
    if (row) return { ok: true, id: row.id, name: row.name ?? null, source: "session", bind: false };
  }
  // 4. dispatched work item on an agent-lifecycle tool.
  const wid = typeof opts.args?.work_item_id === "string" ? opts.args.work_item_id.trim() : "";
  if (opts.workItemLookup && WORK_ITEM_RUNTIME_TOOLS.has(opts.tool) && UUID_RE.test(wid)) {
    let rid: string | null = null;
    try {
      rid = await opts.workItemLookup(wid.toLowerCase());
    } catch {
      rid = null;
    }
    const row = await validated(rid);
    if (row) return { ok: true, id: row.id, name: row.name ?? null, source: "work_item", bind: true };
  }
  return { ok: true, id: null, name: null, source: null, bind: false };
}

/** Principal a session binding is scoped to: the PAT, or the OAuth user. */
export type SessionPrincipal = { patTokenId: string | null; authUserId: string | null };

/** Session → bound runtime (public.mcp_session_runtime_get, service-role only). Throws on RPC error. */
export function rpcSessionRuntimeLookup(sb: RpcClient, principal: SessionPrincipal): (sessionId: string) => Promise<string | null> {
  return async (sessionId: string) => {
    const { data, error } = await sb.rpc("mcp_session_runtime_get", {
      p_session_id: sessionId,
      p_pat_token_id: principal.patTokenId,
      p_auth_user_id: principal.authUserId,
    });
    if (error) throw new Error(error.message ?? String(error));
    return typeof data === "string" && UUID_RE.test(data) ? data : null;
  };
}

/** Bind a session to a runtime (public.mcp_session_runtime_bind). Never throws — true only when the row was written. */
export async function rpcSessionRuntimeBind(
  sb: RpcClient,
  sessionId: string,
  runtimeId: string,
  principal: SessionPrincipal,
  source: ActorSource,
): Promise<boolean> {
  try {
    const { data, error } = await sb.rpc("mcp_session_runtime_bind", {
      p_session_id: sessionId,
      p_runtime_id: runtimeId,
      p_pat_token_id: principal.patTokenId,
      p_auth_user_id: principal.authUserId,
      p_source: source,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}

/** Work item → the runtime ops-dispatch issued it to (public.ops_work_item_dispatch_runtime). */
export function rpcWorkItemRuntimeLookup(sb: RpcClient): (workItemId: string) => Promise<string | null> {
  return async (workItemId: string) => {
    const { data, error } = await sb.rpc("ops_work_item_dispatch_runtime", { p_id: workItemId });
    if (error) throw new Error(error.message ?? String(error));
    return typeof data === "string" && UUID_RE.test(data) ? data : null;
  };
}
