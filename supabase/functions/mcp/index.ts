import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { jsonResponse, preflight } from "../_shared/cors.ts";
import { sha256Hex } from "../_shared/hash.ts";
import {
  isNewsletterCampaign,
  newsletterOptOutSkip,
  relationshipSkip,
  type NewsletterOptOutCheck,
  type OutreachRelationshipCheck,
} from "../_shared/outreachRelationship.ts";
import { toNumberVector384 } from "../_shared/embeddingVec.ts";
import { getIntegrationSecretSvc } from "../_shared/integrationSecret.ts";
import {
  buildChytrCorrelationFile,
  parseRuntimeRunId,
} from "../_shared/chytrCorrelation.ts";
import { runEntitySearch } from "./entitySearch.ts";
import { collectEntityIdsFromRagChunkIds, voidLogSearchAndEnqueueLinks } from "../_shared/entityMatchSearch.ts";
import { runScopedSearch } from "../_shared/scopedSearch.ts";
import { hasScopes, MCP_OAUTH_READ_SCOPES, resolveEffectiveScopes } from "./mcpScopes.ts";
import { containsPattern } from "./likeEscape.ts";
import { authorizationServerBase, mcpUnauthorizedJsonRpc, resourceMetadataBody } from "./resourceMeta.ts";
import { TASK_COMMENT_TOOLS } from "./taskCommentTools.ts";
import { CHECKIN_TOOLS } from "./checkinTools.ts"; // T#######
import { writeMentionActivityLink, type LinkDb } from "./mentionActivityLink.ts"; // T#######
import { AGENT_BUS_TOOLS } from "./agentBusTools.ts";
import { MESSAGE_TOOLS } from "./messageTools.ts";
import { attachPendingMessages, piggybackArgs, shouldPiggyback } from "../_shared/messagePiggyback.ts";
import { TASK_REASSIGN_TOOLS } from "./taskReassignTools.ts";
import { ROUTINE_TOOLS } from "./routineTools.ts";
import { MCP_GAPS_BATCH1_TOOLS } from "./mcpGapsBatch1Tools.ts"; // T#######
import { AGENT_SETUP_TOOLS } from "./agentSetupTools.ts"; // T#######
import { SETUP_STATUS_TOOLS, setupOrigin } from "./setupStatusTools.ts"; // T#######
import { CALENDAR_BRIEF_TOOLS } from "./calendarBriefTools.ts"; // T#######
import { BACKGROUND_JOBS_TOOLS } from "./backgroundJobsTools.ts"; // T#######
import { CONTENT_TOOLS } from "./contentTools.ts"; // T#######
import { MCP_GAPS_BATCH2_TOOLS } from "./mcpGapsBatch2Tools.ts"; // T####### batch 2
import { withApprovalStamp, withCompact } from "./responseShaping.ts"; // T#######
import { TOKEN_BIND_TOOLS } from "./tokenBindTools.ts"; // T#######
import { DESK_MEMORY_TOOLS } from "./deskMemoryTools.ts";
import { TASK_DEPENDENCY_TOOLS } from "./taskDependencyTools.ts";
import { EXECUTION_SUMMARY_TOOLS } from "./executionSummaryTools.ts";
import { GOOSE_REQUEST_TOOLS } from "./gooseRequestTools.ts";
import { COS_ORG_WRITE_TOOLS } from "./cosOrgWriteTools.ts";
import { ROUTING_TOOLS } from "./routingTools.ts";
import { FILE_TOOLS, filesBlockForEntity } from "./fileTools.ts";
import { MARKETING_ASSET_TOOLS } from "./marketingAssetTools.ts";
import { MARKETING_MEDIA_TOOLS } from "./marketingMediaTools.ts";
import { PRODUCT_TOOLS } from "./productTools.ts";
import { ICP_TOOLS } from "./icpTools.ts";
import { OUTCOME_TOOLS } from "./outcomeTools.ts";
import { GOALS_TOOLS } from "./goalsTools.ts";
import { CASE_TOOLS } from "./caseTools.ts";
import { CLASSIFIER_TOOLS } from "./classifierTools.ts";
import { resolveSkillProjectBinding } from "../_shared/skillProjectResolve.ts";
import {
  attachPriorCreateDecisions,
  buildOnApprove,
  requireTypedCreateShape,
} from "./approvalEntityCreate.ts";
import { resolveCampaignMemberOwner } from "./campaignMemberOwner.ts";
import { contactIntakeRpcArgs } from "./contactIntake.ts";
import type { SdrDedupeResult } from "../_shared/sdrMemberDedupe.ts";
import { ENTITY_CONTEXT_QUERY_TOOLS } from "./entityContextQueryTools.ts";
import { MEETING_DESK_TOOLS } from "./meetingDeskTools.ts";
import { LLM_TOOLS } from "./llmTools.ts";
import { DECISION_GRAPH_TOOLS } from "./decisionGraphTools.ts";
import { enrichDealEntityGet } from "../_shared/dealCardEnrich.ts";
import { cockpitDeepLink } from "../_shared/cockpitLinks.ts";
import {
  AFTER_SCHEMA, APPROVAL_COMPACT_DROP, applyAfter, mapWaitingError, orderByQueue, parseAfter,
  stripOverrideKey, validateAfter, approvalTaskIdsFromMetadata, findPendingApprovalForTasks,
} from "./approvalAfter.ts"; // T####### + T#######
import { rejectPatSuppliedWorkspace, rpcWorkspaceForCaller } from "../_shared/patWorkspaceGuard.ts";
import { extractionActor, resolveExtractionDecision, setExtractionThreshold } from "./extractionReview.ts";
import {
  ACTOR_RUNTIME_HEADER,
  type ActorSource,
  attachActorWarning,
  isWriteTool,
  MCP_SESSION_HEADER,
  resolveEffectiveActor,
  rpcRuntimeLookup,
  rpcSessionRuntimeBind,
  rpcSessionRuntimeLookup,
  rpcWorkItemRuntimeLookup,
  sanitizeMcpSessionId,
  statusChangeEntries,
  TASK_STATUS_TOOLS,
  taskRefsFromArgs,
  withActorRuntimeArg,
  workItemRefViaRpc,
} from "../_shared/actorRuntime.ts";

/**
 * T####### — a contact with a newsletter unsubscribe / complaint is never pulled into a
 * COLD campaign (no override). Returns the skip, or null. Newsletter campaigns keep
 * their own rules. The campaign_members trigger is the backstop for every other writer.
 */
async function coldNewsletterOptOutSkip(
  // deno-lint-ignore no-explicit-any
  sb: any,
  campaignId: string,
  contactId: string | null,
) {
  if (!contactId) return null;
  const { data: camp, error: campErr } = await sb
    .from("campaigns")
    .select("metadata")
    .eq("id", campaignId)
    .limit(1)
    .maybeSingle();
  if (campErr) throw campErr;
  if (isNewsletterCampaign((camp as { metadata?: Record<string, unknown> | null } | null)?.metadata)) return null;
  const { data: opt, error: optErr } = await sb.rpc("outreach_newsletter_opt_out_check", { p_contact_id: contactId });
  if (optErr) throw optErr;
  return newsletterOptOutSkip(opt as NewsletterOptOutCheck | null);
}


type ToolCtx = {
  sb: SupabaseClient;
  args: Record<string, unknown>;
  scopes: string[];
  patOwnerUserId: string | null;
  /** OAuth; null for PAT (use patOwnerUserId) */
  authUserId: string | null;
  requestStartedMs: number;
  serviceSb: SupabaseClient;
  /** Raw `Authorization` bearer (same as MCP request); for proxying to other Edge fns (e.g. `search`) */
  bearerForEdge: string;
  /** PAT row id (api_tokens.id); null for OAuth callers. */
  patId?: string | null;
  /** Home workspace from resolve_pat_token. Null for OAuth. Never taken from tool args. */
  patWorkspaceId?: string | null;
  /**
   * T#######: the caller's declared `actor_runtime_id`, already validated against
   * ops.agent_runtimes by the dispatcher (an unknown id never reaches a tool). Null = none.
   */
  actorRuntimeId?: string | null;
  actorRuntimeName?: string | null;
  /**
   * T#######: where actorRuntimeId came from — declared (tool arg) | header | session (MCP
   * session bound earlier) | work_item (dispatched work item). Null = no runtime (a user write).
   */
  actorSource?: ActorSource | null;
  /** Address of the app that relayed this call, for links to its screens. "" when unknown (T#######). */
  appOrigin?: string;
};

type ToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: ToolCtx) => Promise<unknown>;
};

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing service env");
  return createClient(url, key, { auth: { persistSession: false } });
}

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

function tableReadScope(table: string): string {
  const m: Record<string, string> = {
    contacts: "contacts:read",
    accounts: "accounts:read",
    deals: "deals:read",
    campaigns: "campaigns:read",
    campaign_members: "campaigns:read",
    products: "products:read",
    projects: "projects:read",
  };
  const sc = m[table];
  if (!sc) throw new Error("invalid_table");
  return sc;
}

type AuthOk =
  | {
    kind: "pat";
    sb: SupabaseClient;
    patId: string;
    ownerUserId: string;
    workspaceId: string;
    scopes: string[];
  }
  | { kind: "oauth"; sb: SupabaseClient; userId: string };

async function authenticateToken(token: string): Promise<
  | { ok: false; reason: "invalid_pat" | "invalid_jwt" }
  | { ok: true; auth: AuthOk }
> {
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) throw new Error("missing service env");

  if (token.startsWith("cbpat_")) {
    const sb = svc();
    const { data: rows, error: pe } = await sb.rpc("resolve_pat_token", {
      p_token: token,
    });
    if (pe) {
      console.error(pe);
      return { ok: false, reason: "invalid_pat" };
    }
    const row = Array.isArray(rows) ? rows[0] : rows;
    const workspaceId = (row as { out_workspace_id?: string } | null)?.out_workspace_id;
    if (!row?.out_id || !(row as { out_user_id?: string }).out_user_id || !workspaceId) {
      return { ok: false, reason: "invalid_pat" };
    }
    return {
      ok: true,
      auth: {
        kind: "pat",
        sb,
        patId: row.out_id as string,
        ownerUserId: (row as { out_user_id: string }).out_user_id,
        workspaceId,
        scopes: (row.out_scopes as string[]) ?? [],
      },
    };
  }

  const userSb = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: { user }, error: ue } = await userSb.auth.getUser();
  if (ue || !user) return { ok: false, reason: "invalid_jwt" };
  return { ok: true, auth: { kind: "oauth", sb: userSb, userId: user.id } };
}

/** RAG `content` can be full email HTML; trim per row so JSON-RPC + proxies stay under limits. */
const RAG_MCP_MAX_CONTENT_CHARS = 6_000;

/** Voice/MCP proxies may drop huge JSON-RPC bodies; cap tool text payload. */
const MCP_TOOL_RESULT_MAX_CHARS = 120_000;

function stringifyToolResult(result: unknown): string {
  try {
    const s = JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    if (s.length <= MCP_TOOL_RESULT_MAX_CHARS) return s;
    return JSON.stringify({
      _truncated: true,
      _max_chars: MCP_TOOL_RESULT_MAX_CHARS,
      preview: `${s.slice(0, MCP_TOOL_RESULT_MAX_CHARS)}…`,
    });
  } catch {
    return JSON.stringify({ error: "result_not_json_serializable" });
  }
}

/** Logs + JSON-RPC / tool_error text; prefers PostgREST / Supabase `{ message, code, details, hint }`. */
function formatRpcOrUnknownError(e: unknown): string {
  if (e instanceof Error) {
    const any = e as Error & { code?: string | number; details?: string; hint?: string };
    const bits = [any.message];
    if (any.code != null && String(any.code).length) bits.push(`[${any.code}]`);
    if (typeof any.details === "string" && any.details.length) bits.push(any.details);
    if (typeof any.hint === "string" && any.hint.length) bits.push(`hint: ${any.hint}`);
    if (bits.length > 1) return bits.filter(Boolean).join(" ");
    return any.message;
  }
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    const msg = typeof o.message === "string" ? o.message : "";
    const code = o.code != null ? String(o.code) : "";
    const details = typeof o.details === "string" ? o.details : "";
    const hint = typeof o.hint === "string" ? o.hint : "";
    if (msg || code || details || hint) {
      const parts = [msg, code ? `[${code}]` : "", details, hint ? `hint: ${hint}` : ""].filter(Boolean);
      return parts.join(" ");
    }
  }
  try {
    const s = JSON.stringify(e);
    return s.length > 2_000 ? `${s.slice(0, 2_000)}…` : s;
  } catch {
    return String(e);
  }
}

/** Voice/xAI MCP bridges often omit `mcp_call.completed` when JSON-RPC bodies are huge (stall). Strip vectors + provenance blobs. */
/** deals.lead_source CHECK vocabulary (T#######, migration (earlier migration);
 * `claude` = AI-assistant referral, T#######, migration (earlier migration)). */
const DEAL_LEAD_SOURCES = [
  "outbound-email",
  "x",
  "referral-client",
  "warm-intro",
  "owner-network",
  "inbound-site",
  "partner",
  "claude",
] as const;

const ENTITY_GET_MCP_MAX_SUMMARY_CHARS = 8_000;
const ENTITY_GET_MCP_MAX_GENERIC_FIELD_CHARS = 16_000;
// `recent_notes[].body` (added by the Phase 2a/2b entity_get_full redefinitions,
// 2026-08-06) is the block that actually blows past the MCP output ceiling — measured
// 96% of a 250K-char Salesforce card ((internal design doc)
// 2026-08-12_entity-get-response-size-overflow.md). Note bodies are reverse-chronological
// append-only (newest line first), so a head-truncation keeps the newest content.
const ENTITY_GET_MCP_MAX_NOTE_BODY_CHARS = 2_000;
// entity_notes_list has no per-row cap this low (its own `p_limit` maxes at 200 rows) and
// no sanitizer at all today — a running byte budget stops a large `limit` from producing
// a multi-megabyte response even after per-row truncation.
const ENTITY_NOTES_LIST_MCP_MAX_TOTAL_CHARS = 100_000;

function truncateLongStringsInRecord(rec: Record<string, unknown>, maxChars: number): void {
  for (const k of Object.keys(rec)) {
    const v = rec[k];
    if (typeof v === "string" && v.length > maxChars) rec[k] = `${v.slice(0, maxChars)}…`;
  }
}

/** Mutates plain JSON object from entity_get_full RPC before MCP serialization. */
// enrichDealEntityGet moved to ../_shared/dealCardEnrich.ts (2026-09-25) so
// entity_context_query's card assembly can share it instead of drifting — see
// that file's docstring and the postmortem it links.

function sanitizeEntityGetForMcp(row: Record<string, unknown>): Record<string, unknown> {
  try {
    const stripHeavy = (o: Record<string, unknown> | null | undefined) => {
      if (!o || typeof o !== "object" || Array.isArray(o)) return;
      delete o.embedding;
      delete o.field_provenance;
      truncateLongStringsInRecord(o, ENTITY_GET_MCP_MAX_GENERIC_FIELD_CHARS);
    };

    const ent = row.entity;
    if (ent && typeof ent === "object" && !Array.isArray(ent)) stripHeavy(ent as Record<string, unknown>);

    const contact = row.contact;
    if (contact && typeof contact === "object" && !Array.isArray(contact)) {
      stripHeavy(contact as Record<string, unknown>);
    }

    const account = row.account;
    if (account && typeof account === "object" && !Array.isArray(account)) {
      stripHeavy(account as Record<string, unknown>);
    }

    const deal = row.deal;
    if (deal && typeof deal === "object" && !Array.isArray(deal)) {
      stripHeavy(deal as Record<string, unknown>);
    }

    const acts = row.activities;
    if (Array.isArray(acts)) {
      for (const a of acts) {
        if (!a || typeof a !== "object" || Array.isArray(a)) continue;
        const act = a as Record<string, unknown>;
        const s = act.summary;
        if (typeof s === "string" && s.length > ENTITY_GET_MCP_MAX_SUMMARY_CHARS) {
          act.summary = `${s.slice(0, ENTITY_GET_MCP_MAX_SUMMARY_CHARS)}…`;
        }
      }
    }

    const sc = row.scorecard;
    if (sc && typeof sc === "object" && !Array.isArray(sc)) stripHeavy(sc as Record<string, unknown>);

    // recent_notes[].body — the 96%-of-payload block; see the constant's comment above.
    const notes = row.recent_notes;
    if (Array.isArray(notes)) {
      for (const n of notes) {
        if (!n || typeof n !== "object" || Array.isArray(n)) continue;
        const note = n as Record<string, unknown>;
        delete note.embedding;
        delete note.field_provenance;
        const body = note.body;
        if (typeof body === "string" && body.length > ENTITY_GET_MCP_MAX_NOTE_BODY_CHARS) {
          note.body_full_chars = body.length;
          note.body = `${body.slice(0, ENTITY_GET_MCP_MAX_NOTE_BODY_CHARS)}…`;
          note.truncated = true;
        }
      }
    }
  } catch (err) {
    console.error("[mcp] sanitizeEntityGetForMcp", formatRpcOrUnknownError(err));
    row._sanitize_failed = true;
  }
  return row;
}

/**
 * entity_notes_list has no per-row cap this low (its own `p_limit` maxes at 200) and no
 * sanitizer at all — per-row truncation alone doesn't bound a large `limit` (200 rows *
 * 2,000 chars is still 400K). Truncate each `body`, then enforce a running byte budget:
 * once the total would exceed it, stop appending (newest-first order is already the RPC's
 * own ORDER BY) and report what was omitted rather than silently dropping it.
 */
function sanitizeEntityNotesListForMcp(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  const out: Record<string, unknown>[] = [];
  let runningChars = 0;
  let omitted = 0;
  for (const raw of data) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const note = { ...(raw as Record<string, unknown>) };
    delete note.embedding;
    delete note.field_provenance;
    const body = note.body;
    if (typeof body === "string" && body.length > ENTITY_GET_MCP_MAX_NOTE_BODY_CHARS) {
      note.body_full_chars = body.length;
      note.body = `${body.slice(0, ENTITY_GET_MCP_MAX_NOTE_BODY_CHARS)}…`;
      note.truncated = true;
    }
    const noteChars = typeof note.body === "string" ? note.body.length : 0;
    if (runningChars + noteChars > ENTITY_NOTES_LIST_MCP_MAX_TOTAL_CHARS && out.length > 0) {
      omitted += 1;
      continue;
    }
    runningChars += noteChars;
    out.push(note);
  }
  if (omitted > 0) {
    return { notes: out, truncated_for_size: true, notes_omitted: omitted };
  }
  return out;
}

type RagRpcRow = {
  chunk_id?: string;
  rrf_score?: number;
  content?: string;
  metadata?: Record<string, unknown>;
};

function truncateRagMcpRows(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return (data as RagRpcRow[]).map((row) => {
    const c = row?.content;
    if (typeof c !== "string" || c.length <= RAG_MCP_MAX_CONTENT_CHARS) {
      return row;
    }
    return {
      ...row,
      content: `${c.slice(0, RAG_MCP_MAX_CONTENT_CHARS)}…`,
      _content_truncated: true,
    };
  });
}

async function audit(
  sb: SupabaseClient,
  row: {
    pat_token_id: string | null;
    auth_user_id: string | null;
    tool: string;
    args_hash: string;
    status: string;
    duration_ms: number;
    error?: string;
    /** T#######: validated declared runtime (null when none / not yet resolved). */
    actor_runtime_id?: string | null;
    /** T#######: declared | header | session | work_item (null when no runtime). */
    actor_source?: string | null;
    /** T#######: the MCP session id this call ran under (for the auto-attach audit). */
    mcp_session_id?: string | null;
  },
) {
  try {
    await sb.from("mcp_audit_log").insert({
      actor_source: row.actor_runtime_id ? (row.actor_source ?? null) : null,
      mcp_session_id: row.mcp_session_id ?? null,
      pat_token_id: row.pat_token_id,
      auth_user_id: row.auth_user_id,
      tool: row.tool,
      args_hash: row.args_hash,
      status: row.status,
      duration_ms: row.duration_ms,
      error: row.error ?? null,
      actor_runtime_id: row.actor_runtime_id ?? null,
    });
  } catch (e) {
    console.error("[mcp] audit failed", e);
  }
}

// ── T#######: status-change provenance for status-moving task tools ──
// Best-effort: never fails the tool call. Reads go through the service client; the append is
// the atomic task_append_field_update RPC (no read-modify-write race on metadata).
const TASK_SHORT_ID_RE = /^T\d+$/i;
async function snapshotTaskStatuses(sb: SupabaseClient, refs: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!refs.length) return out;
  try {
    const uuids = refs.filter((r) => /^[0-9a-f-]{36}$/i.test(r));
    const shorts = refs.filter((r) => TASK_SHORT_ID_RE.test(r)).map((r) => r.toUpperCase());
    const rows: { id: string; status: string | null }[] = [];
    if (uuids.length) {
      const { data } = await sb.from("tasks").select("id, status").in("id", uuids);
      rows.push(...((data ?? []) as { id: string; status: string | null }[]));
    }
    if (shorts.length) {
      const { data } = await sb.from("tasks").select("id, status").in("short_id", shorts);
      rows.push(...((data ?? []) as { id: string; status: string | null }[]));
    }
    for (const r of rows) out.set(r.id, r.status ?? null);
  } catch (e) {
    console.error("[mcp] snapshotTaskStatuses", formatRpcOrUnknownError(e));
  }
  return out;
}

/** Task refs a status tool call touches; task_claim_work_item names only its work item. */
async function statusRefsForCall(sb: SupabaseClient, tool: string, args: Record<string, unknown>): Promise<string[]> {
  const refs = taskRefsFromArgs(args);
  // T#######: task_escalate names its task as parent_task_id, task_escalation_resolve as escalation_id
  // (the parent flips too, via trigger — record both sides when resolvable from args).
  for (const k of ["parent_task_id", "escalation_id"]) {
    const v = args[k];
    if ((tool === "task_escalate" || tool === "task_escalation_resolve") && typeof v === "string" && v.trim()) refs.push(v.trim());
  }
  if ((tool === "task_claim_work_item" || tool === "work_item_checkin") && typeof args.work_item_id === "string" && args.work_item_id.trim()) {
    // T####### fix-forward: ops is not PostgREST-exposed (PGRST106), so the ref comes from the
    // service-role-only public.ops_work_item_ref RPC. An RPC error is surfaced (logged with the
    // work item id) — the snapshot stays best-effort and never fails the tool call itself.
    try {
      const ref = await workItemRefViaRpc(sb, args.work_item_id);
      if (ref) refs.push(ref);
    } catch (e) {
      console.error(`[mcp] statusRefsForCall: ops_work_item_ref(${args.work_item_id.trim()}) failed —`, formatRpcOrUnknownError(e));
    }
  }
  return refs;
}

async function recordTaskStatusChanges(
  sb: SupabaseClient,
  before: Map<string, string | null>,
  base: { tool: string; actor: string; actorRuntimeId: string | null; actorSource?: string | null },
): Promise<void> {
  try {
    const after = await snapshotTaskStatuses(sb, [...before.keys()]);
    const changes = statusChangeEntries(before, after, { ...base, at: new Date().toISOString() });
    for (const c of changes) {
      const { error } = await sb.rpc("task_append_field_update", { p_task_id: c.taskId, p_entry: c.entry });
      if (error) console.error("[mcp] task_append_field_update", error.message ?? error);
    }
  } catch (e) {
    console.error("[mcp] recordTaskStatusChanges", formatRpcOrUnknownError(e));
  }
}

// ── ops `work_*` tools — chytr log sink (best-effort, NEVER block) ──
// The `ops` lock (via the `public.work_*` RPCs) is authoritative and already
// committed before any chytr call is attempted. Every helper below swallows
// missing env / non-2xx / timeout and returns null/false — a sink failure
// only ever surfaces as `mirrored:false` on the tool result.
//
// Correlation contract (2026-08-12): ops.work_items.chyt_id holds the
// **runtime run id** (bc-… / session_…), stamped by ops-dispatch. That same
// id is agent_logs.conversation_id on chytr. Do NOT create stub chyts or
// overwrite the run id with a chytr uuid.

const CHYTR_FETCH_TIMEOUT_MS = 5_000;

async function chytrEnv(): Promise<{ baseUrl: string; apiKey: string } | null> {
  const baseUrl = ((await getIntegrationSecretSvc("chytr", "base_url")) ?? "")
    .trim()
    .replace(/\/+$/, "");
  const apiKey = ((await getIntegrationSecretSvc("chytr", "api_key")) ?? "").trim();
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

/** Best-effort chytr HTTP call. Returns parsed JSON body on 2xx, null on ANY failure (env unset, non-2xx, timeout). */
async function chytrFetch(
  path: string,
  body: Record<string, unknown>,
  method: "POST" | "PATCH" = "POST",
): Promise<Record<string, unknown> | null> {
  const env = await chytrEnv();
  if (!env) return null;
  try {
    const res = await fetch(`${env.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CHYTR_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[mcp] chytr ${method} ${path} → ${res.status}`);
      return null;
    }
    return await res.json().catch(() => ({})) as Record<string, unknown>;
  } catch (e) {
    console.error(`[mcp] chytr ${method} ${path}`, formatRpcOrUnknownError(e));
    return null;
  }
}

/** work_log `level` (our vocabulary) → chytr ingest `event_type` enum (chytr has no free-form level). */
function chytrEventTypeForLevel(level: string): string {
  switch (level) {
    case "tool":
      return "tool_call";
    case "tool_error":
      return "tool_failure";
    case "warn":
    case "error":
      return "error";
    case "progress":
      return "agent_response";
    case "debug":
    case "info":
    default:
      return "agent_thought";
  }
}

/**
 * POST /api/v1/ingest keyed by runtime run id → agent_logs.conversation_id.
 * `chyt_id` on the work item is a legacy column name; value is the run id.
 * Never PATCH /api/v1/chyts/{id} — chyts table is empty / log-centric (D5).
 */
async function chytrIngest(
  runtimeRunId: string,
  eventType: string,
  rawPayload: Record<string, unknown>,
  agentId?: string,
  cbmain?: Record<string, unknown>,
): Promise<boolean> {
  const body: Record<string, unknown> = {
    event_type: eventType,
    conversation_id: runtimeRunId,
    runtime_run_id: runtimeRunId,
    raw_payload: rawPayload,
  };
  if (agentId) body.agent_id = agentId;
  if (cbmain) {
    body.cbmain = { ...cbmain, runtime_run_id: runtimeRunId };
  } else {
    body.cbmain = { runtime_run_id: runtimeRunId };
  }
  const out = await chytrFetch("/api/v1/ingest", body);
  return out != null;
}

const WORK_GAP_TYPES = new Set(["policy", "data", "tool"]);
const WORK_TERMINAL_STATUSES = new Set(["done", "failed", "skipped"]);

