// Goose engine database gateway (T#######, design §3.3, review M2).
//
// SERVER-ONLY. This is one of the two engine files allowed to hold the service-role client
// (the other is model.ts). Everything else in the engine receives the bound objects built
// here and can never name an actor itself:
//   - ActorRpc     business reads, only through the goose_* read RPCs, actor injected
//   - GooseWriter  one method per engine write RPC, actor injected
//   - GooseState   reads of Goose's OWN tables, always filtered to the actor's rows
//   - GooseRunQueue runner queue / lease RPCs (worker-bound; the actor is loaded after the claim)
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import type { GooseContextRef, GooseMessageRow, GooseSurface } from "@/lib/goose/contracts";
import { typeToTable } from "./fallback";

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await createServiceRoleClient().rpc(name, args);
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return data as T;
}

// ---------------------------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------------------------

export type GooseActor = { userId: string; isAdmin: boolean; allowedDomains: string[] | null; displayName: string };

export class GooseActorInactiveError extends Error {
  constructor(message = "actor inactive") {
    super(message);
    this.name = "GooseActorInactiveError";
  }
}

/** Reads the actor's profile. Called once per chat turn and once per runner segment (F11). */
export async function loadActor(userId: string): Promise<GooseActor> {
  let profile: Record<string, unknown>;
  try {
    profile = asRecord(await call<unknown>("goose_actor_profile", { p_actor: userId }));
  } catch (e) {
    if (e instanceof Error && e.message.includes("actor inactive")) throw new GooseActorInactiveError();
    throw e;
  }
  if (!str(profile.user_id) || profile.active === false) throw new GooseActorInactiveError();
  const allowed = Array.isArray(profile.allowed_domains)
    ? profile.allowed_domains.filter((d): d is string => typeof d === "string")
    : null;
  return {
    userId,
    isAdmin: profile.is_admin === true,
    allowedDomains: allowed,
    displayName: str(profile.display_name) ?? "there",
  };
}

// ---------------------------------------------------------------------------------------------
// Business reads: the goose_* read RPCs only
// ---------------------------------------------------------------------------------------------

export const GOOSE_READ_RPCS = [
  "goose_search_records",
  "goose_get_record",
  "goose_search_notes",
  "goose_entity_timeline",
  "goose_pending_approvals",
  "goose_task_context",
  "goose_approval_context",
  "goose_search_history",
  "goose_proposal_feedback",
  "goose_thread_transcript",
  "goose_run_steps",
] as const;
export type GooseReadRpc = (typeof GOOSE_READ_RPCS)[number];
export type ActorRpc = <T = unknown>(name: GooseReadRpc, args: Record<string, unknown>) => Promise<T>;

export function actorRpc(actor: GooseActor): ActorRpc {
  return <T = unknown>(name: GooseReadRpc, args: Record<string, unknown>): Promise<T> => {
    if (!(GOOSE_READ_RPCS as readonly string[]).includes(name)) {
      return Promise.reject(new Error(`goose rpc not allowed: ${String(name)}`));
    }
    // The spread comes first so a caller-supplied actor can never win.
    return call<T>(name, { ...args, p_actor: actor.userId });
  };
}

export type GooseRecordRef = { table: string; id: string };

/** Optional request-scoped filter: drops record refs the M12 allow RPC rejects (§5.3 step 4). */
export type RequestRecordsAllowedFn = (requestId: string, refs: GooseRecordRef[]) => Promise<Set<string>>;

const SEARCH_RESULT_ARRAYS = ["rows", "sources", "items", "activities", "approvals", "messages"] as const;

function collectRefsFromResult(result: unknown, out: GooseRecordRef[]): void {
  if (!result || typeof result !== "object" || Array.isArray(result)) return;
  const row = result as Record<string, unknown>;
  for (const key of SEARCH_RESULT_ARRAYS) {
    const arr = row[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const table = typeof rec.table === "string" ? rec.table : typeof rec.source_table === "string" ? rec.source_table : "";
      const id = typeof rec.id === "string" ? rec.id : typeof rec.source_id === "string" ? rec.source_id : "";
      if (table && id) out.push({ table, id });
    }
  }
}