/** The one meeting lane. Same string in graph_checkin_lane_config, the
 * (internal design doc) run logs' `lane:` and the ops.job_definitions job. */
const MEETING_LANE = "meeting-ingest-note";

/** Pre-call brief lane. graph_checkin_apply → graph_checkin_brief_core. */
const BRIEF_LANE = "brief-generate";

/**
 * The check-in payload, built identically for every lane (M1).
 *
 * One builder for `meeting_graph_checkin`, `entity_graph_checkin` and the
 * `graph_checkin` alias, so the three tools cannot drift in how they shape the
 * payload the RPC validates key-by-key. `activity` is included only when the
 * caller passed one — the RPC rejects unknown top-level keys, and an entity lane
 * must not carry it at all (§6.4).
 */
/** The meeting lane's card actor (registered in ops.agent_actors). */
const MEETING_CHECKIN_ACTOR = "actor:meeting-ingest-note";

function buildCheckinPayload(
  toolName: string,
  args: Record<string, unknown>,
  patOwnerUserId: string | null,
  authUserId: string | null,
): Record<string, unknown> {
  const actor = args.actor != null && String(args.actor).trim().length
    ? String(args.actor).trim()
    : (patOwnerUserId ?? authUserId);
  if (!actor) throw new Error(`${toolName}: no actor (token identity) available`);
  const payload: Record<string, unknown> = {
    run_id: args.run_id != null && String(args.run_id).trim().length
      ? String(args.run_id).trim()
      : crypto.randomUUID(),
    actor,
    work_item_id: args.work_item_id != null ? String(args.work_item_id) : null,
    entities: Array.isArray(args.entities) ? args.entities : [],
    links: Array.isArray(args.links) ? args.links : [],
    notes: Array.isArray(args.notes) ? args.notes : [],
    flags: Array.isArray(args.flags) ? args.flags : [],
  };
  if (args.activity != null) payload.activity = args.activity;
  if (args.brief != null) payload.brief = args.brief;
  if (args.calendar_activity_id != null && String(args.calendar_activity_id).trim().length) {
    payload.calendar_activity_id = String(args.calendar_activity_id).trim();
  }
  if (args.task_id != null && String(args.task_id).trim().length) {
    payload.task_id = String(args.task_id).trim();
  }
  return payload;
}

/**
 * M0 governance (2026-08-11) — the identity class.
 *
 * `slug` was already protected in apply_field_write; `aliases` and
 * `canonical_contact_id` are protected as of migration
 * (earlier migration). `graph_checkin` has always
 * treated this field set as merge-shaped and always pended it — this closes the
 * single-field path that routed around that.
 *
 * Returns "alias" for the one field that has a working on_approve executor
 * (`entity_alias_add`), the guidance sentence for the fields that do not, and
 * null for an ordinary operational field.
 *
 * Design: (internal design doc)
 * §3.4(b), §6.2, §7.2b.
 */
function classifyIdentityField(field: string): string | null {
  switch (field) {
    case "aliases":
      return "alias";
    case "slug":
      return "a slug change is a RENAME — propose it as a card and approve it in Cockpit; " +
        "the wiki filename slug is the join key and is immutable in place";
    case "canonical_contact_id":
      return "setting a canonical parent is a MERGE — propose it via graph_checkin `merges[]` " +
        "(or the Cockpit entity-drawer merge), which carries the winner/loser evidence a merge card requires";
    case "id":
      return "a row id is never writable";
    default:
      return null;
  }
}

/**
 * Mint a pending `graph_entity_alias` card instead of writing `aliases`.
 *
 * One `entity_alias_add` action per alias — that arm exists in
 * `approvals_on_approve_dispatch_trg` and calls `public.entity_alias_add`
 * DIRECTLY (not through apply_field_write), so it still executes under the new
 * protection. The dispatcher caps at 10 actions per card; we cap here too so the
 * overflow is a named error rather than a silently half-applied approve.
 *
 * `requested_by` is the literal "mcp" — a registered actor (ops.agent_actors) —
 * with the real token identity carried in metadata. A raw PAT-owner uuid is not a
 * registered actor and would be refused at mint time.
 *
 * `assigned_to` is NOT NULL on public.approvals and has no default. M0 shipped
 * this insert without it, so the alias-pend path raised a null-constraint error
 * instead of minting the card — found by the M0 post-merge verification probe
 * (2026-08-11) and fixed here. The value mirrors what approval_create does: the
 * PAT owner, falling back to the session user.
 */
async function pendAliasCard(
  { sb, table, id, value, actor, assignedTo }: {
    sb: SupabaseClient;
    table: string;
    id: string;
    value: unknown;
    actor: string;
    assignedTo: string;
  },
): Promise<Record<string, unknown>> {
  const aliases = (Array.isArray(value) ? value : [value])
    .map((a) => String(a ?? "").trim())
    .filter((a) => a.length > 0);
  if (!aliases.length) {
    throw new Error(
      "entity_field_write: aliases must be a non-empty array of strings (an alias card with no alias is not a proposal)",
    );
  }
  if (aliases.length > 10) {
    throw new Error(
      `entity_field_write: ${aliases.length} aliases in one write exceeds the 10-action cap on a single approval card — split it`,
    );
  }
  // `slug` only: every entity table carries it (20260728150000_provenance_identity),
  // whereas the display column differs per table (accounts.name vs contacts.full_name)
  // and selecting a column a table lacks is a PostgREST error, not a null.
  const { data: row } = await sb.from(table).select("slug").eq("id", id).maybeSingle();
  const label = (row as { slug?: string } | null)?.slug ?? id;
  const { data, error } = await sb
    .from("approvals")
    .insert({
      item_type: "graph_entity_alias",
      item_id: id,
      requested_by: "mcp",
      assigned_to: assignedTo,
      status: "pending",
      title: `Add ${aliases.length === 1 ? "alias" : `${aliases.length} aliases`} to ${label}`,
      summary: `${table}.${id} — proposed alias(es): ${aliases.join(", ")}. Requested by ${actor} ` +
        `via entity_field_write, which cannot write identity fields directly.`,
      on_approve: aliases.map((alias) => ({ kind: "entity_alias_add", table, id, alias })),
      metadata: {
        requested_by_identity: actor,
        source_tool: "entity_field_write",
        identity_class: "alias",
      },
    })
    .select("id")
    .single();
  if (error) throw error;
  return {
    applied: false,
    pended: true,
    reason: "identity_class_alias",
    approval_id: (data as { id: string }).id,
    table,
    id,
    aliases,
    next: "approve the card in Cockpit — a human-only class",
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shared runner for the Phase B workflow-trigger registry tools. Workspace is the PAT's hard
 * binding (never a tool arg); actor is the PAT owner. */
async function wfTriggerRpc(
  ctx: ToolCtx,
  rpc: string,
  build: (ws: string, actor: string | null) => Record<string, unknown>,
): Promise<unknown> {
  const { serviceSb, args, patId, patOwnerUserId } = ctx;
  if (args.workspace_id !== undefined) {
    return { ok: false, error: "workspace_id_forbidden", message: "workspace is derived from the token; do not pass workspace_id" };
  }
  // T#######: this called `resolvePatWorkspace`, which never existed — every Phase B tool
  // (workflow_trigger_enable/list/save/objects/events/test) threw `resolvePatWorkspace is not
  // defined`. The workspace is already resolved from the PAT at auth (ctx.patWorkspaceId); use the
  // same guard the Phase A tools use.
  const ws = rpcWorkspaceForCaller(patId, ctx.patWorkspaceId);
  if (!ws.ok) return ws;
  if (!ws.workspaceId) {
    return { ok: false, error: "workspace_unbound", message: "workflow triggers require a PAT bound to a workspace" };
  }
  try {
    const { data, error } = await serviceSb.rpc(rpc, build(ws.workspaceId, patOwnerUserId ?? null));
    if (error) {
      console.error(`[mcp] ${rpc}`, formatRpcOrUnknownError(error));
      return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
    }
    return data ?? { ok: false, error: "empty_result" };
  } catch (e) {
    console.error(`[mcp] ${rpc}`, formatRpcOrUnknownError(e));
    return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
  }
}

function badArg(message: string) {
  return { ok: false, error: "invalid_arguments", message };
}

/**
 * M7 (security review 2026-11-18): entity_get / entity_state_get run service-role
 * RPCs, so the per-entity-type READ scope must be enforced here — same dynamic
 * pattern as scorecard_get (the type is only known from the args / the resolved
 * card, so the manifest carries a `<dynamic: …>` marker). Only scopes that already
 * exist in `_pat_allowed_scopes()` are used; no new scope is minted.
 */
const ENTITY_READ_SCOPE_BY_TABLE: Record<string, string> = {
  contacts: "contacts:read",
  accounts: "accounts:read",
  deals: "deals:read",
  projects: "projects:read",
  campaigns: "campaigns:read",
};
const ENTITY_READ_SCOPE_BY_TYPE: Record<string, string> = {
  contact: "contacts:read",
  person: "contacts:read",
  account: "accounts:read",
  company: "accounts:read",
  organization: "accounts:read",
  deal: "deals:read",
  project: "projects:read",
  campaign: "campaigns:read",
};
const ENTITY_READ_SCOPES: readonly string[] = Object.values(ENTITY_READ_SCOPE_BY_TABLE);

/**
 * Read scope a resolved search_entities card requires. A card with no typed
 * record behind it (record_table null — an unlinked mention) or an unmapped
 * table falls back to its entity_type; if that is unmapped too it returns null
 * and the caller applies the baseline (any one entity read scope).
 */
function readScopeForEntityCard(recordTable: string, entityType: string): string | null {
  return ENTITY_READ_SCOPE_BY_TABLE[recordTable.trim().toLowerCase()] ??
    ENTITY_READ_SCOPE_BY_TYPE[entityType.trim().toLowerCase()] ??
    null;
}

const TOOLS: Record<string, ToolDef> = {
  rag_search: {
    scopes: ["rag:read"],
    description: "Hybrid semantic + keyword search over RAG chunks (email, CRM text, etc.).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text" },
        match_count: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        source_tables: { type: "array", items: { type: "string" } },
        owner_user_id: { type: "string" },
        team_id: { type: "string" },
        since: { type: "string", description: "ISO8601 filter chunks newer than this" },
        until: { type: "string", description: "ISO8601 filter chunks older than this (exclusive)" },
      },
      required: ["query"],
    },
    async run(ctx) {
      const { sb, args, serviceSb, patOwnerUserId, authUserId, requestStartedMs } = ctx;
      const q = String(args.query ?? "");
      const m = new Supabase.ai.Session("gte-small");
      const vec = await m.run(q, { mean_pool: true, normalize: true });
      const qvec = toNumberVector384(vec, 384);
      const matchCount = Math.min(
        50,
        Math.max(1, Number(args.match_count ?? 20)),
      );
      const ownerScope =
        typeof args.owner_user_id === "string" && String(args.owner_user_id).trim().length > 0
          ? String(args.owner_user_id).trim()
          : (patOwnerUserId ?? authUserId);
      if (!ownerScope) throw new Error("rag_search: no user context");
      const rpc: Record<string, unknown> = {
        query_text: q,
        query_embedding: qvec,
        match_count: matchCount,
        p_owner_user_id: ownerScope,
      };
      if (Array.isArray(args.source_tables) && (args.source_tables as unknown[]).length) {
        rpc.p_source_tables = args.source_tables as string[];
      }
      if (typeof args.team_id === "string" && args.team_id.length) {
        rpc.p_team_id = args.team_id;
      }
      if (typeof args.since === "string" && args.since.length) {
        rpc.p_since = args.since;
      }
      if (typeof args.until === "string" && args.until.length) {
        rpc.p_until = args.until;
      }
      const { data, error } = await sb.rpc("rag_hybrid_search_rrf", rpc);
      if (error) throw error;
      const out = truncateRagMcpRows(data);
      const userId = patOwnerUserId ?? authUserId;
      const teamId = typeof args.team_id === "string" && (args.team_id as string).length
        ? (args.team_id as string)
        : null;
      const ownerForJob = ownerScope;
      const rowArr = Array.isArray(data) ? (data as { chunk_id?: string }[]) : [];
      const chunkIds = [
        ...new Set(
          rowArr
            .map((r) => (typeof r.chunk_id === "string" ? r.chunk_id : null))
            .filter((c): c is string => c != null && c.length > 0),
        ),
      ];
      if (userId && ownerForJob) {
        void (async () => {
          try {
            const eids = await collectEntityIdsFromRagChunkIds(
              serviceSb,
              chunkIds,
              "mcp.rag_search",
            );
            void voidLogSearchAndEnqueueLinks(serviceSb, {
              userId,
              teamId,
              tool: "rag_search",
              query: q,
              matchCount,
              resultCount: rowArr.length,
              durationMs: Date.now() - requestStartedMs,
              entityIdsResolved: eids,
              unlinkedForLink: eids,
              ownerUserId: ownerForJob,
              logTag: "mcp.rag_search",
            });
          } catch (e) {
            const m = e instanceof Error ? e.message : String(e);
            console.error("[mcp] rag_search to-link", m);
          }
        })();
      }
      return out;
    },
  },
  entity_match_search: {
    scopes: ["rag:read"],
    description:
      "Resolve people, companies, campaigns, and tasks. Task matches are opt-in " +
      "(entity_types includes \"task\"): title similarity plus description word-similarity, " +
      "scoped by project_id (desk) when set and by the caller. Open tasks match; done tasks " +
      "stay visible for done_window_days (default 30). Task hits use record_table=tasks and " +
      "are not search_entities ids — entity_get does not load them. Does not merge.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name or phrase to match" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 8 },
        entity_types: {
          type: "array",
          items: { type: "string", enum: ["contact", "account", "campaign", "task"] },
          description: "Optional filter. Include task to search tasks. Omit to search the entity index only.",
        },
        project_id: {
          type: "string",
          description: "Desk (projects.id). Limits task matches to that desk. Ignored for contact/account/campaign.",
        },
        status: {
          type: "array",
          items: { type: "string" },
          description: "Optional task status filter (backlog, todo, doing, review, stuck, done). Done rows still honor done_window_days.",
        },
        recency_days: {
          type: "integer",
          description: "Optional. Only tasks updated within this many days.",
        },
        done_window_days: {
          type: "integer",
          default: 30,
          description: "How long a done task stays in task matches. Default 30.",
        },
      },
      required: ["query"],
    },
    async run(ctx) {
      return runEntitySearch(ctx.sb, ctx.args, {
        patOwnerUserId: ctx.patOwnerUserId,
        authUserId: ctx.authUserId,
        requestStartedMs: ctx.requestStartedMs,
        serviceSb: ctx.serviceSb,
      });
    },
  },
  /**
   * Grok intent router + gte-small + entity resolve + hybrid RAG (same logic as the `search` Edge function, in-process).
   */
  search: {
    scopes: ["rag:read"],
    description:
      "Grok one-shot intent router (entity_lookup / hybrid / deal_lookup / project_lookup) with dimension-scoped RAG; optional explicit domain_name, deal_name, project_name args. Same logic as Edge `search` (runScopedSearch in-process here; no HTTP proxy). OAuth or PAT.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        match_count: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        offset: { type: "integer", minimum: 0, default: 0 },
        source_tables: { type: "array", items: { type: "string" } },
        since: { type: "string", description: "ISO8601 — filter chunks newer than this" },
        until: { type: "string", description: "ISO8601 — filter chunks older than this (exclusive)" },
        team_id: { type: "string" },
        skip_router: { type: "boolean", description: "If true, skip Grok router and force keyword+semantic RAG only" },
        domain_name: { type: "string", description: "Filter by custom domain name" },
        deal_name: { type: "string", description: "Filter by deal name" },
        project_name: { type: "string", description: "Filter by project name" },
      },
      required: ["query"],
    },
    async run(ctx) {
      const q = String(ctx.args.query ?? "").trim();
      if (!q) throw new Error("query required");
      const m = new Supabase.ai.Session("gte-small");
      const embedFn = async (text: string): Promise<number[]> => {
        const out = await m.run(text, { mean_pool: true, normalize: true });
        return toNumberVector384(out, 384);
      };
      const owner = ctx.patOwnerUserId ?? ctx.authUserId ?? "";
      if (!owner) throw new Error("search_mcp: no user context");
      const result = await runScopedSearch(ctx.sb, ctx.serviceSb, {
        query: q,
        match_count: Math.min(50, Math.max(1, Number(ctx.args.match_count ?? 20))),
        offset: Math.max(0, Number(ctx.args.offset ?? 0)),
        source_tables: Array.isArray(ctx.args.source_tables) ? ctx.args.source_tables as string[] : null,
        since: typeof ctx.args.since === "string" ? ctx.args.since : null,
        until: typeof ctx.args.until === "string" ? ctx.args.until : null,
        skip_router: ctx.args.skip_router === true,
        owner_user_id: owner,
        team_id: typeof ctx.args.team_id === "string" && ctx.args.team_id.length
          ? ctx.args.team_id
          : null,
        explicit_domain_name: typeof ctx.args.domain_name === "string" && ctx.args.domain_name.length
          ? ctx.args.domain_name
          : null,
        explicit_deal_name: typeof ctx.args.deal_name === "string" && ctx.args.deal_name.length
          ? ctx.args.deal_name
          : null,
        explicit_project_name: typeof ctx.args.project_name === "string" && ctx.args.project_name.length
          ? ctx.args.project_name
          : null,
      }, embedFn);
      if (Array.isArray(result.results)) {
        return { ...result, results: truncateRagMcpRows(result.results) as unknown[] };
      }
      return result;
    },
  },
  timeline_for_entity: {
    scopes: ["activities:read", "mentions:read"],
    description: "Activity timeline for a CRM entity (contact, account, etc.), scoped to the caller's own activities. Optional occurred_after/occurred_before date bounds.",
    inputSchema: {
      type: "object",
      properties: {
        entity_type: { type: "string" },
        entity_id: { type: "string" },
        limit: { type: "integer", default: 50 },
        occurred_after: { type: "string", description: "ISO8601 — only activities on/after this instant" },
        occurred_before: { type: "string", description: "ISO8601 — only activities strictly before this instant" },
      },
      required: ["entity_type", "entity_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) throw new Error("no_owner_resolved");
      const rpc: Record<string, unknown> = {
        p_entity_type: String(args.entity_type),
        p_entity_id: String(args.entity_id),
        p_owner_user_id: owner,
        p_limit: Number(args.limit ?? 50),
      };
      if (typeof args.occurred_after === "string" && args.occurred_after.length) {
        rpc.p_after = args.occurred_after;
      }
      if (typeof args.occurred_before === "string" && args.occurred_before.length) {
        rpc.p_before = args.occurred_before;
      }
      const { data, error } = await sb.rpc("get_timeline_for_entity", rpc);
      if (error) throw error;
      return data;
    },
  },
  activity_timeline: {
    scopes: ["activities:read"],
    description:
      "Owner-scoped activity feed across ALL entities ('what happened / what meetings did I have'), not scoped to one entity like timeline_for_entity. Required occurred_after; keyset-paginated via cursor. Response includes a `coverage` block — read it before concluding an empty result means 'nothing happened' (the calendar mirror is Google-only today).",
    inputSchema: {
      type: "object",
      properties: {
        occurred_after: { type: "string", description: "ISO8601 — required, only activities on/after this instant" },
        occurred_before: { type: "string", description: "ISO8601 — defaults to now" },
        type: { type: "array", items: { type: "string" }, description: "Filter on activities.type (e.g. meeting_note, calendar_event, email)" },
        work_type: {
          type: "array",
          items: { type: "string", enum: ["substantive_email", "notion_meeting", "calendar_event", "noise"] },
          description: "Filter on the classifier's work_type",
        },
        source: { type: "array", items: { type: "string" }, description: "Filter on activities.source (e.g. google_calendar, wiki, gmail)" },
        exclude_noise: { type: "boolean", default: true, description: "Hide work_type='noise' rows (default true); pass work_type=['noise'] to see only noise instead" },
        include_links: { type: "boolean", default: true, description: "Include linked entity ids (mentions) per row" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        cursor: { type: "string", description: "Opaque keyset cursor from a prior call's next_cursor, format 'occurred_at|id'" },
        order: { type: "string", enum: ["asc", "desc"], default: "desc" },
      },
      required: ["occurred_after"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) throw new Error("no_owner_resolved");
      const occurredAfter = typeof args.occurred_after === "string" ? args.occurred_after.trim() : "";
      if (!occurredAfter) throw new Error("occurred_after required");
      const occurredBefore = typeof args.occurred_before === "string" && args.occurred_before.trim().length
        ? args.occurred_before.trim()
        : new Date().toISOString();
      const order = args.order === "asc" ? "asc" : "desc";
      const desc = order !== "asc";
      const limit = Math.min(200, Math.max(1, Number(args.limit) || 50));
      const includeLinks = args.include_links !== false;

      let cursorAt: string | null = null;
      let cursorId: string | null = null;
      if (typeof args.cursor === "string" && args.cursor.length) {
        const sep = args.cursor.indexOf("|");
        if (sep > 0) {
          cursorAt = args.cursor.slice(0, sep);
          cursorId = args.cursor.slice(sep + 1);
        }
      }

      const rpc: Record<string, unknown> = {
        p_owner_user_id: owner,
        p_after: occurredAfter,
        p_before: occurredBefore,
        p_exclude_noise: args.exclude_noise !== false,
        p_limit: limit,
        p_desc: desc,
      };
      if (Array.isArray(args.type) && (args.type as unknown[]).length) {
        rpc.p_types = args.type as string[];
      }
      if (Array.isArray(args.work_type) && (args.work_type as unknown[]).length) {
        rpc.p_work_types = args.work_type as string[];
      }
      if (Array.isArray(args.source) && (args.source as unknown[]).length) {
        rpc.p_sources = args.source as string[];
      }
      if (cursorAt && cursorId) {
        rpc.p_cursor_at = cursorAt;
        rpc.p_cursor_id = cursorId;
      }

      const { data, error } = await serviceSb.rpc("activity_timeline", rpc);
      if (error) throw error;
      const rows = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
      const activities = includeLinks
        ? rows
        : rows.map(({ mentions: _mentions, ...rest }) => rest);

      let nextCursor: string | null = null;
      if (rows.length === limit) {
        const last = rows[rows.length - 1];
        if (last && typeof last.occurred_at === "string" && typeof last.id === "string") {
          nextCursor = `${last.occurred_at}|${last.id}`;
        }
      }

      return {
        activities,
        next_cursor: nextCursor,
        coverage: {
          calendar_sources: ["google_calendar", "outlook_calendar"],
          not_covered: ["ms365_api"],
          note:
            "Google calendar_event rows come from google-sync. Outlook rows are Claude-populated via activity_create (source=outlook_calendar) — no Outlook API.",
        },
      };
    },
  },
  activity_create: {
    scopes: ["activities:write"],
    description:
      "Create an activity. Outlook meetings: type=calendar_event, source=outlook_calendar, " +
      "source_id=stable Outlook id, occurred_at=start. Same source+source_id updates in place (reschedule).",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", default: "note" },
        summary: { type: "string" },
        content: { type: "string" },
        source: { type: "string", description: "e.g. outlook_calendar, google_calendar" },
        source_id: { type: "string", description: "Stable provider event id (Outlook iCalUID / id)" },
        occurred_at: { type: "string", description: "ISO timestamptz start" },
        raw_payload: { type: "object" },
        metadata: { type: "object" },
      },
    },
    async run({ sb, args, authUserId, patOwnerUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const type = String(args.type ?? "note");
      const source = args.source != null && String(args.source).trim()
        ? String(args.source).trim()
        : null;
      const sourceId = args.source_id != null && String(args.source_id).trim()
        ? String(args.source_id).trim()
        : null;
      const occurredAt = args.occurred_at != null && String(args.occurred_at).trim()
        ? String(args.occurred_at).trim()
        : null;
      const row: Record<string, unknown> = {
        type,
        summary: args.summary ?? null,
        content: args.content ?? null,
        raw_payload: (args.raw_payload as object) ?? {},
        metadata: (args.metadata as object) ?? {},
      };
      if (source) row.source = source;
      if (sourceId) row.source_id = sourceId;
      if (occurredAt) row.occurred_at = occurredAt;

      if (type === "calendar_event" && source && sourceId) {
        const existing = await sb
          .from("activities")
          .select("id")
          .eq("source", source)
          .eq("source_id", sourceId)
          .limit(1)
          .maybeSingle();
        if (existing.error) throw existing.error;
        const id = (existing.data as { id?: string } | null)?.id;
        if (id) {
          const { data, error } = await sb
            .from("activities")
            .update(row)
            .eq("id", id)
            .select("id")
            .single();
          if (error) throw error;
          return { ...(data as object), updated: true };
        }
      }

      // T#######: a key call has no auth.uid(), so the owner trigger left the row
      // ownerless. A new activity belongs to the person the key (or session) acts for.
      // Insert only: an update above never moves an existing row's owner.
      const ownerUserId = patOwnerUserId ?? authUserId ?? null;
      const { data, error } = await sb
        .from("activities")
        .insert(ownerUserId ? { ...row, owner_user_id: ownerUserId } : row)
        .select("id")
        .single();
      if (error) throw error;
      return data;
    },
  },
  mention_add: {
    scopes: ["mentions:write", "activities:write"],
    description:
      "Link an activity to an entity (mention). The WRITE targets exactly the entity you pass. " +
      "When entity_type is account or contact and the id is a CRM record, the activity's " +
      "account/contact link is written too (link_written in the response), so the activity " +
      "shows under that record. " +
      "For a contact identity that is a sub of another contact, the response also carries " +
      "canonical_contact_id — the master — so the caller can cite the person in its run log.",
    inputSchema: {
      type: "object",
      properties: {
        activity_id: { type: "string" },
        entity_type: { type: "string" },
        entity_id: { type: "string" },
      },
      required: ["activity_id", "entity_type", "entity_id"],
    },
    async run({ sb, args, authUserId, patOwnerUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const entityId = String(args.entity_id);
      const activityId = String(args.activity_id);
      const entityType = String(args.entity_type);
      const callerUserId = patOwnerUserId ?? authUserId ?? null;
      const { data, error } = await sb.from("mentions").insert({
        activity_id: activityId,
        entity_type: entityType,
        entity_id: entityId,
        ...(callerUserId ? { owner_user_id: callerUserId } : {}),
      }).select("id").single();
      if (error) throw error;

      // T#######: the piecemeal path (activity_create + mention_add) saved the
      // mention but not the activity_<kind>_links row the app reads, so the
      // activity showed "No CRM links". Write the account/contact link here.
      // Best effort: the mention above already succeeded and is never undone.
      const link = await writeMentionActivityLink(sb as unknown as LinkDb, {
        activityId,
        entityType,
        entityId,
        mentionId: String((data as { id: string }).id),
        callerUserId,
      });

      // Phase 3 of the contact canonical rollup, §3.4 / C16. The WRITER IS
      // UNCHANGED — the row above still carries the sub's id, because
      // activity/mention links record which identity was actually referenced
      // (D4: never rewrite a link to the master). This block only ANNOTATES the
      // response, so an agent that linked a sub learns the master exists.
      //
      // `entity_id` is polymorphic in practice: cb-activity-process passes a
      // search_entities id, while a caller working from a CRM record may pass a
      // contacts id. Both are resolved, contacts first; anything unresolvable
      // (an account, a deal, a mention-only entity) simply annotates null.
      // Failure here must never fail the write that already succeeded.
      let canonicalContactId: string | null = null;
      try {
        const { data: direct } = await sb
          .from("contacts")
          .select("id, canonical_contact_id")
          .eq("id", entityId)
          .maybeSingle();
        if (direct) {
          canonicalContactId = (direct as { canonical_contact_id: string | null }).canonical_contact_id ??
            (direct as { id: string }).id;
        } else {
          const { data: se } = await sb
            .from("search_entities")
            .select("record_table, record_id")
            .eq("id", entityId)
            .maybeSingle();
          const recordTable = (se as { record_table?: string | null } | null)?.record_table ?? null;
          const recordId = (se as { record_id?: string | null } | null)?.record_id ?? null;
          if (recordTable === "contacts" && recordId) {
            const { data: viaRecord } = await sb
              .from("contacts")
              .select("id, canonical_contact_id")
              .eq("id", recordId)
              .maybeSingle();
            if (viaRecord) {
              canonicalContactId =
                (viaRecord as { canonical_contact_id: string | null }).canonical_contact_id ??
                  (viaRecord as { id: string }).id;
            }
          }
        }
      } catch (e) {
        console.error("[mention_add] canonical annotation", e instanceof Error ? e.message : String(e));
      }

      return { ...(data as Record<string, unknown>), canonical_contact_id: canonicalContactId, ...link };
    },
  },
  contact_intake: {
    scopes: ["contacts:write", "accounts:write"],
    description:
      "Create (or reuse — deduped on email per owner) a contact + account via contact_intake_create. " +
      "Works for agent runtimes on a PAT (T#######): the owner is the token's owner, never a tool arg. " +
      "Returns {contact_id, account_id, reused, member_id, member_attached}. Pass member_id (campaign_members.id, " +
      "e.g. from campaign_members_list) to attach the contact to that existing member row while its contact_id is " +
      "null; the member's account is used for a new contact. A member that already has a different contact is " +
      "refused, never overwritten. campaign_id without member_id adds a new member as before.",
    inputSchema: {
      type: "object",
      properties: {
        email: { type: "string" },
        company_name: { type: "string" },
        full_name: { type: "string" },
        campaign_id: { type: "string" },
        member_id: {
          type: "string",
          description: "T####### — existing campaign_members.id to attach this contact to (only while its contact_id is null).",
        },
        metadata: { type: "object" },
      },
      required: ["email", "company_name"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const { data, error } = await sb.rpc("contact_intake_create", contactIntakeRpcArgs(args, patOwnerUserId, authUserId));
      if (error) throw error;
      return data;
    },
  },
  scorecard_get: {
    scopes: [],
    description:
      "Latest scorecard for a contact, account, or deal. contacts/accounts read entity_scorecards (enrichment). deals read deals.scorecard (ARMBAR first-class column — T#######).",
    inputSchema: {
      type: "object",
      properties: {
        record_table: { type: "string", enum: ["contacts", "accounts", "deals"] },
        record_id: { type: "string" },
      },
      required: ["record_id"],
    },
    async run({ sb, args, scopes, patOwnerUserId: _p, authUserId: _a, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b }) {
      const table = String(args.record_table ?? "contacts");
      const id = String(args.record_id ?? "");
      if (table !== "contacts" && table !== "accounts" && table !== "deals") {
        throw new Error("invalid_record_table");
      }
      const need =
        table === "accounts" ? "accounts:read" : table === "deals" ? "deals:read" : "contacts:read";
      if (!hasScopes(scopes, [need])) {
        throw new Error("insufficient_scope_for_scorecard");
      }
      if (table === "deals") {
        const { data, error } = await sb
          .from("deals")
          .select("id, name, scorecard, updated_at")
          .eq("id", id)
          .maybeSingle();
        if (error) throw error;
        if (!data) return null;
        return {
          record_table: "deals",
          record_id: data.id,
          name: data.name,
          payload: data.scorecard ?? null,
          source: "deals.scorecard",
          updated_at: data.updated_at,
        };
      }
      const { data, error } = await sb
        .from("entity_scorecards")
        .select("*")
        .eq("record_table", table)
        .eq("record_id", id)
        .order("computed_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  },
  campaign_list: {
    scopes: ["campaigns:read"],
    description: "List campaigns (newest first).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", default: 50, maximum: 200 } },
    },
    async run({ sb, args, authUserId: _authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const lim = Math.min(Number(args.limit ?? 50), 200);
      const { data, error } = await sb
        .from("campaigns")
        .select("id, name, status, campaign_type, goal, created_at")
        .order("created_at", { ascending: false })
        .limit(lim);
      if (error) throw error;
      return data ?? [];
    },
  },
  accounts_due_for_enrichment: {
    scopes: ["accounts:read"],
    description:
      "Accounts due for the account-enrich lane's research pass, ordered by staleness " +
      "(last_enriched_at ASC, NULLS FIRST — a never-researched account sorts before any " +
      "dated one). Also returns total_due, the whole backlog count, so a reconcile sweep " +
      "can report backlog size without a second call. This is the list-everything-oldest-" +
      "first enumeration primitive account-enrich needs to self-mint its next work item " +
      "when no work_item_id is dispatched — entity_match_search and search are name/query-" +
      "scoped resolvers and have no such mode (found missing on the account-enrich lane's " +
      "first real run, 2026-08-12; design (internal design doc)" +
      "2026-08-11_entity-graph-checkin-family.md §10 M2). Excludes merge-loser rows " +
      "(canonical_account_id set to something other than the row's own id — a tombstone " +
      "has nothing left to enrich) and processing_excluded rows (found 2026-08-15, " +
      "validate-mcp post-mortem 2026-08-15_account-enrich-backlog-899-accounts.md — the " +
      "unfiltered query queued 83 tombstones the lane can never usefully process).",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", default: 20, maximum: 100 } },
    },
    async run({ sb, args, authUserId: _authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const lim = Math.min(Number(args.limit ?? 20), 100);
      const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const dueFilter = `last_enriched_at.is.null,last_enriched_at.lt.${cutoffIso}`;
      // T#######: failed lookups retry on a 3-day backoff, not every call.
      const backoffIso = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const backoffFilter = `last_enrich_attempt_at.is.null,last_enrich_attempt_at.lt.${backoffIso}`;

      // canonical_account_id is NOT NULL (self-referencing for masters, per
      // (earlier migration)), so "is a merge loser"
      // (canonical_account_id <> id) is a same-row column comparison PostgREST's
      // filter grammar can't express directly — fetch the candidate set with the
      // literal-comparable filters (due + not processing_excluded) and drop
      // merge-losers client-side, over-fetching to keep `limit` accurate.
      const OVERFETCH = 4; // 83 of 899 (~9%) are merge-losers per the 2026-08-15 audit
      const { data: candidates, error } = await sb
        .from("accounts")
        .select("id, slug, name, domain, last_enriched_at, canonical_account_id")
        .or(dueFilter)
        .or(backoffFilter)
        .eq("processing_excluded", false)
        .order("last_enriched_at", { ascending: true, nullsFirst: true })
        .limit(lim * OVERFETCH);
      if (error) throw error;

      const data = (candidates ?? [])
        .filter((r) => r.canonical_account_id === r.id)
        .slice(0, lim)
        .map(({ canonical_account_id: _c, ...rest }) => rest);

      // total_due: same due+not-excluded filter, minus merge-losers, counted in one
      // pass since Postgres can't express the column self-compare via .or() either.
      const { data: allDue, error: countError } = await sb
        .from("accounts")
        .select("id, canonical_account_id")
        .or(dueFilter)
        .or(backoffFilter)
        .eq("processing_excluded", false);
      if (countError) throw countError;
      const total_due = (allDue ?? []).filter((r) => r.canonical_account_id === r.id).length;

      return { accounts: data, total_due, cutoff: cutoffIso };
    },
  },
  campaign_members_list: {
    scopes: ["campaigns:read"],
    description: "List members of a campaign with joined contact/account fields.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: { type: "string" } },
      required: ["campaign_id"],
    },
    async run({ sb, args, authUserId: _authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const cid = String(args.campaign_id ?? "");
      if (!cid) throw new Error("campaign_id required");
      const { data, error } = await sb
        .from("campaign_members")
        .select("*, contacts(full_name,email), accounts(name,domain)")
        .eq("campaign_id", cid);
      if (error) throw error;
      return data ?? [];
    },
  },
  sdr_member_add_dedupe_check: {
    scopes: ["campaigns:read"],
    description:
      "T#######/T####### — call BEFORE creating an account or campaign_member_add / " +
      "contact_intake. Owner-wide name+domain match (not just this campaign's members), " +
      "including disqualified/suppressed. verdict: new | reuse | skip_existing_member | " +
      "uncertain | reject | skipped_sibling_campaign (T#######: account already on a sibling " +
      "campaign per campaigns.metadata.sdr.sibling_campaign_ids; bypass with " +
      "dual_membership_opt_in=true). reject reasons: product_platform, geo_mismatch, " +
      "domain_mismatch, source_url_domain_mismatch. T#######: verdict skipped_relationship " +
      "(reason 'relationship=warm|partner|customer|personal') when the contact (contact_id) or " +
      "matched account carries a non-cold relationship — skip it unless relationship_override=true. " +
      "Never auto-merges. Raw SQL insert is not a substitute.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string" },
        name: { type: "string", description: "Candidate company name." },
        domain: { type: "string", description: "Candidate domain; omit/null = no-signal." },
        account_id: {
          type: "string",
          description: "Existing account id — loads name/domain when those args are omitted. Excluded from duplicate hits.",
        },
        evidence: {
          type: "string",
          description: "Address / snippet. Required for geo-inventory when the name and domain do not already show Central Oregon.",
        },
        source_url: {
          type: "string",
          description: "Page on the company's own domain. Host must match domain or the check rejects.",
        },
        dual_membership_opt_in: {
          type: "boolean",
          description: "T####### — true bypasses the sibling-campaign block (account intentionally on both siblings).",
        },
        contact_id: {
          type: "string",
          description: "T####### — candidate contact; its relationship (warm/partner/customer/personal) is checked before its account's.",
        },
        relationship_override: {
          type: "boolean",
          description: "T####### — true skips the relationship check (a deliberate add of a warm/partner contact). Default false.",
        },
      },
      required: ["campaign_id"],
    },
    async run({ sb, args }) {
      const campaignId = String(args.campaign_id ?? "").trim();
      if (!campaignId) throw new Error("campaign_id required");
      const { data, error } = await sb.rpc("sdr_member_add_dedupe_check", {
        p_campaign_id: campaignId,
        p_name: args.name != null ? String(args.name) : null,
        p_domain: args.domain != null ? String(args.domain) : null,
        p_account_id: args.account_id != null ? String(args.account_id) : null,
        p_evidence: args.evidence != null ? String(args.evidence) : null,
        p_source_url: args.source_url != null ? String(args.source_url) : null,
        p_dual_membership_opt_in: args.dual_membership_opt_in === true,
      });
      if (error) throw error;
      const result = data as SdrDedupeResult | null;
      // T####### — a newsletter opt-out is refused before the override is even looked at.
      if (result == null || result.verdict === "new" || result.verdict === "reuse") {
        const optSkip = await coldNewsletterOptOutSkip(
          sb,
          campaignId,
          args.contact_id != null ? String(args.contact_id) : null,
        );
        if (optSkip) return { ...(result ?? {}), ...optSkip };
      }
      // T####### — only a row that would otherwise proceed needs the relationship check.
      if (
        args.relationship_override !== true &&
        (result == null || result.verdict === "new" || result.verdict === "reuse")
      ) {
        const contactId = args.contact_id != null ? String(args.contact_id) : null;
        const accountId = result?.account_id ?? (args.account_id != null ? String(args.account_id) : null);
        if (contactId || accountId) {
          const { data: rel, error: relErr } = await sb.rpc("outreach_relationship_check", {
            p_contact_id: contactId,
            p_account_id: accountId,
          });
          if (relErr) throw relErr;
          const skip = relationshipSkip(rel as OutreachRelationshipCheck | null);
          if (skip) return { ...(result ?? {}), ...skip };
        }
      }
      return data;
    },
  },
  campaign_member_add: {
    scopes: ["campaigns:write"],
    description:
      "Add a contact or account to a campaign. Runs sdr_member_add_dedupe_check " +
      "first (T#######/T#######): reject / skip_existing_member / uncertain return " +
      "without insert; skipped_sibling_campaign (T#######) when the account is already on a " +
      "sibling campaign unless dual_membership_opt_in=true; reuse swaps in the existing account_id. Pass name+domain+" +
      "source_url (no account_id) to mint via sdr_mint_account_for_campaign — do not " +
      "INSERT accounts or campaign_members with raw SQL. DQ/suppressed members are hits. " +
      "T#######: a contact/account whose relationship is warm|partner|customer|personal returns " +
      "{skipped:true, verdict:'skipped_relationship', reason:'relationship=warm'} without insert " +
      "unless relationship_override=true (stamped on metadata.relationship_override). " +
      "T#######: on a cold (non-newsletter) campaign, a contact with a newsletter unsubscribe or " +
      "complaint returns {skipped:true, verdict:'skipped_newsletter_opt_out', reason:'newsletter_opt_out=<kind>', " +
      "overridable:false}; relationship_override does not get past it.",
    inputSchema: {
      type: "object",
      properties: {
        campaign_id: { type: "string" },
        contact_id: { type: "string" },
        account_id: { type: "string" },
        name: { type: "string", description: "Company name. With domain, mints the account when account_id is omitted." },
        domain: { type: "string", description: "Registrable domain for a mint. Must match source_url." },
        evidence: { type: "string", description: "Bend/Central Oregon address or snippet for geo-inventory." },
        source_url: { type: "string", description: "Verified URL on the company's own domain. Required to mint." },
        dual_membership_opt_in: {
          type: "boolean",
          description: "T####### — true bypasses the sibling-campaign block and stamps metadata.sdr.dual_membership_opt_in on the member.",
        },
        relationship_override: {
          type: "boolean",
          description: "T####### — true adds a warm/partner/customer/personal contact anyway; stamps metadata.relationship_override. Default false.",
        },
        relationship_override_reason: {
          type: "string",
          description: "Why the override is deliberate (stored on metadata.relationship_override_reason).",
        },
      },
      required: ["campaign_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const campaignId = String(args.campaign_id ?? "");
      const contactId = args.contact_id != null ? String(args.contact_id) : null;
      let accountId = args.account_id != null ? String(args.account_id) : null;
      const candName = args.name != null ? String(args.name).trim() : "";
      const candDomain = args.domain != null ? String(args.domain).trim() : "";
      const evidence = args.evidence != null ? String(args.evidence) : null;
      const sourceUrl = args.source_url != null ? String(args.source_url).trim() : "";
      const dualOptIn = args.dual_membership_opt_in === true;
      if (!campaignId || (!contactId && !accountId && !(candName && candDomain))) {
        throw new Error("campaign_id and contact_id or account_id or name+domain required");
      }

      let checkAccountId = accountId;
      if (!checkAccountId && contactId) {
        const { data: contact, error: contactErr } = await sb
          .from("contacts")
          .select("account_id")
          .eq("id", contactId)
          .limit(1)
          .maybeSingle();
        if (contactErr) throw contactErr;
        checkAccountId = (contact as { account_id?: string | null } | null)?.account_id ?? null;
      }
      const { data: checkRaw, error: checkErr } = await sb.rpc("sdr_member_add_dedupe_check", {
        p_campaign_id: campaignId,
        p_name: candName || null,
        p_domain: candDomain || null,
        p_account_id: checkAccountId,
        p_evidence: evidence,
        p_source_url: sourceUrl || null,
        p_dual_membership_opt_in: dualOptIn,
      });
      if (checkErr) throw checkErr;
      const check = checkRaw as SdrDedupeResult | null;
      if (
        check?.verdict === "reject" ||
        check?.verdict === "skip_existing_member" ||
        check?.verdict === "skipped_sibling_campaign" ||
        check?.verdict === "uncertain"
      ) {
        return { skipped: true, reason: check.reason ?? check.verdict, ...check };
      }
      if (check?.verdict === "reuse" && check.account_id && !contactId) {
        accountId = check.account_id;
      }

      // T####### — a newsletter unsubscribe / complaint never enters a cold campaign,
      // relationship_override or not. The campaign_members trigger is the backstop.
      const optSkip = await coldNewsletterOptOutSkip(sb, campaignId, contactId);
      if (optSkip) return optSkip;

      // T####### — warm / partner / customer / personal never enter an outreach pull
      // without an explicit override. The campaign_members trigger is the backstop.
      const relOverride = args.relationship_override === true;
      const relAccountId = accountId ?? checkAccountId;
      if (!relOverride && (contactId || relAccountId)) {
        const { data: rel, error: relErr } = await sb.rpc("outreach_relationship_check", {
          p_contact_id: contactId,
          p_account_id: relAccountId,
        });
        if (relErr) throw relErr;
        const skip = relationshipSkip(rel as OutreachRelationshipCheck | null);
        if (skip) return skip;
      }

      const ownerUserId = await resolveCampaignMemberOwner({
        sb,
        campaignId,
        patOwnerUserId,
        authUserId,
      });
      if (!accountId && !contactId) {
        if (!ownerUserId) throw new Error("campaign_member_add: no owner for account mint");
        const { data: mintedRaw, error: mintErr } = await sb.rpc("sdr_mint_account_for_campaign", {
          p_campaign_id: campaignId,
          p_owner: ownerUserId,
          p_name: candName,
          p_domain: candDomain,
          p_source_url: sourceUrl,
          p_evidence: evidence,
        });
        if (mintErr) throw mintErr;
        const minted = mintedRaw as {
          skipped?: boolean;
          account_id?: string | null;
          verdict?: string;
          reason?: string | null;
        } | null;
        if (!minted || minted.skipped || !minted.account_id) {
          return { skipped: true, reason: minted?.reason ?? minted?.verdict ?? "reject", ...(minted ?? {}) };
        }
        accountId = minted.account_id;
      }
      const sdr: Record<string, string | boolean> = {};
      if (dualOptIn) sdr.dual_membership_opt_in = true;
      if (sourceUrl) {
        sdr.src = "sdr-engine";
        sdr.source_url = sourceUrl;
      }
      if (evidence && evidence.trim()) sdr.evidence = evidence.trim();
      const insertRow: Record<string, unknown> = {
        campaign_id: campaignId,
        contact_id: contactId,
        account_id: accountId,
        owner_user_id: ownerUserId,
      };
      const memberMeta: Record<string, unknown> = {};
      if (Object.keys(sdr).length > 0) memberMeta.sdr = sdr;
      if (relOverride) {
        memberMeta.relationship_override = true;
        const why = args.relationship_override_reason != null ? String(args.relationship_override_reason).trim() : "";
        if (why) memberMeta.relationship_override_reason = why;
      }
      if (Object.keys(memberMeta).length > 0) insertRow.metadata = memberMeta;
      const { data, error } = await sb
        .from("campaign_members")
        .insert(insertRow)
        .select("id")
        .single();
      if (error) throw error;
      return data;
    },
  },
  campaign_member_update: {
    scopes: ["campaigns:write"],
    description:
      "Update a campaign_members row's member_status and/or metadata.sdr (merged, never " +
      "replaced) via public.campaign_member_update — the write path for SDR DQ/suppress " +
      "moves (member_status, dq_reason, suppress_kind, suppress_until, gmail_thread, " +
      "contact_gap, ...) that previously needed service-role SQL, because campaign_members " +
      "is on neither entity_field_write's table allow-list nor the approvals table+fields " +
      "shape (T#######). Resolve the target row by member_id, or by campaign_id + " +
      "(contact_id or account_id) when the row id isn't already known (e.g. from " +
      "campaign_members_list). member_status must be one of targeted|contacted|engaged|" +
      "qualified|booked|converted|disqualified; status_changed_at is stamped only when " +
      "member_status actually changes. T#######: set_contact_id attaches a contact to a row whose " +
      "contact_id is null (resolve the row by member_id); a non-null contact_id is never overwritten.",
    inputSchema: {
      type: "object",
      properties: {
        member_id: { type: "string", description: "campaign_members.id — resolves the row directly." },
        campaign_id: { type: "string", description: "Used with contact_id/account_id when member_id is not known." },
        contact_id: { type: "string" },
        account_id: { type: "string" },
        member_status: {
          type: "string",
          enum: ["targeted", "contacted", "engaged", "qualified", "booked", "converted", "disqualified"],
        },
        metadata_sdr: {
          type: "object",
          description:
            "Merged into metadata.sdr (dq_reason, suppress_kind, suppress_until, gmail_thread, " +
            "contact_gap, ...) — never replaces the object. A permanent opt-out/hard-no is " +
            "member_status=disqualified with no suppress_until; a temporary suppression " +
            "(sops/sdr §Temporary suppression) also sets suppress_kind='temporary' + suppress_until.",
        },
        set_contact_id: {
          type: "string",
          description:
            "T####### — contacts.id to SET on the row while its contact_id is null. The same contact again is a " +
            "no-op; a different existing contact_id is refused (never overwritten). contact_id stays a row finder.",
        },
        actor: { type: "string", description: "Who/what is writing; defaults to the token identity." },
        src: { type: "string", default: "agent", description: "Provenance source stamped into metadata.sdr." },
      },
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      let memberId = args.member_id != null ? String(args.member_id).trim() : "";
      if (!memberId) {
        const campaignId = args.campaign_id != null ? String(args.campaign_id).trim() : "";
        const contactId = args.contact_id != null ? String(args.contact_id).trim() : "";
        const accountId = args.account_id != null ? String(args.account_id).trim() : "";
        if (!campaignId || (!contactId && !accountId)) {
          throw new Error(
            "campaign_member_update: member_id, or campaign_id + (contact_id or account_id), required",
          );
        }
        let q = sb.from("campaign_members").select("id").eq("campaign_id", campaignId);
        q = contactId ? q.eq("contact_id", contactId) : q.eq("account_id", accountId);
        const { data: row, error: findErr } = await q.maybeSingle();
        if (findErr) throw findErr;
        if (!row) throw new Error("campaign_member_update: no matching campaign_members row");
        memberId = (row as { id: string }).id;
      }
      const setContactId = args.set_contact_id != null ? String(args.set_contact_id).trim() : "";
      if (args.member_status == null && args.metadata_sdr == null && !setContactId) {
        throw new Error("campaign_member_update: member_status, metadata_sdr or set_contact_id required");
      }
      const actor = args.actor != null && String(args.actor).trim().length
        ? String(args.actor).trim()
        : (patOwnerUserId ?? authUserId);
      if (!actor) throw new Error("campaign_member_update: no actor (token identity) available");
      const src = args.src != null ? String(args.src).trim() : "agent";
      const { data, error } = await sb.rpc("campaign_member_update", {
        p_member_id: memberId,
        p_member_status: args.member_status != null ? String(args.member_status) : null,
        p_metadata_sdr: (args.metadata_sdr as object) ?? null,
        p_actor: actor,
        p_src: src,
        p_contact_id: setContactId || null,
      });
      if (error) throw error;
      return data;
    },
  },
  approval_create: {
    scopes: ["approvals:write"],
    description:
      "Create a pending approval. Entity create/update MUST send on_approve or table+fields " +
      "(legal columns only — see skill approval-entity-shapes). Never use item_type=manual to " +
      "propose a new account/contact/campaign. FKs: uuid or slug; card shows the entity name. " +
      "Decision cards carry metadata.irac {issue, rules, analysis, conclusion, confidence}.",
    inputSchema: {
      type: "object",
      properties: {
        item_type: { type: "string", default: "manual" },
        item_id: { type: "string" },
        item_snapshot: { type: "object" },
        requested_by: { type: "string", default: "mcp" },
        assigned_to: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        wiki_source_path: { type: "string" },
        metadata: { type: "object" },
        on_approve: {
          type: "object",
          description:
            "Dispatcher payload. For creates: {kind:'entity_create', table, fields}. " +
            "Required for graph_entity_create / project_create / graph_entity_update.",
        },
        table: {
          type: "string",
          description: "Shorthand → on_approve.table (accounts|contacts|deals|projects|campaigns|territories).",
        },
        fields: {
          type: "object",
          description: "Shorthand → on_approve.fields. Must match approval_entity_shapes for that table.",
        },
        work_item_id: {
          type: "string",
          description:
            "cockpit_question cards (T#######): the work item you are asking from (uuid). It becomes " +
            "metadata.origin, and the person's answer wakes that work item's session directly. Omitted: your " +
            "live claim is used; no claim with a session -> the card is flagged origin_missing.",
        },
        ...AFTER_SCHEMA,
      },
    },
    async run({ sb, args, authUserId: _authUserId, requestStartedMs: _requestStartedMs, serviceSb, bearerForEdge: _b, actorRuntimeId }) {
      const after = parseAfter(args);
      const itemType = String(args.item_type ?? (args.table ? "graph_entity_create" : "manual"));
      const onApprove = buildOnApprove(args);
      requireTypedCreateShape(itemType, onApprove);
      let metadata: Record<string, unknown> =
        args.metadata != null && typeof args.metadata === "object" && !Array.isArray(args.metadata)
          ? stripOverrideKey({ ...(args.metadata as Record<string, unknown>) })
          : {};
      // T#######: the asking work item -> metadata.origin (the DB trigger resolves the rest:
      // session, task, runtime). Only for question cards; never overrides a caller's origin.
      if (itemType === "cockpit_question" && typeof args.work_item_id === "string" && args.work_item_id.trim()) {
        const prev = metadata.origin && typeof metadata.origin === "object" && !Array.isArray(metadata.origin)
          ? (metadata.origin as Record<string, unknown>)
          : {};
        metadata = { ...metadata, origin: { ...prev, work_item_id: args.work_item_id.trim() } };
      }
      // T####### hygiene: every card must say what the operator is deciding (the DB trigger
      // approvals_require_title enforces the same rule for every producer).
      if (!String(args.title ?? "").trim() && !String(args.summary ?? "").trim()) {
        throw new Error(
          `approval_create: a pending card needs a title or summary (producer: requested_by=${String(args.requested_by ?? "mcp")}, item_type=${itemType})`,
        );
      }
      // T####### hygiene: one pending card per (task, item_type). A second call for the
      // same task returns the existing card instead of minting a twin.
      const dupTaskIds = approvalTaskIdsFromMetadata(metadata);
      if (dupTaskIds.length) {
        const existing = await findPendingApprovalForTasks(sb, itemType, dupTaskIds);
        if (existing) {
          return {
            id: existing,
            deduped: true,
            note: `a pending ${itemType} card already exists for this task; returned it instead of creating a duplicate`,
            url: cockpitDeepLink("approvals", existing),
            actor_runtime_id: actorRuntimeId ?? null,
          };
        }
      }
      // T#######: validate predecessors before anything is written.
      if (after) await validateAfter(sb, after);
      if (onApprove) {
        metadata = await attachPriorCreateDecisions(sb, itemType, onApprove, metadata);
      }
      const row: Record<string, unknown> = {
        item_type: itemType,
        item_id: String(args.item_id ?? crypto.randomUUID()),
        item_snapshot: (args.item_snapshot as object) ?? {},
        requested_by: String(args.requested_by ?? "mcp"),
        assigned_to: String(args.assigned_to ?? ""),
        status: "pending",
      };
      if (args.title != null) row.title = String(args.title);
      if (args.summary != null) row.summary = String(args.summary);
      if (args.wiki_source_path != null) row.wiki_source_path = String(args.wiki_source_path);
      if (Object.keys(metadata).length) row.metadata = metadata;
      if (onApprove) row.on_approve = onApprove;
      const { data, error } = await sb.from("approvals").insert(row).select("id").single();
      if (error) throw error;
      // T#######: stamp the validated declared runtime on the card (service client — the
      // column is not caller-writable through RLS; the value was validated by the dispatcher).
      if (actorRuntimeId && data?.id) {
        const { error: stampErr } = await serviceSb.from("approvals")
          .update({ actor_runtime_id: actorRuntimeId }).eq("id", data.id);
        if (stampErr) console.error("[mcp] approval_create actor stamp", stampErr.message);
      }
      let afterResult: { added: unknown[]; skipped_existing: number } | undefined;
      if (after && data?.id) {
        // T#######: edges in the same call; failure deletes the card (no unordered leftovers).
        afterResult = await applyAfter(sb, serviceSb, data.id as string, after, {
          requireMerged: args.after_require_merged === true,
          actor: "actor:mcp",
          actorRuntimeId: actorRuntimeId ?? null,
        });
      }
      return {
        ...data,
        url: cockpitDeepLink("approvals", data?.id),
        actor_runtime_id: actorRuntimeId ?? null,
        ...(afterResult ? { after: afterResult } : {}),
      };
    },
  },
  approval_list: {
    scopes: ["approvals:read"],
    description:
      "List approvals in the person's queue order (the same public.approval_dependency_state order Cockpit /deck and " +
      "/approvals use). Each pending card carries queue_position, state (ready|waiting|flagged), waiting_on[] " +
      "unblocks[] (ids) and kicks_off[] (what approving it starts), plus the CoS ranking (priority_tier, priority_rank, rank_reason, " +
      "ready_as_of, ranked_by, review_as_of, new_since_review, not_yet_reviewed — T#######; set it with approval_rank_set). " +
      "Pending cards come first (visible cards by queue_position — CoS tier/rank first — then hidden = waiting AND unranked), then " +
      "decided cards newest first. ready_only hides waiting cards; compact drops the large payload fields.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", default: 50, maximum: 200 },
        status: { type: "string" },
        item_type: { type: "string", description: "Only this item_type." },
        ready_only: {
          type: "boolean",
          default: false,
          description: "Only pending cards that are not waiting on a predecessor (what the person sees by default).",
        },
        compact: {
          type: "boolean",
          default: false,
          description: "Drop item_snapshot, proposed_payload and agent_irac from each row.",
        },
      },
    },
    async run({ sb, args, authUserId: _authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      const lim = Math.min(Number(args.limit ?? 50), 200);
      const readyOnly = args.ready_only === true;
      const st = readyOnly ? "pending" : (args.status ? String(args.status) : null);
      const itemType = args.item_type ? String(args.item_type) : null;
      const wantsPending = st == null || st === "pending";

      // T#######: one ordering function for Cockpit and agents. A missing/erroring rpc
      // degrades to the old newest-first list rather than failing the tool.
      let states: Array<{ approval_id: string; dep_state?: string | null; waiting_on?: unknown; unblocks?: unknown; queue_rank?: number | null; kicks_off?: unknown }> | null = null;
      if (wantsPending) {
        const { data: depRows, error: depErr } = await sb.rpc("approval_dependency_state", { p_approval_ids: null });
        if (depErr) console.error("[mcp] approval_list dependency state", depErr.message);
        else states = (depRows ?? []) as typeof states;
      }

      const build = () => {
        let q = sb.from("approvals").select("*").order("created_at", { ascending: false });
        if (itemType) q = q.eq("item_type", itemType);
        return q;
      };
      let rows: Record<string, unknown>[] = [];
      if (wantsPending) {
        // Every pending card is needed to order the queue; the limit applies after the sort.
        const { data, error } = await build().eq("status", "pending").limit(1000);
        if (error) throw error;
        rows = (data ?? []) as Record<string, unknown>[];
      }
      if (st == null) {
        const { data, error } = await build().neq("status", "pending").limit(lim);
        if (error) throw error;
        rows = rows.concat((data ?? []) as Record<string, unknown>[]);
      } else if (st !== "pending") {
        const { data, error } = await build().eq("status", st).limit(lim);
        if (error) throw error;
        rows = (data ?? []) as Record<string, unknown>[];
      }

      let ordered = orderByQueue(rows, states) as Record<string, unknown>[];
      if (readyOnly) ordered = ordered.filter((r) => r.state !== "waiting");
      return ordered.slice(0, lim).map((row) => {
        const out: Record<string, unknown> = { ...row, url: cockpitDeepLink("approvals", row.id as string) };
        if (args.compact === true) for (const k of APPROVAL_COMPACT_DROP) delete out[k];
        return out;
      });
    },
  },
  approval_rank_set: {
    scopes: ["approvals:write"],
    description:
      "Set the CoS priority order of pending approvals (T#######). An ORDERING write, never a decision: it does " +
      "not touch status, decision or on_approve. items: [{approval_id, tier: do_now|today|backlog|hold, rank?: 1 = top " +
      "within the tier, reason?: one line shown on the card}]. ready_as_of (default now) is the review this ranking " +
      "belongs to; Cockpit shows 'Ranked by CoS as of <date>' and flags later cards 'new since review'. clear=true " +
      "removes the ranking from the listed cards. Decided or missing cards are skipped and returned in refused[]. " +
      "Requires actor_runtime_id. Run it at the end of every open-items review over every pending card.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              approval_id: { type: "string" },
              tier: { type: "string", enum: ["do_now", "today", "backlog", "hold"] },
              rank: { type: "integer", minimum: 1 },
              reason: { type: "string" },
            },
            required: ["approval_id"],
          },
        },
        ready_as_of: { type: "string", description: "ISO timestamp of the review (default: now)." },
        note: { type: "string", description: "Free text recorded on each approval_rank_events row." },
        clear: { type: "boolean", default: false },
      },
      required: ["items"],
    },
    async run({ sb, args, actorRuntimeId }) {
      if (!actorRuntimeId) {
        throw new Error("approval_rank_set: actor_runtime_id is required (ranking is attributed to a runtime)");
      }
      if (!Array.isArray(args.items) || args.items.length === 0) {
        throw new Error("approval_rank_set: items must be a non-empty array of {approval_id, tier, rank?, reason?}");
      }
      const { data, error } = await sb.rpc("approval_rank_set", {
        p_items: args.items,
        p_ready_as_of: args.ready_as_of != null && String(args.ready_as_of).trim() ? String(args.ready_as_of) : null,
        p_note: args.note != null ? String(args.note) : null,
        p_actor_runtime_id: actorRuntimeId,
        p_clear: args.clear === true,
      });
      if (error) throw error;
      return data;
    },
  },
  approval_resolve: {
    scopes: ["approvals:write"],
    description:
      "Resolve an approval by id, through public.resolve_approval(). The handler passes an agent " +
      "actor from THIS token, never from tool arguments. A signed-in user JWT is recorded as " +
      "auth.uid() / human — resolve_approval ignores the passed actor. A PAT (service role, no " +
      "session) keeps the passed agent. Human-only classes (public.approval_human_only_classes) " +
      "can be approved only by is_owner() or is_admin(). A member cannot approve their own card. A PAT is refused. " +
      "A task start card (task_promote) can be approved only by a person signed in to Cockpit: this tool can " +
      "reject or defer one, not approve it, on a PAT and on an OAuth session. " +
      "A card that is already decided returns {resolved:false, reason:'already_decided'} rather " +
      "than raising — a decided row is terminal.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["approved", "rejected", "deferred"] },
        decision_notes: { type: "string" },
        approve_anyway: {
          type: "boolean",
          description:
            "Only with status=approved: override a card that is waiting on unmet predecessors. " +
            "Recorded in decision_notes / metadata.dependency_overridden. Without it a waiting card " +
            "returns {ok:false, error:'waiting', waiting_on}.",
        },
      },
      required: ["id", "status"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, requestStartedMs: _requestStartedMs, serviceSb: _serviceSb, bearerForEdge: _b }) {
      // Identity comes from the authenticated token, NOT from args — the whole
      // point of the RPC. `agent` is hardcoded: every path that reaches this tool
      // is an agent, including one holding an OAuth session JWT.
      const actor = `mcp:${patOwnerUserId ?? authUserId ?? "unknown"}`;
      // T#######: "approve anyway" is a parameter of the approve call. resolve_approval_override
      // authorises, approves and consumes the override in one transaction — nothing is written
      // to the card beforehand, so a refused call leaves no override behind.
      const override = args.approve_anyway === true && String(args.status) === "approved";
      const { data, error } = override
        ? await sb.rpc("resolve_approval_override", {
          p_id: String(args.id),
          p_notes: args.decision_notes != null ? String(args.decision_notes) : null,
          p_actor: actor,
          p_actor_kind: "agent",
        })
        : await sb.rpc("resolve_approval", {
          p_id: String(args.id),
          p_status: String(args.status),
          p_notes: args.decision_notes != null ? String(args.decision_notes) : null,
          p_actor: actor,
          p_actor_kind: "agent",
        });
      if (error) {
        const waiting = mapWaitingError(error);
        if (waiting) return waiting;
        throw error;
      }
      return data;
    },
  },
  deal_proposals: {
    scopes: ["deals:read"],
    description: "List pending deal proposals from ingestion — proposed names with activity counts, ready for approve/dismiss.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", default: 50, maximum: 200 },
      },
    },
    async run({ serviceSb, args }) {
      const lim = Math.min(Number(args.limit ?? 50), 200);
      const { data, error } = await serviceSb.rpc("aggregate_deal_proposals", { p_limit: lim });
      if (error) {
        const { data: fallback, error: fe } = await serviceSb
          .from("activities")
          .select("proposed_deal_name")
          .not("proposed_deal_name", "is", null)
          .limit(500);
        if (fe) throw fe;
        const counts = new Map<string, number>();
        for (const r of (fallback ?? []) as { proposed_deal_name: string }[]) {
          counts.set(r.proposed_deal_name, (counts.get(r.proposed_deal_name) ?? 0) + 1);
        }
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, lim)
          .map(([name, count]) => ({ proposed_deal_name: name, activity_count: count }));
      }
      return data;
    },
  },
  deal_proposal_resolve: {
    scopes: ["deals:write"],
    description: "Approve or dismiss a proposed deal name. approve=true creates the deal and links activities; approve=false clears proposals.",
    inputSchema: {
      type: "object",
      properties: {
        proposed_deal_name: { type: "string", description: "Exact proposed name to resolve" },
        approve: { type: "boolean", description: "true=create deal+link, false=dismiss" },
        domain_id: { type: "string", description: "Optional domain_id for the new deal" },
      },
      required: ["proposed_deal_name", "approve"],
    },
    async run({ serviceSb, args }) {
      const name = String(args.proposed_deal_name ?? "").trim();
      if (!name) throw new Error("proposed_deal_name required");
      const approve = args.approve === true;

      const { data: sample } = await serviceSb
        .from("activities")
        .select("owner_user_id")
        .eq("proposed_deal_name", name)
        .limit(1)
        .maybeSingle();
      const owner = (sample as { owner_user_id?: string })?.owner_user_id;
      if (!owner) throw new Error("no activities with that proposal");

      if (approve) {
        const domainId = typeof args.domain_id === "string" ? args.domain_id : null;
        const { data: ins, error: ie } = await serviceSb
          .from("deals")
          .insert({ owner_user_id: owner, name, status: "open", domain_id: domainId } as never)
          .select("id")
          .single();
        if (ie) throw ie;
        const dealId = (ins as { id: string }).id;
        await serviceSb
          .from("activities")
          .update({ deal_id: dealId, proposed_deal_name: null } as never)
          .eq("proposed_deal_name", name)
          .eq("owner_user_id", owner);
        return { action: "approved", deal_id: dealId, name };
      }

      await serviceSb
        .from("activities")
        .update({ proposed_deal_name: null } as never)
        .eq("proposed_deal_name", name)
        .eq("owner_user_id", owner);
      return { action: "dismissed", name };
    },
  },

  deals_list: {
    scopes: ["deals:read"],
    description:
      "List CRM pipeline deals for the signed-in user. Fields include stage (Lead…Closed Lost), closed, forecast_category, forecast_percentage, amounts, account_id, dates, plus Globex fields (scorecard, deal_summary, deal_details, product_offering, strategic_questions, next_steps). Not the same as deal_proposals (ingestion proposals). The default page (limit, sorted by updated_at desc) can miss an older-touched deal entirely — pass `id` (exact) or `name` (partial, case-insensitive) to fetch a specific deal regardless of recency.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Max rows (default 40, max 100)" },
        status: { type: "string", description: "Optional legacy status filter: open | won | lost | stalled" },
        closed: { type: "boolean", description: "Optional: filter by deals.closed (false = open pipeline)" },
        id: { type: "string", description: "Optional: exact deal id — bypasses the recency-sorted page entirely" },
        name: { type: "string", description: "Optional: partial, case-insensitive match on deals.name — use this to find a specific deal that may have aged off the default page" },
        lead_source: {
          type: "string",
          enum: [...DEAL_LEAD_SOURCES, "none"],
          description: "Optional: filter by deals.lead_source; 'none' = not yet set (NULL).",
        },
      },
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) throw new Error("no_owner_resolved");
      const lim = Math.min(100, Math.max(1, Number(args.limit) || 40));
      const st = args.status != null ? String(args.status).trim() : "";
      const dealId = args.id != null ? String(args.id).trim() : "";
      const nameFilter = args.name != null ? String(args.name).trim() : "";
      let q = serviceSb.from("deals")
        .select(
          "id, name, stage, status, closed, forecast_category, forecast_percentage, amount_cents, value, account_id, domain_id, close_date, lead_source, scorecard, deal_summary, deal_details, product_offering, strategic_questions, next_steps, updated_at, created_at",
        )
        .eq("owner_user_id", owner)
        .order("updated_at", { ascending: false })
        .limit(lim);
      if (st) q = q.eq("status", st);
      if (typeof args.closed === "boolean") q = q.eq("closed", args.closed);
      if (dealId) q = q.eq("id", dealId);
      if (nameFilter) q = q.ilike("name", containsPattern(nameFilter));
      const ls = args.lead_source != null ? String(args.lead_source).trim() : "";
      if (ls === "none") q = q.is("lead_source", null);
      else if (ls) {
        if (!(DEAL_LEAD_SOURCES as readonly string[]).includes(ls)) {
          throw new Error(`deals_list: lead_source must be one of ${[...DEAL_LEAD_SOURCES, "none"].join(" | ")}`);
        }
        q = q.eq("lead_source", ls);
      }
      const { data, error } = await q;
      if (error) throw error;
      return { deals: data ?? [], count: (data ?? []).length };
    },
  },

  // T####### — generic-by-design deal write, starting with lead_source. Routed
  // through apply_field_write (same provenance chokepoint as deal_scorecard_set
  // and entity_field_write) so it records field_history and honors precedence.
  deal_update: {
    scopes: ["deals:write"],
    description:
      "Update writable fields on a deal via apply_field_write (provenance + field_history). " +
      "Currently supports lead_source — the channel that produced the deal: " +
      DEAL_LEAD_SOURCES.join(" | ") +
      " (pass null to clear). For other columns use entity_field_write(table='deals'); " +
      "for ARMBAR / narrative fields use deal_scorecard_set.",
    inputSchema: {
      type: "object",
      properties: {
        deal_id: { type: "string", description: "deals.id uuid" },
        lead_source: {
          type: ["string", "null"],
          description: `Channel that produced the deal: ${DEAL_LEAD_SOURCES.join(" | ")}. null clears it.`,
        },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        src: { type: "string", enum: ["agent", "crm", "import"], default: "agent" },
        actor: { type: "string" },
      },
      required: ["deal_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const dealId = args.deal_id != null ? String(args.deal_id).trim() : "";
      if (!dealId) throw new Error("deal_update: deal_id is required");
      const src = args.src != null ? String(args.src).trim() : "agent";
      if (!["agent", "crm", "import"].includes(src)) {
        throw new Error("deal_update: src must be agent|crm|import");
      }
      const actor = args.actor != null && String(args.actor).trim()
        ? String(args.actor).trim()
        : (patOwnerUserId ?? authUserId ?? "mcp");
      const confidence =
        args.confidence != null && Number.isFinite(Number(args.confidence))
          ? Number(args.confidence)
          : null;

      const writes: Array<{ field: string; value: unknown }> = [];
      if ("lead_source" in args) {
        const raw = args.lead_source;
        const v = raw == null || String(raw).trim() === "" ? null : String(raw).trim();
        if (v !== null && !(DEAL_LEAD_SOURCES as readonly string[]).includes(v)) {
          throw new Error(`deal_update: lead_source must be one of ${DEAL_LEAD_SOURCES.join(" | ")} (or null)`);
        }
        writes.push({ field: "lead_source", value: v });
      }
      if (writes.length === 0) throw new Error("deal_update: provide at least one field (lead_source)");

      const results: unknown[] = [];
      for (const w of writes) {
        const { data, error } = await sb.rpc("apply_field_write", {
          p_table: "deals",
          p_id: dealId,
          p_field: w.field,
          p_value: w.value,
          p_src: src,
          p_actor: actor,
          p_confidence: confidence,
        });
        if (error) throw error;
        results.push(data);
      }
      return { ok: true, deal_id: dealId, writes: writes.map((w) => w.field), results };
    },
  },

  // ── Phase H.3: entity search diagnostic ───────────────────────────────

  deal_scorecard_set: {
    scopes: ["deals:write"],
    description:
      "Write ARMBAR scorecard on a deal (deals.scorecard jsonb) via apply_field_write. " +
      "Preferred schema_version 1 / methodology armbar_v1: pillars authority|requirement|moment|budget|approach|risks " +
      "each {score,max,factors,justification}; total_score; max_score 100; probability; stage_label; forecast_milestones; " +
      "gate_notes; primary_drivers. Mirrors scorecard.probability → deals.forecast_percentage. " +
      "Sibling fields: deal_summary, deal_details (or deal_details_append prepends [YYYY-MM-DD] - …), " +
      "product_offering (jsonb array of {name,pricing,notes}), strategic_questions, next_steps. " +
      "Prefer top-level narrative columns for UI; optional dup inside scorecard blob. Not agent_state. " +
      "scorecard_get(record_table=deals) reads deals.scorecard.",
    inputSchema: {
      type: "object",
      properties: {
        deal_id: { type: "string", description: "deals.id uuid" },
        scorecard: {
          type: "object",
          description:
            "ARMBAR payload (schema_version:1, methodology:'armbar_v1'). Pillars use score/max/factors/justification; include probability for forecast mirror.",
        },
        deal_summary: { type: "string" },
        deal_details: {
          type: "string",
          description: "Full replacement of dated append log (read-modify-write). Prefer deal_details_append for a single new line.",
        },
        deal_details_append: {
          type: "string",
          description: "One update line; server prepends '[YYYY-MM-DD] - ' to existing deal_details.",
        },
        product_offering: {
          description: "jsonb array of {name, pricing, notes}",
        },
        strategic_questions: { type: "string" },
        next_steps: { type: "string" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        src: { type: "string", enum: ["agent", "crm", "import"], default: "agent" },
        actor: { type: "string" },
      },
      required: ["deal_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const dealId = args.deal_id != null ? String(args.deal_id).trim() : "";
      if (!dealId) throw new Error("deal_scorecard_set: deal_id is required");
      const src = args.src != null ? String(args.src).trim().toLowerCase() : "agent";
      if (!["agent", "crm", "import"].includes(src)) {
        throw new Error("deal_scorecard_set: src must be agent|crm|import");
      }
      const actor =
        args.actor != null && String(args.actor).trim().length
          ? String(args.actor).trim()
          : (patOwnerUserId ?? authUserId ?? "agent");
      const confidence =
        args.confidence != null && Number.isFinite(Number(args.confidence))
          ? Number(args.confidence)
          : null;

      const ARMBAR_PILLAR_MAX: Record<string, number> = {
        authority: 15,
        requirement: 25,
        moment: 10,
        budget: 20,
        approach: 5,
        risks: 25,
      };

      const writes: { field: string; value: unknown }[] = [];
      if ("scorecard" in args && args.scorecard != null) {
        const raw = args.scorecard;
        if (typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error("deal_scorecard_set: scorecard must be a JSON object");
        }
        const sc = { ...(raw as Record<string, unknown>) };
        // Normalize preferred keys; keep legacy method/version aliases readable.
        if (sc.schema_version == null && sc.version != null) sc.schema_version = sc.version;
        if (sc.schema_version == null) sc.schema_version = 1;
        if (sc.methodology == null && sc.method != null) {
          const m = String(sc.method).toLowerCase();
          sc.methodology = m === "armbar" || m === "armbar_v1" ? "armbar_v1" : sc.method;
        }
        if (sc.methodology == null) sc.methodology = "armbar_v1";
        if (sc.max_score == null) sc.max_score = 100;
        if (sc.scored_at == null && sc.updated_at != null) sc.scored_at = sc.updated_at;
        if (sc.scored_at == null) sc.scored_at = new Date().toISOString();

        const pillars = sc.pillars;
        if (pillars != null) {
          if (typeof pillars !== "object" || Array.isArray(pillars)) {
            throw new Error("deal_scorecard_set: scorecard.pillars must be an object");
          }
          const p = pillars as Record<string, unknown>;
          for (const key of Object.keys(ARMBAR_PILLAR_MAX)) {
            const cell = p[key];
            if (cell == null) continue;
            if (typeof cell !== "object" || Array.isArray(cell)) {
              throw new Error(
                `deal_scorecard_set: pillars.${key} must be {score, max, factors, justification}`,
              );
            }
            const c = cell as Record<string, unknown>;
            const defaultMax = ARMBAR_PILLAR_MAX[key];
            if (c.max == null) c.max = defaultMax;
            const maxN = Number(c.max);
            if (!Number.isFinite(maxN) || maxN < 0) {
              throw new Error(`deal_scorecard_set: pillars.${key}.max must be a non-negative number`);
            }
            if (c.score != null) {
              const n = Number(c.score);
              if (!Number.isFinite(n) || n < 0 || n > maxN) {
                throw new Error(`deal_scorecard_set: pillars.${key}.score must be 0–${maxN}`);
              }
            }
            if (c.factors != null && (typeof c.factors !== "object" || Array.isArray(c.factors))) {
              throw new Error(`deal_scorecard_set: pillars.${key}.factors must be an object`);
            }
          }
        }

        if (sc.probability != null) {
          const prob = Number(sc.probability);
          if (!Number.isFinite(prob) || prob < 0 || prob > 100) {
            throw new Error("deal_scorecard_set: scorecard.probability must be 0–100");
          }
          sc.probability = prob;
          writes.push({ field: "forecast_percentage", value: prob });
        }

        writes.push({ field: "scorecard", value: sc });
      }

      if ("product_offering" in args && args.product_offering != null) {
        const po = args.product_offering;
        if (!Array.isArray(po)) {
          throw new Error("deal_scorecard_set: product_offering must be a JSON array of {name, pricing, notes}");
        }
        for (let i = 0; i < po.length; i++) {
          const row = po[i];
          if (row == null || typeof row !== "object" || Array.isArray(row)) {
            throw new Error(`deal_scorecard_set: product_offering[${i}] must be an object`);
          }
        }
        writes.push({ field: "product_offering", value: po });
      }

      if ("deal_details_append" in args && args.deal_details_append != null) {
        const line = String(args.deal_details_append).trim();
        if (!line) throw new Error("deal_scorecard_set: deal_details_append must be non-empty");
        const { data: cur, error: curErr } = await sb
          .from("deals")
          .select("deal_details")
          .eq("id", dealId)
          .maybeSingle();
        if (curErr) throw curErr;
        const day = new Date().toISOString().slice(0, 10);
        const stamped = `[${day}] - ${line}`;
        const prev = cur?.deal_details != null ? String(cur.deal_details).trim() : "";
        writes.push({
          field: "deal_details",
          value: prev ? `${stamped}\n${prev}` : stamped,
        });
      } else if ("deal_details" in args && args.deal_details != null) {
        writes.push({ field: "deal_details", value: String(args.deal_details) });
      }

      for (const field of ["deal_summary", "strategic_questions", "next_steps"] as const) {
        if (field in args && args[field] != null) {
          writes.push({ field, value: String(args[field]) });
        }
      }

      if (writes.length === 0) {
        throw new Error(
          "deal_scorecard_set: provide scorecard and/or deal_summary/deal_details/deal_details_append/product_offering/strategic_questions/next_steps",
        );
      }

      const results: unknown[] = [];
      for (const w of writes) {
        const { data, error } = await sb.rpc("apply_field_write", {
          p_table: "deals",
          p_id: dealId,
          p_field: w.field,
          p_value: w.value,
          p_src: src,
          p_actor: actor,
          p_confidence: confidence,
        });
        if (error) throw error;
        results.push(data);
      }
      return { ok: true, deal_id: dealId, writes: writes.map((w) => w.field), results };
    },
  },


  entity_search_diag: {
    scopes: ["rag:read"],
    description: "Explain why a name didn't resolve: exact + alias matches, status, record links.",
    inputSchema: {
      type: "object",
      properties: { canonical_name: { type: "string" } },
      required: ["canonical_name"],
    },
    async run({ sb, args, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b, patOwnerUserId, authUserId, scopes: _sc }) {
      const ownerUserId = patOwnerUserId ?? authUserId ?? null;
      const { data, error } = await sb.rpc("entity_search_diag", {
        p_name: String(args.canonical_name),
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return data;
    },
  },

  // ── Phase F: extraction review + skill tooling ────────────────────────
  extraction_pending: {
    scopes: ["approvals:read"],
    description: "List pending extraction approvals. Filter by action_type, status, limit.",
    inputSchema: {
      type: "object",
      properties: {
        action_type: { type: "string", description: "e.g. new_mention, enrich_fact" },
        limit: { type: "integer", default: 20, maximum: 100 },
        offset: { type: "integer", default: 0 },
      },
    },
    async run({ sb, args, patOwnerUserId, authUserId, scopes, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b }) {
      void scopes;
      const owner = patOwnerUserId ?? authUserId;
      let q = sb.from("approvals")
        .select("id, item_type, title, summary, proposed_payload, agent_irac, agent_skill_versions, created_at")
        .eq("status", "pending")
        .like("item_type", "extraction.%")
        .order("created_at", { ascending: false })
        .limit(Number(args.limit ?? 20))
        .range(Number(args.offset ?? 0), Number(args.offset ?? 0) + Number(args.limit ?? 20) - 1);
      if (args.action_type) q = q.eq("item_type", `extraction.${String(args.action_type)}`);
      if (owner) q = q.eq("owner_user_id", owner);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  },
  extraction_review: {
    scopes: ["approvals:write"],
    description:
      "Approve or reject one extraction approval through public.resolve_approval. " +
      "A user session records auth.uid() as human. A PAT records the token as agent. " +
      "Approve applies on_approve. Reject applies nothing.",
    inputSchema: {
      type: "object",
      properties: {
        approval_id: { type: "string" },
        decision: { type: "string", enum: ["approved", "rejected"] },
        note: { type: "string" },
      },
      required: ["approval_id", "decision"],
    },
    async run({ sb, args, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b, patOwnerUserId, authUserId, scopes: _sc }) {
      const id = String(args.approval_id);
      const decision = String(args.decision);
      const data = await resolveExtractionDecision(sb, {
        id,
        status: decision,
        notes: args.note ? String(args.note) : null,
        actor: extractionActor(patOwnerUserId, authUserId),
      });
      return data ?? { ok: true, approval_id: id, decision };
    },
  },
  extraction_review_bulk: {
    scopes: ["approvals:write"],
    description:
      "Bulk approve or reject pending extraction approvals through public.resolve_approval. " +
      "Reject applies nothing.",
    inputSchema: {
      type: "object",
      properties: {
        action_type: { type: "string" },
        decision: { type: "string", enum: ["approved", "rejected"] },
        note: { type: "string" },
        limit: { type: "integer", default: 20, maximum: 100 },
      },
      required: ["action_type", "decision"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, scopes: _sc, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b }) {
      const owner = patOwnerUserId ?? authUserId;
      const item_type = `extraction.${String(args.action_type)}`;
      const lim = Math.min(Number(args.limit ?? 20), 100);
      let q = sb.from("approvals")
        .select("id")
        .eq("item_type", item_type)
        .eq("status", "pending")
        .limit(lim);
      if (owner) q = q.eq("owner_user_id", owner);
      const { data, error } = await q;
      if (error) throw error;
      const ids = ((data ?? []) as { id: string }[]).map((r) => r.id);
      const actor = extractionActor(patOwnerUserId, authUserId);
      const notes = args.note ? String(args.note) : null;
      const results = [];
      for (const id of ids) {
        results.push(await resolveExtractionDecision(sb, {
          id,
          status: String(args.decision),
          notes,
          actor,
        }));
      }
      return { ok: true, action_type: args.action_type, decision: args.decision, updated: ids.length, results };
    },
  },
  extraction_threshold_set: {
    scopes: ["approvals:write"],
    description:
      "Set the confidence threshold for an action_type (0.0–1.0). Admin only: " +
      "is_admin() for a session, is_admin_for(actor) for a cbpat_ service call.",
    inputSchema: {
      type: "object",
      properties: {
        action_type: { type: "string" },
        threshold: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["action_type", "threshold"],
    },
    async run({ sb, args, serviceSb: _serviceSb, requestStartedMs: _t, bearerForEdge: _b, patOwnerUserId, authUserId, scopes: _sc }) {
      const data = await setExtractionThreshold(
        sb,
        String(args.action_type),
        Number(args.threshold),
        patOwnerUserId ?? authUserId,
      );
      return data ?? { ok: true, action_type: args.action_type, threshold: args.threshold };
    },
  },
  extraction_metrics: {
    scopes: ["approvals:read"],
    description: "Approval metrics per action_type: pending/approved/rejected counts, agent agreement rate.",
    inputSchema: { type: "object", properties: { days: { type: "integer", default: 30 } } },
    async run({ sb, args, patOwnerUserId, authUserId, scopes: _sc, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b }) {
      const owner = patOwnerUserId ?? authUserId;
      const since = new Date(Date.now() - Number(args.days ?? 30) * 86400_000).toISOString();
      let q = sb.from("approvals")
        .select("item_type, status, agent_irac")
        .like("item_type", "extraction.%")
        .gte("created_at", since);
      if (owner) q = q.eq("owner_user_id", owner);
      const { data, error } = await q;
      if (error) throw error;
      const rows = (data ?? []) as { item_type: string; status: string; agent_irac: Record<string, unknown> | null }[];
      const stats: Record<string, { pending: number; approved: number; rejected: number; agent_agreed: number; total_resolved: number }> = {};
      for (const r of rows) {
        const at = r.item_type.replace("extraction.", "");
        if (!stats[at]) stats[at] = { pending: 0, approved: 0, rejected: 0, agent_agreed: 0, total_resolved: 0 };
        const s = stats[at]!;
        if (r.status === "pending") s.pending++;
        else if (r.status === "approved") { s.approved++; s.total_resolved++; }
        else if (r.status === "rejected") { s.rejected++; s.total_resolved++; }
        if (r.agent_irac && r.status !== "pending") {
          const rec = (r.agent_irac as { recommendation?: string }).recommendation;
          if (rec === r.status) s.agent_agreed++;
        }
      }
      return Object.entries(stats).map(([action_type, s]) => ({
        action_type,
        ...s,
        agreement_rate: s.total_resolved > 0 ? (s.agent_agreed / s.total_resolved).toFixed(2) : null,
      }));
    },
  },
  skill_list: {
    scopes: ["approvals:read"],
    description:
      "List skills from the unified public.skills registry (live read). Default: approval-family IRAC skills. Optional project_id filter returns only that desk's skills (excludes globals).",
    inputSchema: {
      type: "object",
      properties: {
        enabled_only: { type: "boolean", default: true },
        action_type: { type: "string" },
        family: { type: "string", description: "Filter by skill_families.slug; default approval for IRAC compat" },
        project_id: {
          type: "string",
          description:
            "Filter to skills attached to this projects.id. Excludes global (null project_id) skills.",
        },
      },
    },
    async run({ sb, args, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b, patOwnerUserId: _p, authUserId: _a, scopes: _sc }) {
      const family = args.family != null ? String(args.family) : "approval";
      let q = sb
        .from("skills")
        .select(
          "id, slug, version_int, title, summary, action_types, priority, enabled, family, domain, status, project_id, updated_at",
        )
        .eq("kind", "skill")
        .order("priority", { ascending: false });
      if (family) q = q.eq("family", family);
      if (args.enabled_only !== false) q = q.eq("enabled", true);
      if (args.action_type) q = q.contains("action_types", [String(args.action_type)]);
      if (args.project_id != null && String(args.project_id).trim() !== "") {
        q = q.eq("project_id", String(args.project_id).trim());
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).map((r) => ({
        id: r.id,
        slug: r.slug,
        version: r.version_int,
        title: r.title,
        description: r.summary,
        action_types: r.action_types,
        priority: r.priority,
        enabled: r.enabled,
        family: r.family,
        domain: r.domain,
        status: r.status,
        project_id: r.project_id ?? null,
        updated_at: r.updated_at,
      }));
    },
  },
  skill_get: {
    scopes: ["approvals:read"],
    description: "Get full skill row from public.skills by slug (live read).",
    inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
    async run({ sb, args, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b, patOwnerUserId: _p, authUserId: _a, scopes: _sc }) {
      const slug = String(args.slug);
      // Accept legacy approval slugs (without approval- prefix) and new slugs.
      let { data, error } = await sb.from("skills").select("*").eq("slug", slug).limit(1).maybeSingle();
      if (error) throw error;
      if (!data && !slug.startsWith("approval-")) {
        const retry = await sb.from("skills").select("*").eq("slug", `approval-${slug}`).limit(1).maybeSingle();
        if (retry.error) throw retry.error;
        data = retry.data;
      }
      if (!data) return null;
      return {
        ...data,
        version: data.version_int,
        description: data.summary,
        content_md: data.body_md,
      };
    },
  },
  skill_metrics: {
    scopes: ["approvals:read"],
    description: "How often each skill was applied and whether its recommendations were accepted.",
    inputSchema: { type: "object", properties: { days: { type: "integer", default: 30 } } },
    async run({ sb, args, requestStartedMs: _t, serviceSb: _s, bearerForEdge: _b, patOwnerUserId: _p, authUserId: _a, scopes: _sc }) {
      const since = new Date(Date.now() - Number(args.days ?? 30) * 86400_000).toISOString();
      const { data, error } = await sb
        .from("approval_skill_applications")
        .select("skill_slug, skill_version, recommendation, approvals!inner(status)")
        .gte("applied_at", since);
      if (error) throw error;
      const rows = (data ?? []) as { skill_slug: string; skill_version: number; recommendation: string; approvals: { status: string } }[];
      const stats: Record<string, { applied: number; agreed: number }> = {};
      for (const r of rows) {
        if (!stats[r.skill_slug]) stats[r.skill_slug] = { applied: 0, agreed: 0 };
        const s = stats[r.skill_slug]!;
        s.applied++;
        if (r.approvals?.status === r.recommendation) s.agreed++;
      }
      return Object.entries(stats).map(([slug, s]) => ({
        slug,
        ...s,
        agreement_rate: s.applied > 0 ? (s.agreed / s.applied).toFixed(2) : null,
      }));
    },
  },

  skill_create: {
    scopes: ["skills:write"],
    description:
      "Create a draft row in the unified public.skills registry (reserves id + wiki_source_path). Optional project / project_id attaches to a desk; unknown slug → null + warn. Prefer Cockpit /settings/knowledge + builder for file write.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        body_md: { type: "string" },
        domain: { type: "string", enum: ["cb", "ld", "shared", "platform"] },
        family: { type: "string", description: "skill_families.slug" },
        wiki_source_path: { type: "string", description: "e.g. (internal agent config)" },
        kind: { type: "string", enum: ["skill", "rule", "command", "agent", "workflow"] },
        project: {
          type: "string",
          description: "Optional projects.slug (metadata.project). Unknown → null + warning.",
        },
        project_id: {
          type: "string",
          description: "Optional projects.id. Wins over project slug when both set.",
        },
      },
      required: ["slug", "title", "domain", "family", "wiki_source_path"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) throw new Error("no_owner_resolved");
      const slug = String(args.slug ?? "").trim();
      const title = String(args.title ?? "").trim();
      const domain = String(args.domain ?? "").trim();
      const family = String(args.family ?? "").trim();
      const wiki_source_path = String(args.wiki_source_path ?? "").trim();
      const kind = String(args.kind ?? "skill");
      if (!slug || !title || !domain || !family || !wiki_source_path) {
        throw new Error("slug_title_domain_family_path_required");
      }
      const bind = await resolveSkillProjectBinding(sb, {
        project: args.project != null ? String(args.project) : null,
        project_id: args.project_id != null ? String(args.project_id) : null,
      });
      if (bind.warning) console.warn(`[mcp] skill_create ${slug}: ${bind.warning}`);
      const metadata: Record<string, unknown> = { created_via: "mcp.skill_create" };
      if (args.project != null && String(args.project).trim() !== "") {
        metadata.project = String(args.project).trim();
      }
      const { data, error } = await sb.from("skills").insert({
        owner_user_id: owner,
        kind,
        slug,
        title,
        summary: args.summary != null ? String(args.summary) : title,
        body_md: args.body_md != null ? String(args.body_md) : "",
        domain,
        family,
        wiki_source_path,
        status: "draft",
        enabled: false,
        project_id: bind.project_id,
        metadata,
      }).select("id, slug, status, wiki_source_path, family, domain, project_id").single();
      if (error) throw error;
      return { ...data, project_warning: bind.warning };
    },
  },

  skill_update: {
    scopes: ["skills:write"],
    description:
      "Update a public.skills row by id (body/summary/status/project). Does not write git — builder/PR does. Unknown project slug → null + warn.",
    inputSchema: {
      type: "object",
      properties: {
        skill_id: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        body_md: { type: "string" },
        status: { type: "string", enum: ["active", "draft", "deprecated", "abandoned"] },
        enabled: { type: "boolean" },
        family: { type: "string" },
        domain: { type: "string", enum: ["cb", "ld", "shared", "platform"] },
        project: {
          type: "string",
          description: "Optional projects.slug. Unknown → null + warning.",
        },
        project_id: {
          type: "string",
          description: "Optional projects.id. Wins over project slug when both set.",
        },
      },
      required: ["skill_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) throw new Error("no_owner_resolved");
      const skill_id = String(args.skill_id ?? "").trim();
      if (!skill_id) throw new Error("skill_id_required");
      const patch: Record<string, unknown> = {};
      if (args.title != null) patch.title = String(args.title).trim();
      if (args.summary != null) patch.summary = String(args.summary);
      if (args.body_md != null) patch.body_md = String(args.body_md);
      if (args.status != null) patch.status = String(args.status);
      if (args.enabled != null) patch.enabled = Boolean(args.enabled);
      if (args.family != null) patch.family = String(args.family);
      if (args.domain != null) patch.domain = String(args.domain);

      let projectWarning: string | null = null;
      const wantsProject =
        args.project != null || args.project_id != null;
      if (wantsProject) {
        const bind = await resolveSkillProjectBinding(sb, {
          project: args.project != null ? String(args.project) : null,
          project_id: args.project_id != null ? String(args.project_id) : null,
        });
        projectWarning = bind.warning;
        if (bind.warning) console.warn(`[mcp] skill_update ${skill_id}: ${bind.warning}`);
        // Additive attach: set resolved id (null when unknown — never fabricate).
        patch.project_id = bind.project_id;
      }

      if (Object.keys(patch).length === 0) throw new Error("no_fields_to_update");
      const { data, error } = await sb.from("skills").update(patch).eq("id", skill_id)
        .select("id, slug, status, title, family, domain, project_id").single();
      if (error) throw error;
      return { ...data, project_warning: projectWarning };
    },
  },

  // ── W2 workflow engine (workflows:write) ───────────────────────────────
  // Actor pattern: copy :1716-1730 (server-side ownerUserId → p_actor_user_id).
  // Anti-pattern: do NOT copy buildCheckinPayload arg-first actor (:451-453).
  workflow_template_create: {
    scopes: ["workflows:write"],
    description:
      "Upsert a workflow template (+ optional replace-all steps). Each step is create_task only and mints a full standard task (title, description, priority, domain, due_offset_days, close gate, tags, account/deal/campaign, assignee). Wraps workflow_template_upsert. Pass status=active to activate (cross-desk grants recorded); on a self-hosted install a workflow with metadata.filter is saved as draft and a person turns it on, ask with workflow_start_propose. Returns template + demoted_to_draft flag.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        name: { type: "string" },
        project_id: { type: "string", description: "Home desk projects.id" },
        id: { type: "string", description: "Existing template id for update" },
        description: { type: "string" },
        enabled: { type: "boolean" },
        status: { type: "string", enum: ["draft", "active", "paused"] },
        metadata: { type: "object" },
        steps: {
          type: "array",
          description:
            "Replace-all create_task steps: [{position,title,description,priority,domain,due_offset_days,human_approval_to_close,tag_slugs,account_id,deal_id,campaign_id,project_ref,step_project_id,assignee_type,assignee_id}]. kind must be create_task. human_gate is unused (assignee stays the spec).",
        },
      },
      required: ["slug", "name", "project_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, patId, patWorkspaceId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const slug = String(args.slug ?? "").trim();
      const name = String(args.name ?? "").trim();
      const project_id = String(args.project_id ?? "").trim();
      if (!slug || !name || !project_id) {
        return { ok: false, error: "invalid_arguments", message: "slug, name, project_id required" };
      }
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      try {
        const { data, error } = await sb.rpc("workflow_template_upsert", {
          p_workspace_id: ws.workspaceId,
          p_slug: slug,
          p_name: name,
          p_project_id: project_id,
          p_id: args.id != null ? String(args.id) : null,
          p_description: args.description != null ? String(args.description) : null,
          p_enabled: args.enabled != null ? Boolean(args.enabled) : true,
          p_status: args.status != null ? String(args.status) : "draft",
          p_metadata: args.metadata ?? {},
          p_steps: args.steps ?? null,
          p_actor_user_id: ownerUserId,
        });
        if (error) {
          console.error("[mcp] workflow_template_upsert", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: true };
      } catch (e) {
        console.error("[mcp] workflow_template_create", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  workflow_apply: {
    scopes: ["workflows:write"],
    description:
      "Mint a workflow parent + full standard child tasks (create_task only) from an active template. Wraps workflow_apply. Returns workflow_task_id, head_task_id, children[].",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string" },
        context_project_id: { type: "string" },
        trigger: { type: "string", enum: ["manual", "mcp", "scheduled"] },
        workflow_task_id: { type: "string", description: "Re-apply target (no live children)" },
        client_key: { type: "string" },
        actor: { type: "string", description: "Attribution string only — not an authz subject" },
      },
      required: ["template_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, patId, patWorkspaceId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const template_id = String(args.template_id ?? "").trim();
      if (!template_id) {
        return { ok: false, error: "invalid_arguments", message: "template_id required" };
      }
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      try {
        const { data, error } = await sb.rpc("workflow_apply", {
          p_workspace_id: ws.workspaceId,
          p_template_id: template_id,
          p_context_project_id: args.context_project_id != null
            ? String(args.context_project_id)
            : null,
          p_trigger: args.trigger != null ? String(args.trigger) : "mcp",
          p_workflow_task_id: args.workflow_task_id != null
            ? String(args.workflow_task_id)
            : null,
          p_client_key: args.client_key != null ? String(args.client_key) : null,
          p_actor: args.actor != null ? String(args.actor) : "mcp.workflow_apply",
          p_actor_user_id: ownerUserId,
        });
        if (error) {
          console.error("[mcp] workflow_apply", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: true };
      } catch (e) {
        console.error("[mcp] workflow_apply", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  // ── Declarative workflow triggers (docs/designs/declarative-workflow-triggers.md
  // Revision 2: R3 trusted-caller, M4 workflows:read, M7 `mcp:` dedupe namespace) ──
  // Workspace is NEVER a tool arg: it is the PAT's hard binding (api_tokens.workspace_id).
  workflow_trigger_describe: {
    scopes: ["workflows:read"],
    description:
      "Describe a workflow template's trigger contract: input_schema (defined subset: type, required, properties, enum, format uuid|date-time, additionalProperties), trigger, trigger_mode, engine. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_describe.",
    inputSchema: {
      type: "object",
      properties: {
        template: { type: "string", description: "Workflow template slug" },
      },
      required: ["template"],
    },
    async run({ serviceSb, args, patId, patWorkspaceId }) {
      if (args.workspace_id !== undefined) {
        return { ok: false, error: "workspace_id_forbidden", message: "workspace is derived from the token; do not pass workspace_id" };
      }
      const template = String(args.template ?? "").trim();
      if (!template) return { ok: false, error: "invalid_arguments", message: "template required" };
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      if (!ws.workspaceId) {
        return { ok: false, error: "workspace_unbound", message: "workflow triggers require a PAT bound to a workspace" };
      }
      try {
        const { data, error } = await serviceSb.rpc("workflow_trigger_describe", {
          p_template: template,
          p_workspace_id: ws.workspaceId,
        });
        if (error) {
          console.error("[mcp] workflow_trigger_describe", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: false, error: "empty_result" };
      } catch (e) {
        console.error("[mcp] workflow_trigger_describe", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  workflow_trigger: {
    scopes: ["workflows:write"],
    description:
      "Trigger a workflow template by slug with a typed input (validated against its input_schema — call workflow_trigger_describe first). Enqueues a trigger event; returns {ok,event_id,queued,skipped_reason?}. Workspace is derived from the PAT binding; do not pass workspace_id. dedupe_key is namespaced `mcp:` server-side. Wraps workflow_trigger_enqueue.",
    inputSchema: {
      type: "object",
      properties: {
        template: { type: "string", description: "Workflow template slug" },
        input: { type: "object", description: "Typed input matching the template's input_schema" },
        dedupe_key: { type: "string", description: "Optional idempotency key (≤200 chars); stored as mcp:<key>" },
      },
      required: ["template"],
    },
    async run({ serviceSb, args, patId, patOwnerUserId, patWorkspaceId }) {
      if (args.workspace_id !== undefined) {
        return { ok: false, error: "workspace_id_forbidden", message: "workspace is derived from the token; do not pass workspace_id" };
      }
      const template = String(args.template ?? "").trim();
      if (!template) return { ok: false, error: "invalid_arguments", message: "template required" };
      const input = args.input ?? {};
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return { ok: false, error: "invalid_arguments", message: "input must be an object" };
      }
      let dedupeKey: string | undefined;
      if (args.dedupe_key != null) {
        const k = String(args.dedupe_key).trim();
        if (!k || k.length > 200) {
          return { ok: false, error: "invalid_arguments", message: "dedupe_key must be 1-200 chars" };
        }
        dedupeKey = `mcp:${k}`;
      }
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      if (!ws.workspaceId) {
        return { ok: false, error: "workspace_unbound", message: "workflow triggers require a PAT bound to a workspace" };
      }
      const event: Record<string, unknown> = { trigger_source: "mcp", template, input };
      if (dedupeKey) event.dedupe_key = dedupeKey;
      try {
        const { data, error } = await serviceSb.rpc("workflow_trigger_enqueue", {
          p_event: event,
          p_workspace_id: ws.workspaceId,
          p_actor_user_id: patOwnerUserId ?? null,
        });
        if (error) {
          console.error("[mcp] workflow_trigger_enqueue", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: false, error: "empty_result" };
      } catch (e) {
        console.error("[mcp] workflow_trigger", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  // ── Phase B: trigger registry authoring (T#######). Same scopes as Phase A; workspace is the
  // PAT binding, never an arg. Tools wrap the workflow_trigger_* RPCs.
  workflow_trigger_objects: {
    scopes: ["workflows:read"],
    description:
      "List the DB objects (tables) a workflow trigger can watch: object, allowed ops, whether the row hook is enabled, matchable columns (name/type/matchable) and virtual columns. Call before workflow_trigger_save to pick valid object/columns. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_objects_list.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx) {
      return wfTriggerRpc(ctx, "workflow_trigger_objects_list", (ws) => ({ p_workspace_id: ws }));
    },
  },

  workflow_trigger_list: {
    scopes: ["workflows:read"],
    description:
      "List declarative workflow triggers in the workspace: template_id, slug, name, object, ops, action_kind, enabled, status, trigger_mode (shadow_match|live), trigger, event_counts, last_event_at. Optional object filter. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_list.",
    inputSchema: {
      type: "object",
      properties: { object: { type: "string", description: "Optional: only triggers watching this object (table)" } },
    },
    async run(ctx) {
      const o = ctx.args.object;
      if (o != null && (typeof o !== "string" || !o.trim())) return badArg("object must be a non-empty string");
      return wfTriggerRpc(ctx, "workflow_trigger_list", (ws, actor) => ({
        p_workspace_id: ws,
        p_object: o != null ? String(o).trim() : null,
        p_actor_user_id: actor,
      }));
    },
  },

  workflow_trigger_events: {
    scopes: ["workflows:read"],
    description:
      "List recent trigger events (matches, skips, outcomes), optionally filtered by template_id and/or status. limit 1-500 (default 50). Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_events_list.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "Optional workflow template uuid" },
        status: { type: "string", description: "Optional event status filter" },
        limit: { type: "integer", description: "1-500, default 50" },
      },
    },
    async run(ctx) {
      const { template_id, status, limit } = ctx.args;
      if (template_id != null && !UUID_RE.test(String(template_id))) return badArg("template_id must be a uuid");
      if (status != null && (typeof status !== "string" || !status.trim())) return badArg("status must be a non-empty string");
      let lim = 50;
      if (limit != null) {
        lim = Number(limit);
        if (!Number.isInteger(lim) || lim < 1 || lim > 500) return badArg("limit must be an integer 1-500");
      }
      return wfTriggerRpc(ctx, "workflow_trigger_events_list", (ws) => ({
        p_workspace_id: ws,
        p_template_id: template_id != null ? String(template_id) : null,
        p_status: status != null ? String(status).trim() : null,
        p_limit: lim,
      }));
    },
  },

  workflow_trigger_test: {
    scopes: ["workflows:read"],
    description:
      "Pure dry run (writes nothing): evaluate a trigger against an existing row. Returns {matched, reason, rendered_input, dedupe_key, action, would_skip_ld_general}. Provide old (jsonb of prior column values) and op (insert|update|delete, default update) to simulate a transition. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_test.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "Workflow template uuid" },
        row_id: { type: "string", description: "uuid of the row in the trigger's object to evaluate" },
        old: { type: "object", description: "Optional prior row values (for changed/transition conditions)" },
        op: { type: "string", enum: ["insert", "update", "delete"], description: "Default update" },
      },
      required: ["template_id", "row_id"],
    },
    async run(ctx) {
      const { template_id, row_id, old, op } = ctx.args;
      if (!UUID_RE.test(String(template_id ?? ""))) return badArg("template_id must be a uuid");
      if (!UUID_RE.test(String(row_id ?? ""))) return badArg("row_id must be a uuid");
      if (old != null && (typeof old !== "object" || Array.isArray(old))) return badArg("old must be an object");
      const o = op != null ? String(op).toLowerCase() : "update";
      if (!["insert", "update", "delete"].includes(o)) return badArg("op must be insert|update|delete");
      return wfTriggerRpc(ctx, "workflow_trigger_test", (ws) => ({
        p_workspace_id: ws,
        p_template_id: String(template_id),
        p_row_id: String(row_id),
        p_old: old ?? null,
        p_op: o,
      }));
    },
  },

  workflow_trigger_save: {
    scopes: ["workflows:write"],
    description:
      "Create or update a declarative workflow trigger (upsert by slug, or by template_id to update). New triggers are saved disabled; verify with workflow_trigger_test, run in shadow_match, then enable via workflow_trigger_enable. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_upsert. " +
      "`trigger` jsonb (v1 DSL): {version:1, kind:\"db_event\", event:{object, ops:[insert|update], watch_columns:[..] (required for update)}, match?:{all:[{col, op:eq|in|changed|..., value}]} (field-change = {col, op:\"changed\"}; previous value = col \"old.<col>\"), dedupe_key (required, {{col}} templating), exclude_ld_general?:boolean, action:{kind, params}} (use workflow_trigger_objects for valid object/columns). " +
      "action.kind is one of: start_workflow (default; starts the template itself), approval_create (params: item_type, title, summary, metadata, irac, on_approve — validated against the approval type contract; never creates the entity directly), task_create (params: title, description, due_in_days|due_date, priority 1-5, status backlog|todo), notify (params: title, body, href, severity). String params may use {{col}} / {{old.col}}. " +
      "Example — Closed-Won deal -> approval_create(project_create): " +
      '{"version":1,"kind":"db_event","event":{"object":"deals","ops":["update"],"watch_columns":["stage"]},"match":{"all":[{"col":"stage","op":"eq","value":"Closed Won"},{"col":"stage","op":"changed"}]},"exclude_ld_general":true,"dedupe_key":"deal-won:{{id}}","action":{"kind":"approval_create","params":{"item_type":"project_create","title":"Create delivery project: {{name}}","summary":"Deal {{name}} moved to Closed Won.","metadata":{"scope_of_work":"Delivery project for {{name}}","requesting_source":{"producer":"workflow_trigger","kind":"deal","ref":"{{id}}"},"proposed_binding":{"deal_id":"{{id}}","account_id":"{{account_id}}"}},"irac":{"issue":"...","rules":["..."],"analysis":["..."],"conclusion":"...","confidence":"medium"},"on_approve":{"kind":"entity_create","table":"projects","fields":{"name":"{{name}}","classification":"client","deal_id":"{{id}}"}}}}}',
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Template slug (lowercase-hyphenated)" },
        name: { type: "string", description: "Human name" },
        trigger: { type: "object", description: "Trigger DSL object (see tool description)" },
        input_schema: { type: "object", description: "Optional input_schema (defined subset) for start_workflow actions" },
        template_id: { type: "string", description: "Optional: update this existing template by id" },
      },
      required: ["slug", "name", "trigger"],
    },
    async run(ctx) {
      const { slug, name, trigger, input_schema, template_id } = ctx.args;
      const s = String(slug ?? "").trim();
      if (!s || s.length > 120 || !/^[a-z0-9][a-z0-9._-]*$/.test(s)) return badArg("slug required: lowercase letters/digits/-/_/. only, max 120 chars");
      const n = String(name ?? "").trim();
      if (!n || n.length > 200) return badArg("name required (max 200 chars)");
      if (typeof trigger !== "object" || trigger === null || Array.isArray(trigger)) return badArg("trigger must be an object");
      const t = trigger as Record<string, unknown>;
      const ev = t.event as Record<string, unknown> | undefined;
      if (typeof ev !== "object" || ev === null || Array.isArray(ev)) return badArg("trigger.event required: {object, ops, watch_columns?}");
      if (typeof ev.object !== "string" || !ev.object.trim()) return badArg("trigger.event.object required (see workflow_trigger_objects)");
      if (!Array.isArray(ev.ops) || ev.ops.length === 0 || ev.ops.some((x) => !["insert", "update"].includes(String(x)))) {
        return badArg("trigger.event.ops must be a non-empty array of insert|update (delete is deferred)");
      }
      if (t.action != null) {
        const a = t.action as Record<string, unknown>;
        if (typeof a !== "object" || Array.isArray(a) || !["start_workflow", "approval_create", "task_create", "notify"].includes(String(a.kind))) {
          return badArg("trigger.action.kind must be start_workflow|approval_create|task_create|notify");
        }
        if (a.params != null && (typeof a.params !== "object" || Array.isArray(a.params))) return badArg("trigger.action.params must be an object");
      }
      if (t.exclude_ld_general != null && typeof t.exclude_ld_general !== "boolean") return badArg("trigger.exclude_ld_general must be boolean");
      if (input_schema != null && (typeof input_schema !== "object" || Array.isArray(input_schema))) return badArg("input_schema must be an object");
      if (template_id != null && !UUID_RE.test(String(template_id))) return badArg("template_id must be a uuid");
      return wfTriggerRpc(ctx, "workflow_trigger_upsert", (ws, actor) => ({
        p_workspace_id: ws,
        p_slug: s,
        p_name: n,
        p_trigger: trigger,
        p_input_schema: input_schema ?? null,
        p_template_id: template_id != null ? String(template_id) : null,
        p_actor_user_id: actor,
      }));
    },
  },

  workflow_trigger_enable: {
    scopes: ["workflows:write"],
    description:
      "Enable/disable a workflow trigger and/or set its mode. Pass enabled (boolean) and/or mode ('shadow_match' = evaluate and log matches only, applied immediately; 'live' = request go-live). A live request from a named actor mints a pending Cockpit Approval (item_type workflow_trigger_go_live) and leaves trigger_mode unchanged until a person approves — response is {ok:true, pending_approval:true, approval_id, template}, not an error. A second live request while that card is pending returns the same approval_id. activities and engine=pgflow still refuse live and mint nothing. At least one of enabled or mode is required. Every change is logged (who — PAT owner + declared actor_runtime_id —, when, before/after) in workflow_trigger_toggles. Workspace is derived from the PAT binding; do not pass workspace_id. Wraps workflow_trigger_set_state (→ workflow_trigger_set_mode / workflow_trigger_set_enabled).",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "Workflow template uuid" },
        enabled: { type: "boolean" },
        mode: { type: "string", enum: ["shadow_match", "live"] },
      },
      required: ["template_id"],
    },
    async run(ctx) {
      const { template_id, enabled, mode } = ctx.args;
      if (!UUID_RE.test(String(template_id ?? ""))) return badArg("template_id must be a uuid");
      if (enabled === undefined && mode === undefined) return badArg("provide enabled and/or mode");
      if (enabled !== undefined && typeof enabled !== "boolean") return badArg("enabled must be boolean");
      if (mode !== undefined && !["shadow_match", "live"].includes(String(mode))) return badArg("mode must be shadow_match|live");
      // T#######: one RPC does mode-then-enabled (same order + partial shape as before) and stamps
      // the actor (PAT owner + the validated actor_runtime_id) into the workflow_trigger_toggles log.
      return wfTriggerRpc(ctx, "workflow_trigger_set_state", (ws, actor) => ({
        p_template_id: String(template_id),
        p_workspace_id: ws,
        p_enabled: enabled === undefined ? null : enabled,
        p_mode: mode === undefined ? null : String(mode),
        p_actor_user_id: actor,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
        p_via: "mcp",
      }));
    },
  },

  flow_start: {
    scopes: ["workflows:write"],
    description:
      "Start a registered Cockpit pgflow flow (JSON in → run_id out). Wraps cockpit_flow_start. Same contract as POST /cockpit/api/flows/:slug/start and the DB trigger door.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Registered flow slug (e.g. extract_notion_meeting)" },
        input: { type: "object", description: "Flow input object" },
      },
      required: ["slug"],
    },
    async run({ sb, args, patOwnerUserId, authUserId, patId, patWorkspaceId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const slug = String(args.slug ?? "").trim();
      if (!slug) return { ok: false, error: "invalid_arguments", message: "slug required" };
      const input = args.input && typeof args.input === "object" && !Array.isArray(args.input)
        ? { ...(args.input as Record<string, unknown>) }
        : {};
      if (typeof input.notion_page_id === "string" && !input.dedupe_key) {
        input.dedupe_key = `notion:${input.notion_page_id}`;
      }
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      try {
        const { data, error } = await sb.rpc("cockpit_flow_start", {
          p_workspace_id: ws.workspaceId,
          p_slug: slug,
          p_input: input,
          p_trigger: "mcp",
          p_actor_user_id: ownerUserId,
        });
        if (error) {
          console.error("[mcp] flow_start", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: true };
      } catch (e) {
        console.error("[mcp] flow_start", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  flow_run_status: {
    scopes: ["workflows:write"],
    description:
      "Read a Cockpit pgflow run + step states (wraps cockpit_flow_run_status). No pgflow schema grant.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string", description: "pgflow / cockpit_flow_runs run_id" },
      },
      required: ["run_id"],
    },
    async run({ sb, args, patId, patWorkspaceId }) {
      const run_id = String(args.run_id ?? "").trim();
      if (!run_id) return { ok: false, error: "invalid_arguments", message: "run_id required" };
      const ws = rpcWorkspaceForCaller(patId, patWorkspaceId);
      if (!ws.ok) return ws;
      try {
        const { data, error } = await sb.rpc("cockpit_flow_run_status", {
          p_run_id: run_id,
          p_workspace_id: ws.workspaceId,
        });
        if (error) {
          console.error("[mcp] flow_run_status", formatRpcOrUnknownError(error));
          return { ok: false, error: "rpc_failed", message: formatRpcOrUnknownError(error) };
        }
        return data ?? { ok: false, error: "run_not_found" };
      } catch (e) {
        console.error("[mcp] flow_run_status", formatRpcOrUnknownError(e));
        return { ok: false, error: "unexpected", message: formatRpcOrUnknownError(e) };
      }
    },
  },

  // Routines (scheduled tasks) manage tools — T#######, definitions in routineTools.ts
  // ── end Phase F ────────────────────────────────────────────────────────

  entity_get: {
    scopes: [],
    description:
      "Fetch a full entity card by entity_id (UUID from entity_match_search): entity row + linked contact/account + last 10 activities + last 10 recent_notes + agent_state + scorecard. Returns found:false if missing or not yours. Long fields are truncated for transport: recent_notes[].body over 2000 chars is head-truncated (truncated:true, body_full_chars set) — fetch the full note via entity_notes_list if needed.",
    inputSchema: {
      type: "object",
      properties: {
        entity_id: { type: "string", description: "UUID from search_entities (returned by entity_match_search)" },
      },
      required: ["entity_id"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId, scopes }) {
      const entityId = String(args.entity_id ?? "").trim();
      const ownerUserId = patOwnerUserId ?? authUserId;
      try {
        if (!entityId) {
          return { found: false, error: "invalid_arguments", message: "entity_id is required." };
        }
        if (!ownerUserId) {
          return {
            found: false,
            error: "auth",
            message: "Could not resolve account owner for this token.",
          };
        }
        // M7 baseline: a token with no entity read scope at all never reaches the
        // service-role RPC. The exact per-type scope is checked once the card
        // (and therefore its type) is known, below.
        if (!ENTITY_READ_SCOPES.some((sc) => hasScopes(scopes, [sc]))) {
          throw new Error("insufficient_scope_for_entity_get");
        }
        const { data, error } = await serviceSb.rpc("entity_get_full", {
          p_entity_id: entityId,
          p_owner_user_id: ownerUserId,
        });
        if (error) {
          console.error("[mcp] entity_get_full", formatRpcOrUnknownError(error));
          return {
            found: false,
            entity_id: entityId,
            error: "rpc_failed",
            message: formatRpcOrUnknownError(error),
          };
        }
        if (data == null) {
          return {
            found: false,
            entity_id: entityId,
            error: "not_found",
            message: "No entity with this id for your account (wrong id or different owner).",
          };
        }
        if (typeof data === "object" && data !== null && !Array.isArray(data)) {
          let merged: Record<string, unknown>;
          try {
            merged = JSON.parse(JSON.stringify({ found: true, ...(data as Record<string, unknown>) })) as Record<
              string,
              unknown
            >;
          } catch (cloneErr) {
            console.error("[mcp] entity_get clone", formatRpcOrUnknownError(cloneErr));
            merged = { found: true, ...(data as Record<string, unknown>) };
            merged._serialization_warning = true;
          }
          // Files block (design §6) — ELIDED unless the caller carries
          // `files:read` (an optional extra; the card itself is gated on the
          // dynamic per-type read scope above — M7). A files-block failure degrades to "no block"
          // (filesBlockForEntity never throws) rather than failing the card.
          const cardEntity = merged.entity as Record<string, unknown> | undefined;
          const cardRecordTable = String(cardEntity?.record_table ?? "");
          const cardRecordId = String(cardEntity?.record_id ?? "");
          // M7: enforce the read scope for THIS entity's type before returning
          // anything from the card (nothing below has been sent yet).
          const needRead = readScopeForEntityCard(
            cardRecordTable,
            String(cardEntity?.entity_type ?? ""),
          );
          if (needRead && !hasScopes(scopes, [needRead])) {
            return {
              found: false,
              entity_id: entityId,
              error: "insufficient_scope",
              message: `This entity requires the ${needRead} scope.`,
            };
          }
          if (hasScopes(scopes, ["files:read"])) {
            if (cardRecordTable && cardRecordId) {
              const files = await filesBlockForEntity(
                serviceSb,
                cardRecordTable,
                cardRecordId,
                ownerUserId,
              );
              if (files) merged.files = files;
            }
          }
          // T####### — a clickable link back into Cockpit, so an agent can
          // hand the operator "here's the record" instead of a bare uuid.
          if (cardRecordTable && cardRecordId) {
            merged.url = cockpitDeepLink(cardRecordTable, cardRecordId);
          }
          await enrichDealEntityGet(serviceSb, merged);
          return sanitizeEntityGetForMcp(merged);
        }
        return { found: true, payload: data };
      } catch (e) {
        if (e instanceof Error && e.message === "insufficient_scope_for_entity_get") throw e;
        console.error("[mcp] entity_get", formatRpcOrUnknownError(e));
        return {
          found: false,
          entity_id: entityId || undefined,
          error: "unexpected",
          message: formatRpcOrUnknownError(e),
        };
      }
    },
  },

  // ── Brain log v1: agent_state + entity_notes ──────────────────────────
  entity_state_get: {
    scopes: [],
    description:
      "Read the brain-log agent_state for an entity. entity_table: contacts|accounts|deals|projects.",
    inputSchema: {
      type: "object",
      properties: {
        entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
        entity_id: { type: "string" },
      },
      required: ["entity_table", "entity_id"],
    },
    async run({ serviceSb, args, scopes, patOwnerUserId, authUserId }) {
      // M7: service-role RPC — gate on the entity type's read scope (mirrors
      // entity_state_set/patch's dynamic `<table>:write` check).
      const table = String(args.entity_table ?? "");
      const need = ENTITY_READ_SCOPE_BY_TABLE[table];
      if (!need || table === "campaigns") throw new Error("invalid_entity_table");
      if (!hasScopes(scopes, [need])) {
        throw new Error(`insufficient_scope_for_${table}_read`);
      }
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("entity_state_get", {
        p_entity_table: table,
        p_entity_id: String(args.entity_id),
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_state_set: {
    scopes: [],
    description:
      "Replace agent_state for an entity. Optional expected_updated_at enables optimistic concurrency. written_by names the skill making the change.",
    inputSchema: {
      type: "object",
      properties: {
        entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
        entity_id: { type: "string" },
        agent_state: { type: "object" },
        expected_updated_at: { type: "string", description: "ISO-8601 timestamp from a prior read" },
        written_by: { type: "string", description: "Skill or caller name" },
      },
      required: ["entity_table", "entity_id", "agent_state"],
    },
    async run({ serviceSb, args, scopes, patOwnerUserId, authUserId }) {
      const table = String(args.entity_table);
      const need = `${table}:write`;
      if (!hasScopes(scopes, [need])) {
        throw new Error(`insufficient_scope_for_${table}_write`);
      }
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("entity_state_set", {
        p_entity_table: table,
        p_entity_id: String(args.entity_id),
        p_new_state: (args.agent_state as object) ?? {},
        p_expected_updated_at: args.expected_updated_at ?? null,
        p_written_by: args.written_by ?? null,
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_state_patch: {
    scopes: [],
    description:
      "Shallow-merge a patch into agent_state. Optional expected_updated_at enables optimistic concurrency.",
    inputSchema: {
      type: "object",
      properties: {
        entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
        entity_id: { type: "string" },
        patch: { type: "object" },
        expected_updated_at: { type: "string" },
        written_by: { type: "string" },
      },
      required: ["entity_table", "entity_id", "patch"],
    },
    async run({ serviceSb, args, scopes, patOwnerUserId, authUserId }) {
      const table = String(args.entity_table);
      const need = `${table}:write`;
      if (!hasScopes(scopes, [need])) {
        throw new Error(`insufficient_scope_for_${table}_write`);
      }
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("entity_state_patch", {
        p_entity_table: table,
        p_entity_id: String(args.entity_id),
        p_patch: (args.patch as object) ?? {},
        p_expected_updated_at: args.expected_updated_at ?? null,
        p_written_by: args.written_by ?? null,
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_note_add: {
    scopes: ["notes:write"],
    description:
      "Append a brain-log note (observation) to an entity. Body is required; author defaults to 'unknown'.",
    inputSchema: {
      type: "object",
      properties: {
        entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
        entity_id: { type: "string" },
        body: { type: "string" },
        author: { type: "string" },
        source_activity_id: { type: "string" },
        metadata: { type: "object" },
        occurred_at: { type: "string" },
      },
      required: ["entity_table", "entity_id", "body"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("entity_note_add", {
        p_entity_table: String(args.entity_table),
        p_entity_id: String(args.entity_id),
        p_body: String(args.body),
        p_author: args.author != null ? String(args.author) : null,
        p_source_activity_id: args.source_activity_id != null ? String(args.source_activity_id) : null,
        p_metadata: (args.metadata as object) ?? {},
        p_occurred_at: args.occurred_at ?? null,
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_notes_list: {
    scopes: ["notes:read"],
    description:
      "List recent brain-log notes for an entity (newest first). Default limit 20, max 200. " +
      "Each note's `body` over 2000 chars is head-truncated (truncated:true, body_full_chars " +
      "set); if the running total across returned notes would exceed ~100K chars, later " +
      "(older) notes are omitted entirely rather than silently — check `truncated_for_size` " +
      "and `notes_omitted` on the response.",
    inputSchema: {
      type: "object",
      properties: {
        entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
        entity_id: { type: "string" },
        limit: { type: "number", default: 20 },
      },
      required: ["entity_table", "entity_id"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const ownerUserId = patOwnerUserId ?? authUserId;
      if (!ownerUserId) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("entity_notes_list", {
        p_entity_table: String(args.entity_table),
        p_entity_id: String(args.entity_id),
        p_limit: Number(args.limit ?? 20),
        p_owner_user_id: ownerUserId,
      });
      if (error) throw error;
      return sanitizeEntityNotesListForMcp(data);
    },
  },

  // ── ops control plane: work_* tools (Phase 2 of the heartbeat plan) ────
  // Contract: (internal design doc) §2
  // + 2026-08-12_chytr-workitem-linkage-and-query.md (run-id correlation).
  // All six call SECURITY DEFINER `public.work_*` RPCs via the service client;
  // `ops` is never PostgREST-exposed for writes. Chytr ingest is best-effort
  // and never blocks — the ops lock is authoritative. Runtime run id is
  // stamped by ops-dispatch (NOT created here as a stub chyt).
  work_clock_in: {
    scopes: ["work:write"],
    description:
      "Claim a unit of work. When you were DISPATCHED with a work_item_id, pass it: the claim lands on exactly that row and never inserts (T#######). Without it: CAS upsert on ops.work_items unique(kind,ref); a task-qa/task-verify/task-review/task-fix claim with ref = a bare task id is redirected to that task's open dispatched ticket, or refused with no_dispatched_ticket (never a twin). Returns work_item_id — the required ticket for every other work_* call. A live lease held by another agent returns ok:false + conflict:true (skip the unit); a stale lease is reclaimed (reclaimed:true). Returns runtime_run_id/chyt_id when ops-dispatch already stamped the row (legacy column name; value is bc-…/session_…, not a chytr uuid). Does not create stub chyts.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "The dispatched ops.work_items.id. When set, kind/ref are optional (if passed they must match the row) and exactly that row is claimed." },
        kind: { type: "string", description: "Work-unit kind, e.g. meeting-extract, brief. Required unless work_item_id is set." },
        ref: { type: "string", description: "Stable unit reference (dedup key with kind), e.g. a notion_page_id or event_id. Required unless work_item_id is set." },
        run_id: { type: "string", description: "Optional parent ops.job_runs UUID" },
        agent_id: { type: "string", description: "Who is claiming (run/session identifier). Optional when actor_runtime_id is declared: the runtime uuid becomes claimed_by (T#######)." },
        lease_ttl_minutes: { type: "integer", minimum: 1, description: "Lease TTL; default 30" },
        objective: { type: "string", description: "Deprecated no-op (was chytr stub objective)" },
        chytr_mirror: { type: "boolean", default: false, description: "Deprecated no-op — stub chyt mirror removed (P1a 2026-08-12)" },
      },
      required: [],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId, actorRuntimeId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const kind = typeof args.kind === "string" ? args.kind.trim() : "";
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      // T#######: ops.work_items.claimed_by is the declared runtime uuid (validated by the
      // dispatcher), not free text, whenever one is declared.
      const agentId = actorRuntimeId || (typeof args.agent_id === "string" ? args.agent_id.trim() : "");
      const workItemIdArg = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      if (workItemIdArg && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workItemIdArg)) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id must be a uuid" };
      }
      if (!agentId || (!workItemIdArg && (!kind || !ref))) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: "agent_id (or actor_runtime_id) and either work_item_id or kind + ref are required",
        };
      }
      let leaseTtl: number | null = null;
      if (args.lease_ttl_minutes != null) {
        leaseTtl = Number(args.lease_ttl_minutes);
        if (!Number.isFinite(leaseTtl) || leaseTtl < 1) {
          return { ok: false, error: "invalid_arguments", message: "lease_ttl_minutes must be a positive integer" };
        }
        leaseTtl = Math.floor(leaseTtl);
      }
      const runId = typeof args.run_id === "string" && args.run_id.trim().length ? args.run_id.trim() : null;
      const { data, error } = await serviceSb.rpc("work_clock_in", {
        p_kind: kind || null,
        p_ref: ref || null,
        p_work_item_id: workItemIdArg || null,
        p_run_id: runId,
        p_agent_id: agentId,
        p_lease_ttl_minutes: leaseTtl,
        p_owner_user_id: owner,
      });
      if (error) throw error;
      const row = (data ?? {}) as Record<string, unknown>;
      if (row.ok !== true) return row; // conflict (live lease / already done) — caller skips
      // Surface dispatch-stamped runtime run id when present (no stub mirror).
      const workItemId = typeof row.work_item_id === "string" ? row.work_item_id : "";
      let runtimeRunId: string | null = null;
      if (workItemId) {
        try {
          const { data: statusRes } = await serviceSb.rpc("work_status", {
            p_work_item_id: workItemId,
            p_kind: null,
            p_ref: null,
            p_run_id: null,
            p_owner_user_id: owner,
          });
          const items = statusRes && typeof statusRes === "object" &&
              Array.isArray((statusRes as { items?: unknown }).items)
            ? (statusRes as { items: Record<string, unknown>[] }).items
            : [];
          const item = items[0] ?? null;
          const raw = item && typeof item === "object" ? item.chyt_id : null;
          if (typeof raw === "string" && raw.trim().length) runtimeRunId = raw.trim();
        } catch (e) {
          console.error("[mcp] work_clock_in runtime_run_id lookup", formatRpcOrUnknownError(e));
        }
      }
      const claimGen =
        typeof row.claim_generation === "number"
          ? row.claim_generation
          : row.claim_generation != null && Number.isFinite(Number(row.claim_generation))
            ? Math.floor(Number(row.claim_generation))
            : undefined;
      return {
        ...row,
        ...(claimGen !== undefined ? { claim_generation: claimGen } : {}),
        chyt_id: runtimeRunId,
        runtime_run_id: runtimeRunId,
      };
    },
  },
  work_set_session: {
    scopes: ["work:write"],
    description:
      "Record the live session + a (repo, branch) pair on a claimed work item (Part D live-session map). Call right after work_clock_in with the dispatched runtime's session_url/session_kind; call once PER REPO the unit touches. When session_url is set, also stamps runtime_run_id onto the work item (join key) and returns chytr_correlation — IMMEDIATELY write chytr_correlation.write_json to .chytr/correlation.json (or run scripts/chytr-stamp-correlation.sh) so hooks stream logs under the same id.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "UUID from work_clock_in" },
        repo: { type: "string", description: "Repo 'owner/name' this (repo, branch) pair is for (multi-repo: call once per repo)" },
        branch: { type: "string", description: "Git branch in that repo (join key to the PR; null OK early)" },
        session_url: { type: "string", description: "Live agent session URL (Cursor run url / Claude session link)" },
        session_kind: { type: "string", description: "cursor | claude | routine | drone | human" },
      },
      required: ["work_item_id"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      if (!workItemId) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id is required" };
      }
      const str = (v: unknown) => (typeof v === "string" && v.trim().length ? v.trim() : null);
      const sessionUrl = str(args.session_url);
      const sessionKind = str(args.session_kind);
      const repo = str(args.repo);
      const branch = str(args.branch);
      const { data, error } = await serviceSb.rpc("work_set_session", {
        p_work_item_id: workItemId,
        p_repo: repo,
        p_branch: branch,
        p_session_url: sessionUrl,
        p_session_kind: sessionKind,
        p_owner_user_id: owner,
      });
      if (error) throw error;
      const row = (data ?? {}) as Record<string, unknown>;

      // Join-key stamp + hook file bridge (2026-08-12 correlation cleanup).
      const runtimeRunId = parseRuntimeRunId(sessionUrl);
      let chytrCorrelation: ReturnType<typeof buildChytrCorrelationFile> | null = null;
      if (runtimeRunId) {
        try {
          await serviceSb.rpc("ops_work_item_stamp_dispatch", {
            p_id: workItemId,
            p_session_url: sessionUrl,
            p_session_kind: sessionKind,
            p_chyt_id: runtimeRunId,
          });
        } catch (e) {
          console.error("[mcp] work_set_session stamp run id", formatRpcOrUnknownError(e));
        }

        let shortId: string | null = null;
        let projectId: string | null = null;
        let sourceKind: string | null = null;
        let sourceRef: string | null = null;
        try {
          const { data: statusRes } = await serviceSb.rpc("work_status", {
            p_work_item_id: workItemId,
            p_kind: null,
            p_ref: null,
            p_run_id: null,
            p_owner_user_id: owner,
          });
          const items = statusRes && typeof statusRes === "object" &&
              Array.isArray((statusRes as { items?: unknown }).items)
            ? (statusRes as { items: Record<string, unknown>[] }).items
            : [];
          const item = items[0] ?? null;
          if (item) {
            if (typeof item.short_id === "string") shortId = item.short_id;
            if (item.project_id != null) projectId = String(item.project_id);
            if (typeof item.source_kind === "string") sourceKind = item.source_kind;
            if (item.source_ref != null) sourceRef = String(item.source_ref);
          }
        } catch (e) {
          console.error("[mcp] work_set_session status lookup", formatRpcOrUnknownError(e));
        }

        chytrCorrelation = buildChytrCorrelationFile({
          runtimeRunId,
          workItemId,
          shortId,
          projectId,
          sourceKind,
          sourceRef,
          repo,
          branch,
          sessionUrl,
          lane: sourceKind,
        });
      }

      return {
        ...row,
        runtime_run_id: runtimeRunId,
        chytr_correlation: chytrCorrelation,
        chytr_correlation_hint: chytrCorrelation
          ? `Write chytr_correlation.write_json to ${chytrCorrelation.write_path} now (hooks read it). Or: printf '%s' '${chytrCorrelation.write_json.replace(/'/g, "'\\''")}' | bash scripts/chytr-stamp-correlation.sh`
          : null,
      };
    },
  },
  work_heartbeat: {
    scopes: ["work:write"],
    description:
      "Explicit keep-alive on a claimed/running work item (any work_* call also auto-bumps). Returns the new lease_expires_at; a missing or terminal item returns ok:false error:'not_active'.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "UUID from work_clock_in" },
        claim_generation: { type: "integer", description: "Ticket claim_generation when claim_transfer enforce is on." },
      },
      required: ["work_item_id"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      if (!workItemId) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id is required" };
      }
      const hbRpc: Record<string, unknown> = {
        p_work_item_id: workItemId,
        p_owner_user_id: owner,
      };
      const hbGen = args.claim_generation;
      if (hbGen !== undefined && hbGen !== null && Number.isFinite(Number(hbGen))) {
        hbRpc.p_claim_generation = Math.floor(Number(hbGen));
      }
      const { data, error } = await serviceSb.rpc("work_heartbeat", hbRpc);
      if (error) throw error;
      return data;
    },
  },
  work_log: {
    scopes: ["work:write"],
    description:
      "Append a log entry for a claimed work item. Bumps the heartbeat and flips claimed→running; the line itself is NOT persisted in ops (git commits + chytr hold the durable log). Best-effort chytr ingest POSTs to /api/v1/ingest keyed by the item's runtime run id (legacy column chyt_id = conversation_id). mirrored:false when unset or POST failed — never fails the tool.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "UUID from work_clock_in" },
        level: { type: "string", description: "Our vocabulary: debug|info|tool|tool_error|warn|error|progress" },
        message: { type: "string" },
        data: { type: "object", description: "Optional structured payload, merged into the chytr raw_payload" },
        claim_generation: { type: "integer", description: "Ticket claim_generation when claim_transfer enforce is on." },
      },
      required: ["work_item_id", "level", "message"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      const level = typeof args.level === "string" ? args.level.trim() : "";
      const message = typeof args.message === "string" ? args.message : "";
      if (!workItemId || !level || !message.length) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id, level, and message are required" };
      }
      const logRpc: Record<string, unknown> = {
        p_work_item_id: workItemId,
        p_owner_user_id: owner,
      };
      const logGen = args.claim_generation;
      if (logGen !== undefined && logGen !== null && Number.isFinite(Number(logGen))) {
        logRpc.p_claim_generation = Math.floor(Number(logGen));
      }
      const { data, error } = await serviceSb.rpc("work_log", logRpc);
      if (error) throw error;
      const row = (data ?? {}) as Record<string, unknown>;
      if (row.ok !== true) return row;
      let mirrored = false;
      const runtimeRunId = typeof row.chyt_id === "string" && row.chyt_id.length ? row.chyt_id : null;
      if (runtimeRunId) {
        const extra = (args.data && typeof args.data === "object" && !Array.isArray(args.data))
          ? args.data as Record<string, unknown>
          : {};
        mirrored = await chytrIngest(
          runtimeRunId,
          chytrEventTypeForLevel(level),
          { message, ...extra, level },
          typeof row.claimed_by === "string" ? row.claimed_by : undefined,
          { work_item_id: workItemId },
        );
      }
      return { ...row, mirrored, runtime_run_id: runtimeRunId };
    },
  },
  work_block: {
    scopes: ["work:write"],
    description:
      "Mark a work item blocked on a gap (policy | data | tool — the gaps.md vocabulary). Sets status='blocked' + gap_type, records the reason, bumps the heartbeat. Best-effort chytr ingest posts an 'error' event keyed by runtime run id.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "UUID from work_clock_in" },
        gap_type: { type: "string", enum: ["policy", "data", "tool"] },
        reason: { type: "string" },
      },
      required: ["work_item_id", "gap_type", "reason"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      const gapType = typeof args.gap_type === "string" ? args.gap_type.trim() : "";
      const reason = typeof args.reason === "string" ? args.reason.trim() : "";
      if (!workItemId || !reason) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id, gap_type, and reason are required" };
      }
      if (!WORK_GAP_TYPES.has(gapType)) {
        return { ok: false, error: "invalid_arguments", message: "gap_type must be one of policy | data | tool" };
      }
      const { data, error } = await serviceSb.rpc("work_block", {
        p_work_item_id: workItemId,
        p_gap_type: gapType,
        p_reason: reason,
        p_owner_user_id: owner,
      });
      if (error) throw error;
      const row = (data ?? {}) as Record<string, unknown>;
      if (row.ok !== true) return row;
      let mirrored = false;
      const runtimeRunId = typeof row.chyt_id === "string" && row.chyt_id.length ? row.chyt_id : null;
      if (runtimeRunId) {
        mirrored = await chytrIngest(
          runtimeRunId,
          "error",
          { blocked: true, gap_type: gapType, reason },
          typeof row.claimed_by === "string" ? row.claimed_by : undefined,
          { work_item_id: workItemId },
        );
      }
      return { ...row, mirrored, runtime_run_id: runtimeRunId };
    },
  },
  work_clock_out: {
    scopes: ["work:write"],
    description:
      "Release a work item with a terminal status (done | failed | skipped) — the lease is freed and the item is no longer reap-eligible. A row not in a claimable state returns ok:false error:'not_active'. Best-effort chytr ingest sends session_end keyed by runtime run id (no chyts PATCH — log-centric).",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "UUID from work_clock_in" },
        status: { type: "string", enum: ["done", "failed", "skipped"] },
        result: { type: "object", description: "Optional result payload (pr_url, commit_sha, counts) — points at the durable git commit/PR" },
        error: { type: "string", description: "Optional failure reason" },
      },
      required: ["work_item_id", "status"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" ? args.work_item_id.trim() : "";
      const status = typeof args.status === "string" ? args.status.trim() : "";
      if (!workItemId || !status) {
        return { ok: false, error: "invalid_arguments", message: "work_item_id and status are required" };
      }
      if (!WORK_TERMINAL_STATUSES.has(status)) {
        return { ok: false, error: "invalid_arguments", message: "status must be one of done | failed | skipped" };
      }
      const result = (args.result && typeof args.result === "object" && !Array.isArray(args.result))
        ? args.result as Record<string, unknown>
        : null;
      const errText = typeof args.error === "string" && args.error.trim().length ? args.error.trim() : null;
      const { data, error } = await serviceSb.rpc("work_clock_out", {
        p_work_item_id: workItemId,
        p_status: status,
        p_result: result,
        p_error: errText,
        p_owner_user_id: owner,
      });
      if (error) throw error;
      const row = (data ?? {}) as Record<string, unknown>;
      if (row.ok !== true) return row;
      let mirrored = false;
      const runtimeRunId = typeof row.chyt_id === "string" && row.chyt_id.length ? row.chyt_id : null;
      if (runtimeRunId) {
        mirrored = await chytrIngest(
          runtimeRunId,
          "session_end",
          { status: status === "done" ? "completed" : "failed", ...(result ?? {}), ...(errText ? { error: errText } : {}) },
          typeof row.claimed_by === "string" ? row.claimed_by : undefined,
          { work_item_id: workItemId },
        );
      }
      return { ...row, mirrored, runtime_run_id: runtimeRunId };
    },
  },
  work_status: {
    scopes: ["work:read"],
    description:
      "Read work-item state. Pass exactly one selector: work_item_id, (kind + ref), or run_id — run_id also returns the parent job_runs row. Read-only (OAuth-allowed).",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "Select one item by UUID" },
        kind: { type: "string", description: "With ref: select one item by its dedup key" },
        ref: { type: "string", description: "With kind: select one item by its dedup key" },
        run_id: { type: "string", description: "Select every item under a job run (+ the run itself)" },
      },
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const workItemId = typeof args.work_item_id === "string" && args.work_item_id.trim().length
        ? args.work_item_id.trim()
        : null;
      const kind = typeof args.kind === "string" && args.kind.trim().length ? args.kind.trim() : null;
      const ref = typeof args.ref === "string" && args.ref.trim().length ? args.ref.trim() : null;
      const runId = typeof args.run_id === "string" && args.run_id.trim().length ? args.run_id.trim() : null;
      if ((kind != null) !== (ref != null)) {
        return { ok: false, error: "invalid_arguments", message: "kind and ref must be provided together" };
      }
      const selectors = [workItemId != null, kind != null && ref != null, runId != null].filter(Boolean).length;
      if (selectors !== 1) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: "provide exactly one of work_item_id, (kind + ref), or run_id",
        };
      }
      const { data, error } = await serviceSb.rpc("work_status", {
        p_work_item_id: workItemId,
        p_kind: kind,
        p_ref: ref,
        p_run_id: runId,
        p_owner_user_id: owner,
      });
      if (error) throw error;
      return data;
    },
  },

  // ── Cockpit (wiki-db sole inbox) ─────────────────────────────────────
  cockpit_get: {
    scopes: ["cockpit:read"],
    description:
      "Aggregate Cockpit home payload: pending wiki/cockpit approvals, notifications, timeline briefs/meetings, sales/projects/campaigns summaries, kb_health counts. NOTE (2026-09-24): the top-level `marketing` key was renamed to `campaigns` and its `runs` sub-key was dropped — see T#######.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    async run({ serviceSb, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("cockpit_data", {
        p_owner_user_id: owner,
      });
      if (error) throw error;
      return data;
    },
  },
  cockpit_notifications_list: {
    scopes: ["cockpit:read"],
    description: "List cockpit_notifications for the token owner (default status unread).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", default: "unread" },
        limit: { type: "integer", default: 50, maximum: 100 },
      },
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const lim = Math.min(100, Math.max(1, Number(args.limit) || 50));
      const st = args.status != null ? String(args.status) : "unread";
      let q = serviceSb.from("cockpit_notifications")
        .select("id, kind, title, body, source_path, status, href, severity, metadata, created_at")
        .eq("owner_user_id", owner)
        .order("created_at", { ascending: false })
        .limit(lim);
      if (st) q = q.eq("status", st);
      const { data, error } = await q;
      if (error) throw error;
      return { status: st, count: (data ?? []).length, items: data ?? [] };
    },
  },
  cockpit_notification_resolve: {
    scopes: ["cockpit:write"],
    description: "Mark a cockpit notification read or dismissed.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        status: { type: "string", enum: ["read", "dismissed"] },
      },
      required: ["id", "status"],
    },
    async run({ serviceSb, args, patOwnerUserId, authUserId }) {
      const owner = patOwnerUserId ?? authUserId;
      if (!owner) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await serviceSb.rpc("cockpit_notification_set_status", {
        p_id: String(args.id),
        p_status: String(args.status),
        p_owner_user_id: owner,
      });
      if (error) throw error;
      return data;
    },
  },
  // ── Graph write surface (DB-SoT check-in — repo-db-boundary architecture
  //    doc (internal design doc)
  //    architecture.md §3.3/§4.1/§4.6) ─────────────────────────────────────
  meeting_graph_checkin: {
    scopes: ["graph:write"],
    description:
      "Atomic whole-meeting (or equivalent extraction) check-in — the single transactional " +
      "write that replaces N independent MCP calls per extraction (architecture doc §3.3). " +
      "The agent does all judgment (read the recap, resolve entities, decide links, classify " +
      "auto-pass vs flag) OUTSIDE the transaction and submits one structured payload; " +
      "public.graph_checkin applies it atomically, stamped with run_id so a bad run can be " +
      "undone as a unit via graph_checkin_revert. Auto-pass-tier entity UPDATEs apply to the " +
      "graph immediately (via apply_field_write, one field at a time); ALL create ops and any " +
      "merge/rename-shaped update (fields touching slug/canonical_contact_id) are ALWAYS written " +
      "as a pending `approvals` row instead, regardless of claimed tier (§3.6) — merges/renames " +
      "always stay human-gated. `run_id` is client-minted and single-use; when omitted this tool " +
      "mints one via crypto.randomUUID(). `actor` defaults to the token identity. Payload shape " +
      "matches public.graph_checkin(p_payload jsonb) exactly (migration " +
      "(earlier migration)) — the RPC rejects any unknown top-level or per-item key, " +
      "so this tool passes the args through 1:1 rather than reshaping them.\n\n" +
      "RENAMED from `graph_checkin` in M1 (2026-08-11). Same payload, same behaviour, same core — " +
      "it now routes through public.graph_checkin_apply(payload, 'meeting-ingest-note'). The old " +
      "name still works as a deprecating alias and always will until it is formally retired; it " +
      "returns {deprecated:true, use_instead:'meeting_graph_checkin'} alongside the normal report. " +
      "`activity` stays REQUIRED here — that is why the meeting lane keeps its own tool rather " +
      "than folding into entity_graph_checkin (§5.1b: a required-field rule that flips on another " +
      "field's value is what agents misuse most).",
    inputSchema: {
      type: "object",
      properties: {
        run_id: {
          type: "string",
          description: "Client-minted uuid for this check-in run (the revertable unit — graph_checkin_revert's p_run_id). Single-use; the RPC rejects a reused run_id. Minted server-side via crypto.randomUUID() when omitted.",
        },
        actor: { type: "string", description: "Who/what is performing this check-in; defaults to the meeting lane actor (actor:meeting-ingest-note), which follow-up cards are written as." },
        work_item_id: {
          type: "string",
          description: "Optional ops.work_items id to link this check-in's activity to (guarded update — never clobbers a work item already bound to a different source_ref).",
        },
        activity: {
          type: "object",
          description: "The meeting activity row to upsert, deduped on source_id (notion_page_id) matched in both dashed and dashless form.",
          properties: {
            type: { type: "string", enum: ["meeting_note"], description: "Must be meeting_note." },
            source: { type: "string", enum: ["wiki", "ingest", "notion"], default: "wiki" },
            source_id: { type: "string", description: "notion_page_id — the dedup key (dashed or dashless; the RPC normalizes and matches against activities.source_id and raw_payload->>'notion_page_id')." },
            occurred_at: { type: "string", description: "ISO-8601 timestamp." },
            summary: { type: "string" },
            content: { type: "string" },
            tags: { type: "array", items: { type: "string" } },
            metadata: { type: "object" },
          },
          required: ["type", "source_id"],
        },
        entities: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["create", "update"] },
              table: { type: "string", enum: ["accounts", "contacts", "deals", "projects", "campaigns", "territories"] },
              id: { type: "string", description: "Row uuid; required when op=update." },
              fields: { type: "object", description: "Column -> value map; must be a non-empty object." },
              tier: {
                type: "string",
                enum: ["exact-slug", "email-confirmed", "resolution-high"],
                description: "Auto-pass tier for an update op; omit/null to flag for human review. Ignored (always flagged) for op=create and for any field set touching slug or canonical_contact_id.",
              },
              confidence: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["op", "table", "fields"],
          },
          description: "Entities to create/update this run. The RPC server-side-enforces the tier: create ops and merge/rename-shaped updates always become pending approvals; a tier-less or unrecognized-tier update also flags; only a recognized tier on a plain update auto-applies via apply_field_write.",
        },
        links: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["account", "contact", "deal", "campaign", "project"] },
              entity_id: { type: "string", description: "Row uuid of the linked entity; the RPC verifies it exists." },
              role: { type: "string" },
              confidence: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["kind", "entity_id"],
          },
          description: "activity_<kind>_links rows to write for this check-in's activity (ON CONFLICT (activity_id, <kind>_id) DO NOTHING).",
        },
        notes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              entity_table: {
                type: "string",
                enum: ["contacts", "accounts", "deals", "projects"],
                description: "campaigns/territories notes are not accepted by the live entity_notes CHECK (20260510142511).",
              },
              entity_id: { type: "string" },
              body: { type: "string", description: "Non-empty note body." },
            },
            required: ["entity_table", "entity_id", "body"],
          },
          description: "entity_notes rows to attach to entities touched this run (feeds the RAG index via its triggers).",
        },
        flags: {
          type: "array",
          items: {
            type: "object",
            properties: {
              item_type: { type: "string", description: "Required — becomes the approvals row's item_type." },
              title: { type: "string" },
              summary: { type: "string" },
              proposed_payload: { type: "object" },
              on_approve: { type: "object", description: "Optional deferred effect for the on_approve executor." },
            },
            required: ["item_type"],
          },
          description: "Ambiguous items (fuzzy match, merge, rename, new entity, or anything else needing a human) to mint as pending `approvals` rows in the same transaction.",
        },
        task: {
          type: "object",
          description: "T#######: the meeting's extraction task, finalised in the SAME transaction. When present the call goes through public.meeting_extraction_checkin: sets the task title (\"<meeting name> (<Mon D>)\", never blank/generic), desk (project_id; must be active and able to dispatch the meeting runtime) and account/deal/project links, and re-stamps every wiki_task_proposed card from that final route (do not set a desk on cards). Requires run_log.",
          properties: {
            id: { type: "string", description: "The extraction task uuid (metadata.kind='meeting_extract') for this activity." },
            title: { type: "string" },
            project_id: { type: "string", description: "Final desk: the client project, Sales or CoS (see the routing rules in /meeting-ingest-note)." },
            account_id: { type: "string" },
            deal_id: { type: "string" },
            project_link_id: { type: "string", description: "A CRM project to link (the client project), separate from the desk." },
            routing_note: { type: "string", description: "One line: why this desk / these links (e.g. 'two open deals, linked the account only')." },
          },
          required: ["id", "title", "project_id"],
        },
        run_log: {
          type: "object",
          description: "T#######: the run log, stored in cb-main (graph_checkin_runs.summary.run_log). Keys: outcome, title_choice, routing_choice, judgment_calls[], flags_raised[], degradations[], verification. Required with task.",
        },
        nothing_recorded: {
          type: "boolean",
          description: "T#######: true when the full note body shows nothing was captured. entities/links/notes/flags must then be empty; the meeting closes with 0 cards.",
        },
      },
      required: ["activity"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      if (args.activity == null || typeof args.activity !== "object" || Array.isArray(args.activity)) {
        throw new Error("meeting_graph_checkin: activity (object) is required");
      }
      // T#######: with no `actor` the payload fell back to the caller's user id, which is
      // never a registered card actor, so every follow-up card was skipped
      // ("is not a registered actor"). The meeting lane has one actor; default to it.
      const meetingArgs = args.actor != null && String(args.actor).trim().length
        ? args
        : { ...args, actor: MEETING_CHECKIN_ACTOR };
      const payload = buildCheckinPayload("meeting_graph_checkin", meetingArgs, patOwnerUserId, authUserId);
      // T#######: the extraction-task path (title + desk + links + run log, one transaction).
      if (args.task != null || args.run_log != null || args.nothing_recorded != null) {
        if (args.task == null || typeof args.task !== "object" || Array.isArray(args.task)) {
          throw new Error("meeting_graph_checkin: task (object) is required with run_log / nothing_recorded");
        }
        const { data, error } = await sb.rpc("meeting_extraction_checkin", {
          p_payload: {
            ...payload,
            task: args.task,
            run_log: args.run_log ?? null,
            nothing_recorded: args.nothing_recorded === true,
          },
        });
        if (error) throw error;
        return data;
      }
      const { data, error } = await sb.rpc("graph_checkin_apply", {
        p_payload: payload,
        p_lane: MEETING_LANE,
      });
      if (error) throw error;
      return data;
    },
  },
  meeting_brief_checkin: {
    scopes: ["graph:write"],
    description:
      "Pre-call meeting brief check-in — writes the DB-SoT brief (public.briefs) plus a " +
      "wiki_meeting_brief projection. No note, no transcript, no entities[] mutates. Routes " +
      "through public.graph_checkin_apply(payload, 'brief-generate') → graph_checkin_brief_core. " +
      "Requires calendar_activity_id (the invite) and a brief object (id=brief_key, never event_id; " +
      "kind=meeting; full prose body). Copies invite ACL (attendee/organizer) onto the projection; " +
      "extra links[] are role=mentioned contacts or account/deal/project only. notes[] and flags[] " +
      "attach to the projection (creates stay cards). Optional task_id completes the Meeting " +
      "Ingestion desk task. Scope graph:write. Use meeting_graph_checkin after the call for the note.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: {
          type: "string",
          description: "Client-minted uuid for this check-in run (the revertable unit). Single-use; minted server-side via crypto.randomUUID() when omitted.",
        },
        actor: { type: "string", description: "Who/what is performing this check-in; defaults to the token identity. Typical: actor:brief-generate." },
        work_item_id: {
          type: "string",
          description: "Optional ops.work_items id. A second applied brief-generate check-in for the same work item raises duplicate_checkin_for_work_item.",
        },
        task_id: {
          type: "string",
          description: "Optional Meeting Ingestion desk task to mark done after the brief lands.",
        },
        calendar_activity_id: {
          type: "string",
          description: "REQUIRED. activities.id of the calendar_event invite that spawned this brief.",
        },
        brief: {
          type: "object",
          description: "REQUIRED. The brief to upsert on briefs.id (immutable brief_key, never event_id). kind must be meeting in v1. body is FULL prose.",
          properties: {
            id: { type: "string", description: "Immutable brief_key. Never the Google event_id." },
            kind: { type: "string", enum: ["meeting"], description: "Must be meeting in v1." },
            title: { type: "string" },
            body: { type: "string", description: "Full prose (not a snapshot)." },
            status: { type: "string", enum: ["upcoming", "held", "cancelled", "superseded"], default: "upcoming" },
            event_id: { type: "string", description: "Current calendar event id (may roll on cancel+rebook)." },
            event_id_history: { type: "array", items: { type: "string" } },
            series_key: { type: "string" },
            occurred_at: { type: "string", description: "ISO-8601 call start." },
            generated_at: { type: "string", description: "ISO-8601 when this prose was generated." },
            metadata: { type: "object", description: "Includes domain / snapshot and any other brief metadata." },
          },
          required: ["id", "kind", "title", "body"],
        },
        links: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["account", "contact", "deal", "project"] },
              entity_id: { type: "string", description: "Row uuid of the linked entity." },
              role: { type: "string", description: "Contacts: mentioned only. Invite attendee/organizer rows are copied from the calendar ACL — do not send them here." },
              confidence: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["kind", "entity_id"],
          },
          description: "Extra edges on the wiki_meeting_brief projection. Contacts must be role=mentioned. Account/deal/project allowed. Never rewrite an attendee as mentioned.",
        },
        notes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              entity_table: { type: "string", enum: ["contacts", "accounts", "deals", "projects"] },
              entity_id: { type: "string" },
              body: { type: "string", description: "Non-empty note body (dossier crumb)." },
            },
            required: ["entity_table", "entity_id", "body"],
          },
          description: "entity_notes attached to the projection (source_activity_id = wiki_meeting_brief id).",
        },
        flags: {
          type: "array",
          items: {
            type: "object",
            properties: {
              item_type: { type: "string", description: "Required — becomes the approvals row's item_type (prep / task_spec cards)." },
              title: { type: "string" },
              summary: { type: "string" },
              proposed_payload: { type: "object" },
              on_approve: { type: "object" },
              metadata: { type: "object" },
            },
            required: ["item_type"],
          },
          description: "Prep / task_spec cards minted as pending approvals on the projection. Creates stay cards — no CRM mutate.",
        },
      },
      required: ["calendar_activity_id", "brief"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      if ("activity" in args) {
        throw new Error(
          "meeting_brief_checkin: activity (note) is not accepted — use meeting_graph_checkin after the call",
        );
      }
      if ("transcript" in args) {
        throw new Error("meeting_brief_checkin: transcript is not accepted");
      }
      if ("entities" in args) {
        throw new Error(
          "meeting_brief_checkin: entities[] is not accepted — creates stay cards via flags[]; this lane does not mutate CRM",
        );
      }
      if (args.calendar_activity_id == null || !String(args.calendar_activity_id).trim()) {
        throw new Error("meeting_brief_checkin: calendar_activity_id is required");
      }
      if (args.brief == null || typeof args.brief !== "object" || Array.isArray(args.brief)) {
        throw new Error("meeting_brief_checkin: brief (object) is required");
      }
      const payload = buildCheckinPayload("meeting_brief_checkin", args, patOwnerUserId, authUserId);
      delete payload.entities;
      delete payload.activity;
      const { data, error } = await sb.rpc("graph_checkin_apply", {
        p_payload: payload,
        p_lane: BRIEF_LANE,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_graph_checkin: {
    scopes: ["graph:write"],
    description:
      "Per-entity check-in — the DB-SoT write path for the entity lanes (accounts, contacts, " +
      "deals, projects, campaigns), sharing one core with meeting_graph_checkin (§5.1b: " +
      "one generic tool with a REQUIRED lane, not six per-type tools). `lane` is the work_type, " +
      "the (internal design doc) directory and the ops.job_definitions job name — one identifier. " +
      "It is validated server-side against public.graph_checkin_lane_config: an unregistered lane " +
      "is REFUSED, not guessed.\n\n" +
      "Everything the meeting lane gets, an entity lane gets identically, because it is the same " +
      "core: creates ALWAYS pend, any merge/rename-shaped field set (slug / canonical_contact_id " +
      "/ aliases) ALWAYS pends, an untiered update pends, and only a recognized-tier plain update " +
      "auto-applies field-by-field through apply_field_write. Idempotency is keyed on " +
      "(work_item_id, lane): a second applied check-in for the same work item raises " +
      "`duplicate_checkin_for_work_item` — catch it and treat it as 'already applied, read the " +
      "prior run and clock out'.\n\n" +
      "M1 STATUS: NO entity lane is registered yet — every call refuses with `lane_not_registered` " +
      "until M2 registers `account-enrich`. That is the milestone gate working, not a bug. Unlike " +
      "meeting_graph_checkin this tool takes NO `activity`: an enrichment pass is bookkeeping, not " +
      "an event on the customer timeline (§6.4), so entity runs anchor on graph_checkin_runs.",
    inputSchema: {
      type: "object",
      properties: {
        lane: {
          type: "string",
          description:
            "REQUIRED. The entity lane performing this check-in (e.g. account-enrich). Validated " +
            "against public.graph_checkin_lane_config — an unregistered value is refused. No entity " +
            "lane is registered until M2.",
        },
        run_id: { type: "string", description: "Client-minted uuid for this run (the revertable unit). Single-use; minted server-side when omitted." },
        work_item_id: { type: "string", description: "The ops.work_items id this run belongs to — half of the idempotency key." },
        actor: { type: "string", description: "Who is checking in; defaults to the token identity." },
        entities: { type: "array", items: { type: "object" }, description: "Entity create/update ops. Same shape and the same server-side tier gate as meeting_graph_checkin." },
        links: { type: "array", items: { type: "object" }, description: "Relationship rows to write." },
        notes: { type: "array", items: { type: "object" }, description: "Narrative sections -> entity_notes. Entity lanes write these with source_activity_id NULL." },
        flags: { type: "array", items: { type: "object" }, description: "Anything needing a human -> pending approvals rows, minted inside the same transaction (which is why a proposing lane uses flags[] rather than a bare approval_create — §6.5a)." },
      },
      required: ["lane"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const lane = args.lane != null ? String(args.lane).trim() : "";
      if (!lane) throw new Error("entity_graph_checkin: lane is required");
      if (lane === MEETING_LANE) {
        throw new Error(
          `entity_graph_checkin: "${MEETING_LANE}" is the meeting lane — use meeting_graph_checkin, which requires the activity object this tool does not carry`,
        );
      }
      if ("activity" in args) {
        throw new Error(
          "entity_graph_checkin: an entity lane never mints an activity — an enrichment pass is bookkeeping, not an event on the customer timeline (design §6.4). Drop the activity key.",
        );
      }
      const payload = buildCheckinPayload("entity_graph_checkin", args, patOwnerUserId, authUserId);
      const { data, error } = await sb.rpc("graph_checkin_apply", { p_payload: payload, p_lane: lane });
      if (error) throw error;
      return data;
    },
  },
  graph_checkin: {
    scopes: ["graph:write"],
    description:
      "DEPRECATING ALIAS (M1, 2026-08-11) for `meeting_graph_checkin` — identical payload and " +
      "identical behaviour, plus {deprecated:true, use_instead:'meeting_graph_checkin'} on the " +
      "response. NEVER a 404: every existing caller keeps working while it migrates. New callers " +
      "should use meeting_graph_checkin (meetings) or entity_graph_checkin (entity lanes).",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string" },
        work_item_id: { type: "string" },
        actor: { type: "string" },
        activity: { type: "object", description: "REQUIRED — same object as meeting_graph_checkin." },
        entities: { type: "array", items: { type: "object" } },
        links: { type: "array", items: { type: "object" } },
        notes: { type: "array", items: { type: "object" } },
        flags: { type: "array", items: { type: "object" } },
      },
      required: ["activity"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      if (args.activity == null || typeof args.activity !== "object" || Array.isArray(args.activity)) {
        throw new Error("graph_checkin: activity (object) is required");
      }
      const payload = buildCheckinPayload("graph_checkin", args, patOwnerUserId, authUserId);
      const { data, error } = await sb.rpc("graph_checkin_apply", {
        p_payload: payload,
        p_lane: MEETING_LANE,
      });
      if (error) throw error;
      return {
        ...(data as Record<string, unknown>),
        deprecated: true,
        use_instead: "meeting_graph_checkin",
      };
    },
  },
  graph_checkin_revert: {
    scopes: ["graph:write"],
    description:
      "Revert a prior graph_checkin transaction as a unit, keyed by its extraction_run_id — a " +
      "compensating transaction (re-enqueue RAG delete, cascade-dismiss downstream approvals, " +
      "APPEND-not-delete field_history), not a raw rollback (architecture doc §4.6 must-fix 2). " +
      "Calls public.graph_checkin_revert(p_run_id, p_actor).",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string", description: "The extraction_run_id of the check-in transaction to revert." },
        actor: { type: "string", description: "Who/what is requesting the revert; defaults to the token identity." },
      },
      required: ["run_id"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const runId = args.run_id != null ? String(args.run_id).trim() : "";
      if (!runId) throw new Error("graph_checkin_revert: run_id is required");
      const actor = args.actor != null && String(args.actor).trim().length
        ? String(args.actor).trim()
        : (patOwnerUserId ?? authUserId);
      if (!actor) throw new Error("graph_checkin_revert: no actor (token identity) available");
      const { data, error } = await sb.rpc("graph_checkin_revert", {
        p_run_id: runId,
        p_actor: actor,
      });
      if (error) throw error;
      return data;
    },
  },
  entity_create: {
    scopes: ["graph:write"],
    description:
      "DEPRECATED 2026-08-11 (M0 governance) — this tool no longer writes. `create` is a human-only " +
      "approval class: a lane may PROPOSE an entity, but no agent credential may bring one " +
      "into existence. Propose it instead — graph_checkin `entities[]` with op:create (which always " +
      "pends a graph_entity_create card), or an explicit flag — and a person's approve-click fires the " +
      "on_approve entity_create executor. The public.entity_create RPC is UNCHANGED and still backs " +
      "that executor; only this ungated tool is retired. Calling it returns {deprecated:true} and " +
      "writes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        table: {
          type: "string",
          enum: ["accounts", "contacts", "deals", "projects", "campaigns", "territories"],
          description: "Target entity table (accepted, ignored — this tool no longer writes).",
        },
        fields: { type: "object", description: "Ignored — see `use_instead` in the response." },
        run_id: { type: "string", description: "Ignored." },
        actor: { type: "string", description: "Ignored." },
      },
      required: ["table", "fields"],
    },
    // Retired per D-the operator-3 ("3 - yes good call") + D-the operator-7. Why the handler stays
    // registered rather than being deleted: `zero-calls-is-not-dead` — a caller
    // that still invokes it must get a named answer telling it what to do, not a
    // tool_not_found it will retry forever.
    // deno-lint-ignore require-await
    async run({ args }) {
      return {
        deprecated: true,
        applied: false,
        use_instead: "entity_graph_checkin flags[]",
        reason:
          "entity creation is a human-only approval class (graph_entity_create) — propose it via a " +
          "check-in and approve it in Cockpit",
        requested_table: args.table != null ? String(args.table) : null,
        design: "(internal design doc) §6.2, §6.3",
      };
    },
  },
  entity_field_write: {
    scopes: ["graph:write"],
    description:
      "Precedence-checked single-field write on an entity table via public.apply_field_write — " +
      "the provenance chokepoint (architecture doc §4.6 must-fix 1; migration " +
      "(earlier migration)). `src` is restricted to 'agent' | 'crm' | 'import' " +
      "from an agent MCP token — NEVER 'human' (that provenance is Cockpit-CRUD-only, session " +
      "JWT + RLS, never a PAT). A response of applied:false, reason:'lower_precedence' means an " +
      "existing higher-ranked value was correctly NOT overwritten — that is expected behavior, " +
      "not a tool failure.\n\n" +
      "IDENTITY-CLASS CLASSIFIER (M0, 2026-08-11): a write to an identity field never applies. " +
      "`aliases` is PENDED as a graph_entity_alias card (one entity_alias_add action per alias) and " +
      "returns {applied:false, pended:true, approval_id}; `slug`, `id` and `canonical_contact_id` " +
      "are REFUSED with the path to take instead. Identity moves only through a human-resolved card, " +
      "at any confidence and any tier ((internal spec) 'Entity Resolution & Aliases').",
    inputSchema: {
      type: "object",
      properties: {
        table: {
          type: "string",
          enum: ["accounts", "contacts", "deals", "projects", "campaigns", "territories"],
        },
        id: { type: "string", description: "Row uuid." },
        field: { type: "string", description: "Column to write (protected columns like id/slug/field_provenance are rejected by the RPC)." },
        value: { description: "New value — any JSON-representable type; cast server-side to the column's real type." },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        src: {
          type: "string",
          enum: ["agent", "crm", "import"],
          default: "agent",
          description: "Provenance source. Never 'human' from an agent MCP token.",
        },
        actor: { type: "string", description: "Who/what is writing; defaults to the token identity." },
      },
      required: ["table", "id", "field", "value"],
    },
    async run({ sb, args, patOwnerUserId, authUserId }) {
      const table = args.table != null ? String(args.table).trim() : "";
      const id = args.id != null ? String(args.id).trim() : "";
      const field = args.field != null ? String(args.field).trim() : "";
      if (!table || !id || !field) throw new Error("entity_field_write: table, id, and field are required");
      if (!("value" in args)) throw new Error("entity_field_write: value is required");
      const src = args.src != null ? String(args.src).trim().toLowerCase() : "agent";
      if (!["agent", "crm", "import"].includes(src)) {
        throw new Error(
          "entity_field_write: src must be one of agent|crm|import (human writes are Cockpit-CRUD-only, never via an agent MCP token)",
        );
      }
      const actor = args.actor != null && String(args.actor).trim().length
        ? String(args.actor).trim()
        : (patOwnerUserId ?? authUserId);
      if (!actor) throw new Error("entity_field_write: no actor (token identity) available");

      // ---- identity-class classifier (M0) -----------------------------------
      // These fields are protected in apply_field_write as of 20260811194200, so
      // without this branch the caller would get a raw "column is protected"
      // exception with no route forward. Classify first, and answer with the
      // route: a card where an executor exists, a named refusal where none does.
      const identityRoute = classifyIdentityField(field);
      if (identityRoute === "alias") {
        return await pendAliasCard({
          sb,
          table,
          id,
          value: args.value,
          actor,
          assignedTo: String(patOwnerUserId ?? authUserId ?? ""),
        });
      }
      if (identityRoute) {
        throw new Error(
          `entity_field_write: ${table}.${field} is an identity field and cannot be written directly — ` +
            `${identityRoute}. (M0 governance, 2026-08-11; (internal spec) "never auto-merge/auto-rename, at any confidence".)`,
        );
      }

      const confidence = args.confidence != null ? Number(args.confidence) : null;
      const { data, error } = await sb.rpc("apply_field_write", {
        p_table: table,
        p_id: id,
        p_field: field,
        p_value: args.value ?? null,
        p_src: src,
        p_actor: actor,
        p_confidence: confidence,
      });
      if (error) throw error;
      return data;
    },
  },
  // Tasks / Comments spine (Phase A) — definitions in taskCommentTools.ts
  ...(TASK_COMMENT_TOOLS as unknown as Record<string, ToolDef>),
  // Work-item check-in (T#######) — definitions in checkinTools.ts
  ...(CHECKIN_TOOLS as unknown as Record<string, ToolDef>),
  // Task reassignment + pickup (2026-08-21) — definitions in taskReassignTools.ts
  ...(TASK_REASSIGN_TOOLS as unknown as Record<string, ToolDef>),
  // Routines manage tools (T#######) — routineTools.ts
  ...(ROUTINE_TOOLS as unknown as Record<string, ToolDef>),
  // Token -> runtime bind (T#######) — tokenBindTools.ts
  ...(TOKEN_BIND_TOOLS as unknown as Record<string, ToolDef>),
  // Desk scratch pad + desk memory (T#######) — definitions in deskMemoryTools.ts
  ...(DESK_MEMORY_TOOLS as unknown as Record<string, ToolDef>),
  // Task dependencies + parent (T#######) — definitions in taskDependencyTools.ts
  ...(TASK_DEPENDENCY_TOOLS as unknown as Record<string, ToolDef>),
  ...(EXECUTION_SUMMARY_TOOLS as unknown as Record<string, ToolDef>),
  ...(GOOSE_REQUEST_TOOLS as unknown as Record<string, ToolDef>),
  ...(COS_ORG_WRITE_TOOLS as unknown as Record<string, ToolDef>),
  ...(ROUTING_TOOLS as unknown as Record<string, ToolDef>),
  ...(FILE_TOOLS as unknown as Record<string, ToolDef>),
  // Marketing assets library (T#######) — definitions in marketingAssetTools.ts
  ...(MARKETING_ASSET_TOOLS as unknown as Record<string, ToolDef>),
  // marketing-media publish for Marketing Engine runtimes (T#######) — marketingMediaTools.ts
  ...(MARKETING_MEDIA_TOOLS as unknown as Record<string, ToolDef>),
  // Products catalog + deal line items + campaign_products (T#######) — definitions in productTools.ts
  ...(PRODUCT_TOOLS as unknown as Record<string, ToolDef>),
  // ICP single source of truth, Phase 1 (T#######) — definitions in icpTools.ts
  ...(ICP_TOOLS as unknown as Record<string, ToolDef>),
  // Engagement outcomes (T#######) — definitions in outcomeTools.ts
  ...(OUTCOME_TOOLS as unknown as Record<string, ToolDef>),
  // Goals phase 2 catalog + charters, slice 1 (T#######) — definitions in goalsTools.ts
  ...(GOALS_TOOLS as unknown as Record<string, ToolDef>),
  // Support cases (T#######) — definitions in caseTools.ts
  ...(CASE_TOOLS as unknown as Record<string, ToolDef>),
  // Classifier flows + question sets (T#######) — definitions in classifierTools.ts
  ...(CLASSIFIER_TOOLS as unknown as Record<string, ToolDef>),
  // Agent message bus Phase A (T#######) — definitions in agentBusTools.ts
  ...(AGENT_BUS_TOOLS as unknown as Record<string, ToolDef>),
  // Work-item-routed messaging (T#######) — definitions in messageTools.ts
  ...(MESSAGE_TOOLS as unknown as Record<string, ToolDef>),
  // resolve -> hybrid entity pack (T#######) — definitions in entityContextQueryTools.ts
  ...(ENTITY_CONTEXT_QUERY_TOOLS as unknown as Record<string, ToolDef>),
  ...(MEETING_DESK_TOOLS as unknown as Record<string, ToolDef>),
  // LLM registry — providers + pinned model bindings (llmTools.ts)
  ...(LLM_TOOLS as unknown as Record<string, ToolDef>),
  ...(DECISION_GRAPH_TOOLS as unknown as Record<string, ToolDef>),
  // MCP access gaps batch 1 (T#######): bulk cancel/complete, dispatch_health, cron_status
  ...(MCP_GAPS_BATCH1_TOOLS as unknown as Record<string, ToolDef>),
  ...(AGENT_SETUP_TOOLS as unknown as Record<string, ToolDef>), // T#######
  ...(SETUP_STATUS_TOOLS as unknown as Record<string, ToolDef>), // T#######
  ...(CALENDAR_BRIEF_TOOLS as unknown as Record<string, ToolDef>), // T#######
  ...(BACKGROUND_JOBS_TOOLS as unknown as Record<string, ToolDef>),
  ...(CONTENT_TOOLS as unknown as Record<string, ToolDef>),
  // MCP access gaps batch 2 (T#######): workflow_template_step_update, routine_upsert, runtime_token_health
  ...(MCP_GAPS_BATCH2_TOOLS as unknown as Record<string, ToolDef>),
};