async function refsAllowed(
  requestId: string,
  refs: GooseRecordRef[],
  allowFn: RequestRecordsAllowedFn,
): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  try {
    return await allowFn(requestId, refs);
  } catch {
    return new Set();
  }
}

async function filterResultByRequest(
  result: unknown,
  requestId: string,
  allowFn: RequestRecordsAllowedFn,
): Promise<unknown> {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const row = result as Record<string, unknown>;
  const refs: GooseRecordRef[] = [];
  collectRefsFromResult(result, refs);
  if (Array.isArray(row.tasks) && row.found === true) {
    for (const task of row.tasks) {
      if (!task || typeof task !== "object" || Array.isArray(task)) continue;
      const rec = task as Record<string, unknown>;
      const table = typeof rec.table === "string" ? rec.table : "tasks";
      const id = typeof rec.id === "string" ? rec.id : "";
      if (table && id) refs.push({ table, id });
    }
  }
  if (refs.length === 0) return result;
  const allowed = await refsAllowed(requestId, refs, allowFn);
  const keep = (table: string, id: string) => allowed.has(`${table}\0${id}`);
  const next: Record<string, unknown> = { ...row };
  for (const key of SEARCH_RESULT_ARRAYS) {
    const arr = next[key];
    if (!Array.isArray(arr)) continue;
    next[key] = arr.filter((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const rec = item as Record<string, unknown>;
      const table = typeof rec.table === "string" ? rec.table : typeof rec.source_table === "string" ? rec.source_table : "";
      const id = typeof rec.id === "string" ? rec.id : typeof rec.source_id === "string" ? rec.source_id : "";
      return table && id ? keep(table, id) : true;
    });
  }
  if (Array.isArray(row.tasks) && row.found === true) {
    const tasks = row.tasks as unknown[];
    let dropped = 0;
    const existingHidden = typeof row.tasks_hidden === "number" ? row.tasks_hidden : 0;
    const kept = tasks.filter((task) => {
      if (!task || typeof task !== "object" || Array.isArray(task)) {
        dropped++;
        return false;
      }
      const rec = task as Record<string, unknown>;
      const table = typeof rec.table === "string" ? rec.table : "tasks";
      const id = typeof rec.id === "string" ? rec.id : "";
      if (!table || !id) return true;
      if (keep(table, id)) return true;
      dropped++;
      return false;
    });
    next.tasks = kept;
    next.tasks_hidden = existingHidden + dropped;
  }
  return next;
}

function namedRefForReadRpc(name: GooseReadRpc, args: Record<string, unknown>): GooseRecordRef | null {
  if (name === "goose_get_record") {
    const table = str(args.p_table);
    const id = str(args.p_id);
    return table && id ? { table, id } : null;
  }
  if (name === "goose_task_context") {
    const id = str(args.p_task_id);
    return id ? { table: "tasks", id } : null;
  }
  if (name === "goose_approval_context") {
    const id = str(args.p_approval_id);
    return id ? { table: "approvals", id } : null;
  }
  if (name === "goose_entity_timeline") {
    const type = str(args.p_type);
    const id = str(args.p_id);
    return type && id ? { table: typeToTable(type), id } : null;
  }
  return null;
}

/** Maps capability_bindings_list rows to enabled capability keys (pure, for tests). */
export function enabledCapabilityKeysFromBindings(bindings: unknown): string[] {
  if (!Array.isArray(bindings)) return [];
  const out: string[] = [];
  for (const raw of bindings) {
    const row = asRecord(raw);
    if (row.enabled !== true) continue;
    const key = str(row.capability_key);
    if (key) out.push(key);
  }
  return out;
}

/** Desk page: visible project + enabled capability keys for this turn only (§4.4). */
export async function deskCapabilityKeys(actor: GooseActor, deskId: string): Promise<string[]> {
  if (!UUID_RE.test(deskId)) return [];
  const rpc = actorRpc(actor);
  try {
    const vis = asRecord(await rpc<unknown>("goose_get_record", { p_table: "projects", p_id: deskId, p_context_domain: null }));
    if (vis.found !== true) return [];
    const listed = asRecord(
      await call<unknown>("capability_bindings_list", { p_project_id: deskId, p_viewer: actor.userId }),
    );
    if (listed.ok !== true) return [];
    return enabledCapabilityKeysFromBindings(listed.bindings);
  } catch {
    return [];
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Wraps an actor-bound reader so M12 request runs filter search/timeline results through
 * `goose_request_records_allowed` before the model sees them.
 */
export function requestScopedActorRpc(
  base: ActorRpc,
  options: {
    requestId: string | null;
    recordsAllowed?: RequestRecordsAllowedFn;
    onSingleRecordDeny?: (ref: GooseRecordRef) => void;
  },
): ActorRpc {
  if (!options.requestId || !options.recordsAllowed) return base;
  const requestId = options.requestId;
  const allowFn = options.recordsAllowed;
  const onDeny = options.onSingleRecordDeny;
  return async <T = unknown>(name: GooseReadRpc, args: Record<string, unknown>): Promise<T> => {
    const named = namedRefForReadRpc(name, args);
    if (named) {
      const allowed = await refsAllowed(requestId, [named], allowFn);
      if (!allowed.has(`${named.table}\0${named.id}`)) {
        onDeny?.(named);
        return { found: false } as T;
      }
    }
    const raw = await base<T>(name, args);
    return (await filterResultByRequest(raw, requestId, allowFn)) as T;
  };
}

export async function recordsAllowedFromRpc(
  requestId: string,
  refs: GooseRecordRef[],
): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  try {
    const data = asRecord(
      await call<unknown>("goose_request_records_allowed", {
        p_request_id: requestId,
        p_refs: refs,
      }),
    );
    const rows = Array.isArray(data.rows) ? data.rows : Array.isArray(data.allowed) ? data.allowed : refs;
    const out = new Set<string>();
    for (const raw of rows as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const row = raw as Record<string, unknown>;
      if (row.allowed === false) continue;
      const table = str(row.table);
      const id = str(row.id);
      if (table && id) out.add(`${table}\0${id}`);
    }
    return out;
  } catch {
    return new Set();
  }
}

// ---------------------------------------------------------------------------------------------
// Engine writes
// ---------------------------------------------------------------------------------------------

export type GooseTouched = { table: string; id: string; domain: string | null };
export type GooseLink = { link_type: string; link_id: string; label?: string };
export type GooseMessageSource = "typed" | "dictated" | "voice" | "approval_ask" | "system" | "agent" | "copy";

export interface PostMessageInput {
  threadId: string;
  role: "user" | "assistant" | "system";
  kind: GooseMessageRow["kind"];
  content: string;
  parts: unknown[];
  context: GooseContextRef | null;
  domain: string | null;
  surface: GooseSurface | "runner" | null;
  source: GooseMessageSource | null;
  clientMsgId?: string | null;
  runId?: string | null;
  step?: number | null;
  touched?: GooseTouched[];
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  interrupted?: boolean;
}

export interface GooseWriter {
  mainEnsure(): Promise<string>;
  /** Idempotent on clientMsgId, and on (runId, step). Returns the existing id on a key conflict. */
  postMessage(input: PostMessageInput): Promise<string>;
  spinOff(input: { sourceMessageId: string; title: string; purpose: string }): Promise<string>;
  /** Idempotent on proposalKey. */
  proposalAdd(input: {
    threadId: string;
    messageId: string | null;
    proposalKey: string;
    title: string;
    description: string;
    projectId: string | null;
    domain: string | null;
    links: GooseLink[];
  }): Promise<string>;
  /** Always creates a PENDING item (M5). The user keeps or discards it. */
  memoryPropose(input: { content: string; domain: string; sourceMessageId: string | null }): Promise<string>;
  /** false = a newer summary already exists (stale write refused). */
  summaryUpsert(input: { threadId: string; domainKey: string; uptoMessageId: string; summary: string }): Promise<boolean>;
  recordUsage(input: { tokensIn: number; tokensOut: number; voiceSeconds?: number; nullDomainDenials?: number }): Promise<unknown>;
}

export function gooseWriter(actor: GooseActor): GooseWriter {
  const p_actor = actor.userId;
  return {
    mainEnsure: () => call<string>("goose_main_ensure", { p_actor }),
    postMessage: (m) =>
      call<string>("goose_post_message", {
        p_actor,
        p_thread_id: m.threadId,
        p_role: m.role,
        p_kind: m.kind,
        p_content: m.content,
        p_parts: m.parts,
        p_context: m.context,
        p_domain: m.domain,
        p_surface: m.surface,
        p_source: m.source,
        p_client_msg_id: m.clientMsgId ?? null,
        p_run_id: m.runId ?? null,
        p_step: m.step ?? null,
        p_touched: m.touched ?? [],
        p_model: m.model ?? null,
        p_tokens_in: m.tokensIn ?? null,
        p_tokens_out: m.tokensOut ?? null,
        p_interrupted: m.interrupted ?? false,
      }),
    spinOff: (i) =>
      call<string>("goose_thread_spin_off", {
        p_actor,
        p_source_message_id: i.sourceMessageId,
        p_title: i.title,
        p_purpose: i.purpose,
        p_started_by: "main",
      }),
    proposalAdd: (i) =>
      call<string>("goose_proposal_add", {
        p_actor,
        p_thread_id: i.threadId,
        p_message_id: i.messageId,
        p_proposal_key: i.proposalKey,
        p_title: i.title,
        p_description: i.description,
        p_project_id: i.projectId,
        p_domain: i.domain,
        p_links: i.links,
      }),
    memoryPropose: (i) =>
      call<string>("goose_memory_propose", {
        p_actor,
        p_content: i.content,
        p_domain: i.domain,
        p_source_message_id: i.sourceMessageId,
      }),
    summaryUpsert: async (i) =>
      (await call<unknown>("goose_summary_upsert", {
        p_actor,
        p_thread_id: i.threadId,
        p_domain_key: i.domainKey,
        p_upto_message_id: i.uptoMessageId,
        p_summary: i.summary,
      })) === true,
    recordUsage: (i) =>
      call<unknown>("goose_record_usage", {
        p_actor,
        p_tokens_in: Math.max(0, Math.floor(i.tokensIn)),
        p_tokens_out: Math.max(0, Math.floor(i.tokensOut)),
        p_voice_seconds: Math.max(0, Math.floor(i.voiceSeconds ?? 0)),
        p_null_domain_denials: Math.max(0, Math.floor(i.nullDomainDenials ?? 0)),
      }),
  };
}

// ---------------------------------------------------------------------------------------------
// Goose's own tables (never business data). Every read is filtered to the actor's rows.
// ---------------------------------------------------------------------------------------------

export interface GooseOrgSettings {
  instructions: string;
  tools: { create_task: boolean; show: boolean };
  limits: {
    max_concurrent_threads: number;
    max_run_seconds: number;
    tokens_per_thread: number;
    tokens_per_day: number;
    voice_seconds_per_day: number;
    stall_minutes: number;
  };
}
export const GOOSE_DEFAULT_ORG_SETTINGS: GooseOrgSettings = {
  instructions: "",
  tools: { create_task: true, show: true },
  limits: {
    max_concurrent_threads: 3,
    max_run_seconds: 900,
    tokens_per_thread: 200000,
    tokens_per_day: 1000000,
    voice_seconds_per_day: 1800,
    stall_minutes: 30,
  },
};

export interface GooseThreadInfo {
  id: string;
  kind: "main" | "thread";
  title: string | null;
  purpose: string | null;
  status: string;
  domain: string | null;
  context: GooseContextRef | null;
  contextLabel: string | null;
  cancelRequested: boolean;
}
export interface GooseStoredMessage extends GooseMessageRow {
  client_msg_id: string | null;
  run_step_key: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
}
export interface GooseState {
  orgSettings(): Promise<GooseOrgSettings>;
  keptMemory(): Promise<{ id: string; content: string; domain: string }[]>;
  summary(threadId: string, domainKey: string): Promise<{ summary: string; uptoMessageId: string; uptoCreatedAt: string } | null>;
  messageByClientId(threadId: string, clientMsgId: string): Promise<GooseStoredMessage | null>;
  messageByRunStep(runId: string, step: number): Promise<GooseStoredMessage | null>;
  thread(threadId: string): Promise<GooseThreadInfo | null>;
  tokensUsedToday(): Promise<number>;
}

const MESSAGE_COLUMNS =
  "id,thread_id,role,kind,content,parts,surface,context_table,context_id,context_route,context_label,domain,created_at,interrupted,client_msg_id,run_step_key,tokens_in,tokens_out";

function contextFromRow(row: Record<string, unknown>): GooseContextRef | null {
  const label = str(row.context_label) ?? undefined;
  const table = str(row.context_table);
  const id = str(row.context_id);
  if (table && id) return label ? { kind: "record", table, id, label } : { kind: "record", table, id };
  const route = str(row.context_route);
  if (route) return label ? { kind: "route", route, label } : { kind: "route", route };
  return null;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function messageFromRow(raw: unknown): GooseStoredMessage | null {
  const row = asRecord(raw);
  const id = str(row.id);
  if (!id) return null;
  return {
    id,
    thread_id: String(row.thread_id ?? ""),
    role: row.role === "user" || row.role === "system" ? row.role : "assistant",
    kind: (str(row.kind) ?? "text") as GooseMessageRow["kind"],
    content: typeof row.content === "string" ? row.content : "",
    parts: Array.isArray(row.parts) ? row.parts : [],
    surface: (str(row.surface) as GooseMessageRow["surface"]) ?? null,
    context: contextFromRow(row),
    domain: str(row.domain),
    created_at: String(row.created_at ?? ""),
    interrupted: row.interrupted === true,
    client_msg_id: str(row.client_msg_id),
    run_step_key: str(row.run_step_key),
    tokens_in: numOrNull(row.tokens_in),
    tokens_out: numOrNull(row.tokens_out),
  };
}

function positive(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;
}

export function gooseState(actor: GooseActor): GooseState {
  const userId = actor.userId;
  const sb = () => createServiceRoleClient();
  return {
    async orgSettings() {
      const d = GOOSE_DEFAULT_ORG_SETTINGS;
      try {
        const { data, error } = await sb().from("goose_settings_org").select("instructions,tools,limits").limit(1).maybeSingle();
        if (error || !data) return d;
        const row = asRecord(data);
        const tools = asRecord(row.tools);
        const limits = asRecord(row.limits);
        return {
          instructions: typeof row.instructions === "string" ? row.instructions : "",
          tools: {
            create_task: typeof tools.create_task === "boolean" ? tools.create_task : d.tools.create_task,
            show: typeof tools.show === "boolean" ? tools.show : d.tools.show,
          },
          limits: {
            max_concurrent_threads: positive(limits.max_concurrent_threads, d.limits.max_concurrent_threads),
            max_run_seconds: positive(limits.max_run_seconds, d.limits.max_run_seconds),
            tokens_per_thread: positive(limits.tokens_per_thread, d.limits.tokens_per_thread),
            tokens_per_day: positive(limits.tokens_per_day, d.limits.tokens_per_day),
            voice_seconds_per_day: positive(limits.voice_seconds_per_day, d.limits.voice_seconds_per_day),
            stall_minutes: positive(limits.stall_minutes, d.limits.stall_minutes),
          },
        };
      } catch {
        return d;
      }
    },
    async keptMemory() {
      const { data, error } = await sb()
        .from("goose_memory")
        .select("id,content,domain")
        .eq("user_id", userId)
        .eq("status", "kept")
        .order("created_at", { ascending: true })
        .limit(50);
      if (error) throw new Error(`goose_memory read failed: ${error.message}`);
      return (data ?? []).flatMap((raw) => {
        const row = asRecord(raw);
        const id = str(row.id);
        const content = str(row.content);
        const domain = str(row.domain);
        return id && content && domain ? [{ id, content, domain }] : [];
      });
    },
    async summary(threadId, domainKey) {
      const { data, error } = await sb()
        .from("goose_summaries")
        .select("summary,upto_message_id,upto_created_at")
        .eq("user_id", userId)
        .eq("thread_id", threadId)
        .eq("domain_key", domainKey)
        .maybeSingle();
      if (error) throw new Error(`goose_summaries read failed: ${error.message}`);
      const row = asRecord(data);
      const summary = str(row.summary);
      if (!summary) return null;
      return { summary, uptoMessageId: String(row.upto_message_id ?? ""), uptoCreatedAt: String(row.upto_created_at ?? "") };
    },
    async messageByClientId(threadId, clientMsgId) {
      const { data, error } = await sb()
        .from("goose_messages")
        .select(MESSAGE_COLUMNS)
        .eq("user_id", userId)
        .eq("thread_id", threadId)
        .eq("client_msg_id", clientMsgId)
        .maybeSingle();
      if (error) throw new Error(`goose_messages read failed: ${error.message}`);
      return messageFromRow(data);
    },
    async messageByRunStep(runId, step) {
      const { data, error } = await sb()
        .from("goose_messages")
        .select(MESSAGE_COLUMNS)
        .eq("user_id", userId)
        .eq("run_step_key", `${runId}:${step}`)
        .maybeSingle();
      if (error) throw new Error(`goose_messages read failed: ${error.message}`);
      return messageFromRow(data);
    },
    async thread(threadId) {
      const { data, error } = await sb()
        .from("goose_threads")
        .select("id,kind,title,purpose,status,domain,context_table,context_id,context_route,context_label,cancel_requested_at")
        .eq("user_id", userId)
        .eq("id", threadId)
        .maybeSingle();
      if (error) throw new Error(`goose_threads read failed: ${error.message}`);
      const row = asRecord(data);
      const id = str(row.id);
      if (!id) return null;
      return {
        id,
        kind: row.kind === "main" ? "main" : "thread",
        title: str(row.title),
        purpose: str(row.purpose),
        status: str(row.status) ?? "in_progress",
        domain: str(row.domain),
        context: contextFromRow(row),
        contextLabel: str(row.context_label),
        cancelRequested: row.cancel_requested_at != null,
      };
    },
    async tokensUsedToday() {
      const day = new Date().toISOString().slice(0, 10);
      const { data, error } = await sb()
        .from("goose_usage_daily")
        .select("tokens_in,tokens_out")
        .eq("user_id", userId)
        .eq("day", day)
        .maybeSingle();
      if (error) throw new Error(`goose_usage_daily read failed: ${error.message}`);
      const row = asRecord(data);
      return Number(row.tokens_in ?? 0) + Number(row.tokens_out ?? 0) || 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Runner queue and leases (design §6). These RPCs are worker-bound, not actor-bound: the tick
// route claims a run first, then loads the run owner as the actor for everything else.
// ---------------------------------------------------------------------------------------------

export interface GooseRunRow {
  id: string;
  thread_id: string;
  user_id: string;
  status: string;
  trigger: string;
  trigger_message_id: string;
  attempt: number;
  last_step: number;
  pending_input: boolean;
}
export type GooseRunOutcome = "completed_turn" | "continue" | "retry" | "failed" | "cancelled";

export interface GooseRunQueue {
  /** Reads at most ONE message. */
  readJob(vtSeconds?: number): Promise<{ msgId: number; readCt: number; runId: string | null } | null>;
  deleteJob(msgId: number): Promise<void>;
  setVt(msgId: number, seconds: number): Promise<void>;
  claim(runId: string, worker: string, leaseSeconds?: number): Promise<Record<string, unknown>>;
  run(runId: string): Promise<GooseRunRow | null>;
  heartbeat(runId: string, worker: string): Promise<{ ok: boolean; cancelRequested: boolean; pendingInput: boolean }>;
  stepCommit(input: {
    runId: string;
    worker: string;
    step: number;
    messageId: string;
    tokensIn: number;
    tokensOut: number;
    seconds: number;
  }): Promise<Record<string, unknown>>;
  consumeInput(runId: string, worker: string): Promise<unknown>;
  finish(input: {
    runId: string;
    worker: string;
    outcome: GooseRunOutcome;
    finalStatus: string | null;
    reason: string | null;
    error: string | null;
  }): Promise<Record<string, unknown>>;
}

export interface GooseRequestJobRow {
  requestId: string;
}

export interface GooseRequestQueue {
  readJob(vtSeconds?: number): Promise<{ msgId: number; readCt: number; requestId: string } | null>;
  deleteJob(msgId: number): Promise<void>;
  start(requestId: string, leaseOwner: string, leaseSeconds?: number): Promise<Record<string, unknown>>;
  finish(
    requestId: string,
    status: string,
    result: Record<string, unknown>,
    cost: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
}

let requestQueueRpcMissingLogged = false;

function isUndefinedRpcError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /does not exist|42883|undefined function/i.test(msg);
}

export async function gooseRequestEnqueue(args: {
  principalKind: "service" | "runtime" | "user";
  principalId: string;
  /** Ignored for `service` (RPC resolves `system_owner_user_id`). Required for runtime/user. */
  viewerUserId: string | null;
  actorRuntimeId: string | null;
  request: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return asRecord(
    await call<unknown>("goose_request_enqueue", {
      p_principal_kind: args.principalKind,
      p_principal_id: args.principalId,
      p_viewer_user_id: args.viewerUserId,
      p_actor_runtime_id: args.actorRuntimeId,
      p_request: args.request,
    }),
  );
}

export async function gooseRequestStepLog(requestId: string, step: Record<string, unknown>): Promise<void> {
  await call<unknown>("goose_request_step_log", { p_request_id: requestId, p_step: step });
}

export async function gooseRequestStatus(
  requestId: string,
  principalKind: string,
  principalId: string,
): Promise<Record<string, unknown>> {
  return asRecord(
    await call<unknown>("goose_request_status", {
      p_request_id: requestId,
      p_principal_kind: principalKind,
      p_principal_id: principalId,
    }),
  );
}

export function gooseRequestQueue(): GooseRequestQueue {
  return {
    async readJob(vtSeconds = 330) {
      try {
        const data = await call<unknown>("goose_request_jobs_read", { p_qty: 1, p_vt: vtSeconds });
        const first = asRecord(Array.isArray(data) ? data[0] : data);
        const msgId = Number(first.msg_id);
        const message = asRecord(first.message);
        const requestId = str(message.request_id) ?? str(first.request_id);
        if (!Number.isFinite(msgId) || !requestId) return null;
        return { msgId, readCt: Number(first.read_ct ?? 0) || 0, requestId };
      } catch (e) {
        if (isUndefinedRpcError(e)) {
          if (!requestQueueRpcMissingLogged) {
            requestQueueRpcMissingLogged = true;
            console.warn("[goose] goose_request_jobs_read unavailable (M12 not deployed); treating queue as empty");
          }
          return null;
        }
        throw e;
      }
    },
    async deleteJob(msgId) {
      await call<unknown>("goose_request_jobs_delete", { p_msg_id: msgId });
    },
    async start(requestId, leaseOwner, leaseSeconds = 120) {
      return asRecord(
        await call<unknown>("goose_request_start", {
          p_request_id: requestId,
          p_lease_owner: leaseOwner,
          p_lease_seconds: leaseSeconds,
        }),
      );
    },
    async finish(requestId, status, result, cost) {
      return asRecord(
        await call<unknown>("goose_request_finish", {
          p_request_id: requestId,
          p_status: status,
          p_result: result,
          p_cost: cost,
        }),
      );
    },
  };
}

export function gooseRunQueue(): GooseRunQueue {
  return {
    async readJob(vtSeconds = 330) {
      const data = await call<unknown>("goose_jobs_read", { p_vt: vtSeconds });
      const first = asRecord(Array.isArray(data) ? data[0] : data);
      const msgId = Number(first.msg_id);
      if (!Number.isFinite(msgId)) return null;
      return { msgId, readCt: Number(first.read_ct ?? 0) || 0, runId: str(asRecord(first.message).run_id) };
    },
    async deleteJob(msgId) {
      await call<unknown>("goose_jobs_delete", { p_msg_id: msgId });
    },
    async setVt(msgId, seconds) {
      const s = Math.min(86400, Math.max(1, Math.floor(seconds)));
      await call<unknown>("goose_jobs_set_vt", { p_msg_id: msgId, p_seconds: s });
    },
    async claim(runId, worker, leaseSeconds = 330) {
      return asRecord(await call<unknown>("goose_run_claim", { p_run_id: runId, p_worker: worker, p_lease_seconds: leaseSeconds }));
    },
    async run(runId) {
      const { data, error } = await createServiceRoleClient()
        .from("goose_runs")
        .select("id,thread_id,user_id,status,trigger,trigger_message_id,attempt,last_step,pending_input")
        .eq("id", runId)
        .maybeSingle();
      if (error) throw new Error(`goose_runs read failed: ${error.message}`);
      const row = asRecord(data);
      const id = str(row.id);
      const threadId = str(row.thread_id);
      const userId = str(row.user_id);
      if (!id || !threadId || !userId) return null;
      return {
        id,
        thread_id: threadId,
        user_id: userId,
        status: str(row.status) ?? "",
        trigger: str(row.trigger) ?? "",
        trigger_message_id: str(row.trigger_message_id) ?? "",
        attempt: Number(row.attempt ?? 0) || 0,
        last_step: Number(row.last_step ?? 0) || 0,
        pending_input: row.pending_input === true,
      };
    },
    async heartbeat(runId, worker) {
      const r = asRecord(await call<unknown>("goose_run_heartbeat", { p_run_id: runId, p_worker: worker }));
      return { ok: r.ok === true, cancelRequested: r.cancel_requested === true, pendingInput: r.pending_input === true };
    },
    async stepCommit(i) {
      return asRecord(
        await call<unknown>("goose_run_step_commit", {
          p_run_id: i.runId,
          p_worker: i.worker,
          p_step: i.step,
          p_message_id: i.messageId,
          p_tokens_in: Math.max(0, Math.floor(i.tokensIn)),
          p_tokens_out: Math.max(0, Math.floor(i.tokensOut)),
          p_seconds: Math.max(0, Math.floor(i.seconds)),
        }),
      );
    },
    consumeInput: (runId, worker) => call<unknown>("goose_run_consume_input", { p_run_id: runId, p_worker: worker }),
    async finish(i) {
      return asRecord(
        await call<unknown>("goose_run_finish", {
          p_run_id: i.runId,
          p_worker: i.worker,
          p_outcome: i.outcome,
          p_final_status: i.finalStatus,
          p_reason: i.reason,
          p_error: i.error,
        }),
      );
    },
  };
}