// T####### #7: stamp the declared runtime on approval cards these tools mint inside SQL
// (approval_create already stamps its own). See responseShaping.ts.
for (const name of ["task_request_promote", "task_request_close", "work_item_checkin", "task_review_verdict"]) {
  if (TOOLS[name]) TOOLS[name] = withApprovalStamp(TOOLS[name]);
}
// T####### #8: compact by default (metadata.field_updates -> field_updates_count); verbose=true opts out.
for (const name of ["task_pickup", "task_claim_work_item", "task_update", "task_get", "task_list"]) {
  if (TOOLS[name]) TOOLS[name] = withCompact(TOOLS[name], { trimProjectComments: name === "task_pickup" });
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  const started = Date.now();
  let patId: string | null = null;
  let authUserId: string | null = null;
  let toolName = "";
  let actorRuntimeIdForAudit: string | null = null;
  let actorSourceForAudit: ActorSource | null = null;
  /** T#######: MCP session id (incoming Mcp-Session-Id, or minted on this response). */
  let mcpSessionId: string | null = null;
  let argsHash = "";
  let auditSb: SupabaseClient | null = null;
  /** set after POST body parse — used for JSON-RPC error shape in catch (MCP clients expect this, not raw HTTP 500). */
  let mcpPostBody: Record<string, unknown> | null = null;

  try {
    const token = bearer(req);

    if (!token) {
      if (req.method === "GET") {
        return jsonResponse(resourceMetadataBody(req), req, {
          headers: { "Cache-Control": "public, max-age=300" },
        });
      }
      if (req.method === "POST") {
        const body = await req.json().catch(() => ({})) as Record<string, unknown>;
        return mcpUnauthorizedJsonRpc(req, body.id ?? null);
      }
      return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
    }

    const authResult = await authenticateToken(token);
    if (!authResult.ok) {
      if (authResult.reason === "invalid_pat") {
        return jsonResponse({ error: "pat_invalid" }, req, { status: 401 });
      }
      return jsonResponse({ error: "unauthorized" }, req, { status: 401 });
    }

    const auth = authResult.auth;
    auditSb = svc();
    const patWorkspaceId = auth.kind === "pat" ? auth.workspaceId : null;
    if (auth.kind === "pat") {
      patId = auth.patId;
    } else {
      authUserId = auth.userId;
    }

    const sb = auth.sb;
    const patOwnerUserId = auth.kind === "pat" ? auth.ownerUserId : null;
    // Effective scopes: PAT callers carry their token scopes; OAuth JWT callers get
    // whatever public.user_effective_scopes(uuid) returns — floor ∪ per-user grants,
    // resolved in one place in the DB ((internal design doc)
    // 2026-09-23_user-permission-profiles.md §2/§6, Phase 1). The resolver's array is
    // used directly on success (no TS-side re-union — it already includes the floor
    // via pat_scopes.oauth_default). On RPC error or a non-array result we fail
    // CLOSED to MCP_OAUTH_READ_SCOPES (read-only), never open. The scope gate below
    // is identity-agnostic (have ⊇ need).
    let scopes: string[];
    if (auth.kind === "pat") {
      scopes = auth.scopes;
    } else {
      let rpcResult: { data: unknown; error: unknown } = { data: null, error: null };
      try {
        const { data, error } = await auditSb!.rpc("user_effective_scopes", {
          p_user_id: auth.userId,
        });
        if (error) console.error("[mcp] user_effective_scopes", error.message ?? error);
        rpcResult = { data, error };
      } catch (e) {
        console.error("[mcp] user_effective_scopes threw", e);
        rpcResult = { data: null, error: e };
      }
      scopes = resolveEffectiveScopes(rpcResult, MCP_OAUTH_READ_SCOPES);
    }

    if (req.method === "GET") {
      return jsonResponse({
        protocol: "mcp",
        authorization_server: authorizationServerBase(),
        tools: Object.keys(TOOLS).map((name) => ({
          name,
          description: TOOLS[name].description,
          scopes: TOOLS[name].scopes.length ? TOOLS[name].scopes : ["<dynamic>"],
        })),
      }, req);
    }

    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, req, { status: 405 });
    }

    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    mcpPostBody = body;
    // T#######: streamable-HTTP MCP session. Spec clients echo the Mcp-Session-Id the server
    // returns on every later request, so a session can be bound to a runtime once and every
    // later call in it auto-attributed. Minted here when the client sent none; never 404'd
    // (an unknown/expired id is simply unbound). MCP_AUTO_ACTOR=off disables the auto path.
    const autoActor = (Deno.env.get("MCP_AUTO_ACTOR") ?? "").trim().toLowerCase() !== "off";
    mcpSessionId = autoActor
      ? (sanitizeMcpSessionId(req.headers.get(MCP_SESSION_HEADER)) ?? crypto.randomUUID())
      : null;
    const sessionHeaders: Record<string, string> = mcpSessionId
      ? { "Mcp-Session-Id": mcpSessionId, "Access-Control-Expose-Headers": "Mcp-Session-Id" }
      : {};
    const reply = (b: unknown, init: ResponseInit = {}) =>
      jsonResponse(b, req, { ...init, headers: { ...sessionHeaders, ...((init.headers as Record<string, string>) ?? {}) } });
    const principal = { patTokenId: patId, authUserId };
    const jsonrpc = body.jsonrpc;
    const id = body.id ?? null;
    const method = String(body.method ?? "");
    const params = (body.params as Record<string, unknown>) ?? {};

    if (jsonrpc !== "2.0") {
      return reply({ jsonrpc: "2.0", id, error: { code: -32600, message: "invalid jsonrpc" } });
    }

    if (method === "initialize") {
      return reply({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "chytr", version: "1.0.0" },
        },
      });
    }

    // JSON-RPC notifications have no `id`; acknowledge silently.
    if (method.startsWith("notifications/")) {
      return new Response(null, { status: 204 });
    }

    if (method === "tools/list") {
      return reply({
        jsonrpc: "2.0",
        id,
        result: {
          tools: Object.keys(TOOLS).map((name) => ({
            name,
            description: TOOLS[name].description,
            // T#######: every write tool advertises the optional actor_runtime_id arg.
            inputSchema: isWriteTool(TOOLS[name].scopes)
              ? withActorRuntimeArg(TOOLS[name].inputSchema)
              : TOOLS[name].inputSchema,
          })),
        },
      });
    }

    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const args = (params.arguments as Record<string, unknown>) ?? {};
      toolName = name;
      argsHash = (await sha256Hex(JSON.stringify(args))).slice(0, 64);
      const def = TOOLS[name];
      if (!def) {
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: actorSourceForAudit,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "error",
          duration_ms: Date.now() - started,
          error: "unknown_tool",
        });
        return reply({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "tool not found" },
        });
      }
      if (def.scopes.length && !hasScopes(scopes, def.scopes)) {
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: actorSourceForAudit,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "forbidden",
          duration_ms: Date.now() - started,
        });
        return reply({
          jsonrpc: "2.0",
          id,
          error: { code: -32003, message: "insufficient_scope" },
        });
      }
      const workspaceRejection = rejectPatSuppliedWorkspace(patId != null, args);
      if (workspaceRejection) {
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: actorSourceForAudit,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "forbidden",
          duration_ms: Date.now() - started,
          error: workspaceRejection.error,
        });
        return reply({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: workspaceRejection.error },
        });
      }
      // T####### + T#######: resolve the actor runtime BEFORE the tool runs, in order
      // declared arg → x-cb-actor-runtime-id header → bound MCP session → dispatched work item
      // (see resolveEffectiveActor). A malformed/unknown DECLARED or HEADER id refuses the call
      // (audited, fail-closed — unchanged). The inferred stages are best-effort: a lookup error
      // leaves the call user-attributed, never refused. All lookups go through service-role-only
      // public RPCs (never `.schema("ops")`, which PostgREST rejects with PGRST106).
      const actor = await resolveEffectiveActor({
        args,
        tool: name,
        headerValue: req.headers.get(ACTOR_RUNTIME_HEADER),
        sessionId: mcpSessionId,
        lookup: rpcRuntimeLookup(auditSb!),
        sessionLookup: mcpSessionId ? rpcSessionRuntimeLookup(auditSb!, principal) : null,
        workItemLookup: mcpSessionId ? rpcWorkItemRuntimeLookup(auditSb!) : null,
      });
      if (!actor.ok) {
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: null,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "forbidden",
          duration_ms: Date.now() - started,
          error: `${actor.error}: ${actor.detail}`,
        });
        return reply({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `${actor.error}: ${actor.detail}` },
        });
      }
      actorSourceForAudit = actor.source;
      // Bind this MCP session so later calls in it are auto-attributed (best-effort).
      if (actor.bind && actor.id && mcpSessionId) {
        await rpcSessionRuntimeBind(auditSb!, mcpSessionId, actor.id, principal, actor.source ?? "declared");
      }
      actorRuntimeIdForAudit = actor.id;
      // Status-moving task tools: snapshot statuses so the change is recorded with its actor.
      const trackStatus = TASK_STATUS_TOOLS.has(name);
      const statusBefore = trackStatus
        ? await snapshotTaskStatuses(auditSb!, await statusRefsForCall(auditSb!, name, args))
        : new Map<string, string | null>();
      let result: unknown;
      let toolRunFailed = false;
      try {
        result = await def.run({
          sb,
          args,
          scopes,
          patOwnerUserId,
          authUserId,
          requestStartedMs: started,
          serviceSb: auditSb!,
          bearerForEdge: token,
          patId,
          patWorkspaceId,
          actorRuntimeId: actor.id,
          actorRuntimeName: actor.name,
          actorSource: actor.source,
          appOrigin: setupOrigin(req.headers.get("x-cockpit-origin"), Deno.env.get("COCKPIT_APP_URL")),
        });
      } catch (e) {
        toolRunFailed = true;
        const errText = formatRpcOrUnknownError(e);
        console.error(`[mcp] tools/call ${name}`, errText);
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: actorSourceForAudit,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "error",
          duration_ms: Date.now() - started,
          error: errText,
          actor_runtime_id: actorRuntimeIdForAudit,
        });
        result = { tool_error: true, tool: name, message: errText };
      }
      if (trackStatus && statusBefore.size) {
        await recordTaskStatusChanges(auditSb!, statusBefore, {
          tool: name,
          actor: actor.id ?? patOwnerUserId ?? authUserId ?? "agent",
          actorRuntimeId: actor.id,
          actorSource: actor.source,
        });
      }
      if (!toolRunFailed) {
        result = attachActorWarning(result, {
          isPat: patId != null,
          isWrite: isWriteTool(def.scopes),
          actorRuntimeId: actor.id,
        });
        await audit(auditSb!, {
          mcp_session_id: mcpSessionId,
          actor_source: actorSourceForAudit,
          pat_token_id: patId,
          auth_user_id: authUserId,
          tool: name,
          args_hash: argsHash,
          status: "ok",
          duration_ms: Date.now() - started,
          actor_runtime_id: actorRuntimeIdForAudit,
        });
        // T#######: piggyback pending work-item messages on this successful call. Best-effort:
        // no retries, and a failure here must never fail or slow-fail the tool call.
        // Only ask when the result can carry them: the RPC marks messages delivered, so a
        // result that cannot hold `pending_messages` must not consume them.
        const canCarry = !!result && typeof result === "object" && !Array.isArray(result);
        if (canCarry && actor.id && shouldPiggyback(name, actor.id)) {
          try {
            const { data: pending, error: pbErr } = await auditSb!.rpc(
              "message_piggyback",
              piggybackArgs(actor.id, args),
            );
            if (pbErr) console.error("[mcp] message_piggyback", formatRpcOrUnknownError(pbErr));
            else result = attachPendingMessages(result, pending);
          } catch (e) {
            console.error("[mcp] message_piggyback", formatRpcOrUnknownError(e));
          }
        }
      }
      return reply({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: stringifyToolResult(result) }] },
      });
    }

    return reply({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "method not found" },
    });
  } catch (e) {
    const msg = formatRpcOrUnknownError(e);
    console.error("[mcp] unhandled", msg);
    try {
      await audit(svc(), {
        mcp_session_id: mcpSessionId,
        actor_source: actorSourceForAudit,
        pat_token_id: patId,
        auth_user_id: authUserId,
        tool: toolName || "unknown",
        args_hash: argsHash || "none",
        status: "error",
        duration_ms: Date.now() - started,
        error: msg,
        actor_runtime_id: actorRuntimeIdForAudit,
      });
    } catch {
      /* ignore */
    }
    if (
      mcpPostBody && mcpPostBody["jsonrpc"] === "2.0" && "id" in mcpPostBody
    ) {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          id: mcpPostBody["id"],
          error: { code: -32603, message: msg },
        },
        req,
        { status: 200 },
      );
    }
    return jsonResponse({ error: msg }, req, { status: 500 });
  }
});
