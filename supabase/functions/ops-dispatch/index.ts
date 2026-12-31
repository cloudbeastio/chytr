/**
 * ops-dispatch: fire a bound job to its configured agent runtime.
 * Callable without JWT (pg_cron / ops-heartbeat invoke with service role).
 */

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { parseWakeResponse, type WakeSession } from "../_shared/wakeResponse.ts";
import {
  agentIdFromSeed,
  agentIdFromWorkItemId,
  appendCursorCloudPromptFooter,
  basicAuthHeader,
  buildCbMainMcpServer,
  buildCreateBody,
  CURSOR_CLOUD_API_BASE,
  CURSOR_CLOUD_SESSION_KIND,
  deriveSessionState,
  isAgentIdConflict,
  parseCreateResponse,
} from "./cursorCloudCreate.ts";
import { buildDispatchRequest, isClaudeRuntime, normalizeEndpointUrl } from "./dispatchRequest.ts";
import { bounceFromBrief, buildWakeText, messagesFromBrief, type WakeJob, type WakeMessage } from "./wakeText.ts";
import { buildPickupText } from "./pickupText.ts";
import { explainWakeError } from "./wakeErrors.ts";
import { getIntegrationSecretSvc } from "../_shared/integrationSecret.ts";
import { redactClaimDeep, redactClaimTokens } from "../_shared/redactClaimTokens.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";

const FETCH_TIMEOUT_MS = 55_000;
const RESPONSE_TRUNCATE = 2000;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type DispatchBody = {
  action?: "dispatch" | "dispatch_job";
  job_name?: string;
  work_item_id?: string;
  dry_run?: boolean;
  owner_user_id?: string;
  /** Jobs bound to this same runtime — agent wakes once and runs these. */
  bound_jobs?: string[];
  /** Universal work-ticket spine (2026-08-04): job_name -> pre-minted
   * work_item_id, one per bound job's occurrence slot (see
   * public.ops_spawn_job_work_item). Distinct from the single work_item_id
   * above, which is the per-note dispatch ticket for the ONE job this call
   * directly targets — both may be present; the single id wins for that job. */
  work_items?: Record<string, string>;
};

type DispatchPrep = {
  job_name: string;
  command: string;
  prompt: string | null;
  enabled: boolean;
  primary_runtime_id: string | null;
  runtime_id: string | null;
  runtime_name: string | null;
  runtime_type: string | null;
  endpoint_url: string | null;
  runtime_enabled: boolean | null;
  /** ops.agent_runtimes.repo_url: where a Cursor Cloud agent starts. */
  repo_url?: string | null;
  /** Work-spine threading (W3-C): ops.job_definitions.project_id + joined
   * projects.name/slug, returned by ops_job_get_for_dispatch since
   * 20260729001500. Null on older DBs — degrade gracefully. */
  project_id: string | null;
  project_name: string | null;
  project_slug: string | null;
};

/** What public.agent_wake_config says about this database. `managed` = a self-hosted install. */
type WakeConfig = { managed: boolean; ownerUserId: string | null };

type DispatchResult = {
  ok: boolean;
  /** The wake was not made on purpose: wake-ups are off, or the agent reached its daily limit. */
  skipped?: boolean;
  /** The call reached ops.heartbeat_runs, whose trigger raises the card for a failed one. */
  recorded?: boolean;
  job_name?: string;
  runtime_id?: string;
  runtime_name?: string;
  endpoint_url?: string;
  http_status?: number;
  response_preview?: string;
  dry_run?: boolean;
  error?: string;
  run_id?: string;
  /** Runtime-native run identity parsed from the wake response. */
  external_run_id?: string | null;
  session_url?: string | null;
  session_kind?: string | null;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function svc(): SupabaseClient {
  const url = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ??
    "";
  if (!url || !key) throw new Error("missing_env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "ops-dispatch" } },
  });
}

function truncate(text: string, max = RESPONSE_TRUNCATE): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "…";
}

/** T#######: work-item kinds whose ticket belongs to a task (taskId = source_ref). */
const TASK_TICKET_KINDS = new Set(["task-qa", "task-verify", "task-review", "task-fix"]);
/** T#######: a `task-message` ticket also belongs to a task (source_ref) — a fresh run woken for messages. */
const MESSAGE_TICKET_KIND = "task-message";

async function loadRoutineFromWorkItem(
  sb: SupabaseClient,
  item: Record<string, unknown> | null,
): Promise<{
  routineCommand: string | null;
  taskId: string | null;
  kind: string | null;
  /** Wake/check-in kind: `cos-escalation` for an escalation subtask's `task` ticket,
   * otherwise the real work-item kind. `kind` stays the real ops.work_items.kind. */
  checkinKind: string | null;
  /** T#######: the work item's `brief` when it is a bounce fix brief, else null. */
  bounceBrief?: Record<string, unknown> | null;
  /** tasks.metadata.kind, e.g. `meeting_extract`. */
  taskKind?: string | null;
}> {
  if (!item) return { routineCommand: null, taskId: null, kind: null, checkinKind: null };
  const kind = typeof item.kind === "string" ? item.kind : null;
  const ref = item.ref != null
    ? String(item.ref)
    : item.source_ref != null
    ? String(item.source_ref)
    : null;
  // T####### / T####### / T#######: `task-qa` (legacy `task-verify`), `task-review` and
  // `task-fix` tickets belong to a task; the task is source_ref (their ref is a composite).
  if (kind && (TASK_TICKET_KINDS.has(kind) || kind === MESSAGE_TICKET_KIND)) {
    const sref = item.source_ref != null ? String(item.source_ref) : null;
    return { routineCommand: null, taskId: sref, kind, checkinKind: kind };
  }
  if (kind !== "task" || !ref) {
    return { routineCommand: null, taskId: null, kind, checkinKind: kind };
  }
  try {
    const { data: taskRow } = await sb
      .from("tasks")
      .select("id, metadata, task_type")
      .eq("id", ref)
      .limit(1)
      .maybeSingle();
    const row = taskRow && typeof taskRow === "object"
      ? (taskRow as { metadata?: Record<string, unknown>; task_type?: unknown })
      : null;
    const meta = row?.metadata ?? null;
    // T#######: a task re-queued after a QA fail / review reject carries the findings on
    // its work item (brief.kind = bounce_fix). The wake renders them under the job.
    const brief = item.brief && typeof item.brief === "object" &&
        (item.brief as Record<string, unknown>).kind === "bounce_fix"
      ? (item.brief as Record<string, unknown>)
      : null;
    return {
      bounceBrief: brief,
      taskId: ref,
      kind,
      checkinKind: row?.task_type === "escalation" ? "cos-escalation" : kind,
      routineCommand: meta && typeof meta.routine_command === "string"
        ? meta.routine_command
        : null,
      taskKind: meta && typeof meta.kind === "string" ? meta.kind : null,
    };
  } catch {
    return { routineCommand: null, taskId: ref, kind, checkinKind: kind };
  }
}

/**
 * Job name → command for every job on this owner. CCR wakes carry the command in
 * their freeform text, and a job's name is not always its command
 * (`chytr-mcp-oauth-mvp` → `/ops-fleet`). Degrades to an empty map — a wake with
 * bare names beats no wake at all.
 */
async function loadJobCommands(
  sb: SupabaseClient,
  ownerUserId: string,
): Promise<Map<string, string>> {
  const commands = new Map<string, string>();
  try {
    const { data, error } = await sb.rpc("ops_routine_runtime_binds", {
      p_owner_user_id: ownerUserId,
    });
    if (error || !Array.isArray(data)) return commands;
    for (const row of data as Array<Record<string, unknown>>) {
      const name = typeof row?.name === "string" ? row.name : "";
      const command = typeof row?.command === "string" ? row.command : "";
      if (name && command) commands.set(name, command);
    }
  } catch {
    // fall through with whatever resolved
  }
  return commands;
}

async function dispatchJob(
  sb: SupabaseClient,
  opts: {
    jobName: string;
    ownerUserId: string;
    workItemId?: string;
    /** Universal work-ticket spine (2026-08-04): job_name -> pre-minted
     * work_item_id for every bound job in this wake. See dispatchRequest.ts
     * buildDispatchRequest for the resolution order against workItemId. */
    workItems?: Record<string, string>;
    dryRun?: boolean;
    tickAt?: string;
    boundJobs?: string[];
    managed: boolean;
  },
): Promise<DispatchResult> {
  const { jobName, ownerUserId, workItemId, workItems, dryRun, tickAt, boundJobs, managed } = opts;

  const { data: prepRaw, error: prepErr } = await sb.rpc("ops_routine_get_for_dispatch", {
    p_job_name: jobName, // PostgREST name — must match SQL (not p_routine_name)
    p_owner_user_id: ownerUserId,
  });
  if (prepErr) return { ok: false, error: prepErr.message };
  if (!prepRaw) return { ok: false, error: "job_not_found" };

  const prep = prepRaw as DispatchPrep;
  if (!prep.enabled) return { ok: false, error: "job_disabled" };
  if (!prep.primary_runtime_id || !prep.runtime_id) {
    return { ok: false, error: "unbound" };
  }
  if (prep.runtime_enabled === false) {
    return { ok: false, error: "runtime_disabled" };
  }
  if (!prep.endpoint_url) return { ok: false, error: "runtime_missing_url" };

  if (dryRun) {
    return {
      ok: true,
      dry_run: true,
      job_name: jobName,
      runtime_id: prep.runtime_id,
      runtime_name: prep.runtime_name ?? undefined,
      endpoint_url: normalizeEndpointUrl(prep.endpoint_url, prep.runtime_type),
    };
  }

  // The one gate every wake passes (T#######). On our own database it always says yes.
  const { data: gate, error: gateErr } = await sb.rpc("agent_wake_reserve", {
    p_runtime_id: prep.runtime_id,
    p_job_name: jobName,
    p_work_item_id: workItemId ?? null,
    p_owner_user_id: ownerUserId,
  });
  if (gateErr) return { ok: false, error: gateErr.message, job_name: jobName };
  if (gate?.ok !== true) {
    return { ok: false, skipped: true, error: gate?.reason ?? "wake_refused", job_name: jobName, runtime_id: prep.runtime_id };
  }

  // Cursor Cloud: early branch ABOVE token fetch (Vault key unused; Integrations).
  const wake = { prep, jobName, ownerUserId, workItemId, workItems, tickAt, boundJobs, managed };
  let result: DispatchResult;
  try {
    result = prep.runtime_type === "cursor_cloud"
      ? await dispatchCursorCloud(sb, wake)
      : await dispatchWebhook(sb, wake);
  } catch (err) {
    result = { ok: false, error: redactClaimTokens(err instanceof Error ? err.message : String(err)), job_name: jobName };
  }
  if (gate.wake_id) {
    const { error } = await sb.rpc("agent_wake_finish", {
      p_wake_id: gate.wake_id,
      p_ok: result.ok,
      p_error: result.ok ? null : plainWakeError(prep.runtime_type, result),
      p_recorded: result.recorded === true,
    });
    if (error) console.error("agent_wake_finish", error.message);
  }
  return result;
}

const SETUP_ERRORS: Record<string, string> = {
  token_missing: "This agent has no token. Add it on the Agents screen.",
  cursor_api_key_missing: "No Cursor key is saved. Add it under Integrations.",
  cursor_repo_missing:
    "This agent has no repository. Set one on the Agents screen, or a default one for Cursor under Integrations.",
};

function plainWakeError(runtimeType: string | null, r: DispatchResult): string {
  if (r.http_status || r.recorded) {
    return explainWakeError(runtimeType, r.http_status ?? 0, r.response_preview ?? "", r.http_status ? null : r.error);
  }
  return SETUP_ERRORS[r.error ?? ""] ?? r.error ?? "The wake call was not made.";
}

type WakeOpts = {
  prep: DispatchPrep;
  jobName: string;
  ownerUserId: string;
  workItemId?: string;
  workItems?: Record<string, string>;
  tickAt?: string;
  boundJobs?: string[];
  managed: boolean;
};

/** Webhook runtimes: Claude Code routines, Cursor Automations, Grok Bots. */
async function dispatchWebhook(sb: SupabaseClient, opts: WakeOpts): Promise<DispatchResult> {
  const { prep, jobName, ownerUserId, workItemId, workItems, tickAt, boundJobs, managed } = opts;
  // dispatchJob checked both before it got here.
  if (!prep.runtime_id || !prep.endpoint_url) return { ok: false, error: "runtime_missing_url" };

  const { data: token, error: tokErr } = await sb.rpc("ops_agent_runtime_get_token", {
    p_id: prep.runtime_id,
  });
  if (tokErr || !token) {
    return { ok: false, error: tokErr?.message ?? "token_missing" };
  }

  // Work-spine threading (W3-C, plan §4.4 "thread project_id/source_kind"):
  // ops-dispatch does NOT insert ops.work_items itself — work items are
  // created by the spawn triggers and by the agent's own work_clock_in claim
  // (which, since 20260729001500, derives project_id from the run's job and
  // accepts p_project_id/p_source_kind explicitly). Dispatch's job is to
  // CARRY the project context to the runtime: JSON body fields for
  // cursor-style runtimes, wake-text lines for Claude runtimes.
  //
  // Per-note dispatch (2026-07-29): when a specific work_item_id is passed
  // resolve its source_kind/source_ref from ops.work_items so the wake text
  // gives the agent everything it needs to work_clock_in without hunting.
  let sourceKind: string | null = null;
  let sourceRef: string | null = null;
  let routineCommand: string | null = null;
  let taskId: string | null = null;
  let workItemKind: string | null = null;
  let checkinKind: string | null = null;
  let bounceBrief: Record<string, unknown> | null = null;
  let wakeMessages: WakeMessage[] = [];
  let claimGeneration: number | null = null;
  let taskKind: string | null = null;
  if (workItemId) {
    try {
      // Prefer public.work_status — ops is not PostgREST-exposed (.schema("ops") → Invalid schema).
      const { data: statusRes } = await sb.rpc("work_status", {
        p_work_item_id: workItemId,
        p_kind: null,
        p_ref: null,
        p_run_id: null,
        p_owner_user_id: ownerUserId,
      });
      const statusObj = statusRes && typeof statusRes === "object"
        ? (statusRes as { items?: unknown; claim_generation?: unknown })
        : null;
      const items = statusObj && Array.isArray(statusObj.items)
        ? (statusObj.items as Record<string, unknown>[])
        : [];
      const item = items[0] ?? null;
      const cgTop = statusObj?.claim_generation;
      const cgItem = item && item.claim_generation != null ? item.claim_generation : null;
      const cgRaw = cgTop ?? cgItem;
      if (cgRaw != null && Number.isFinite(Number(cgRaw))) {
        claimGeneration = Math.floor(Number(cgRaw));
      }
      if (item && typeof item === "object") {
        if (typeof item.source_kind === "string") sourceKind = item.source_kind;
        if (item.source_ref != null) sourceRef = String(item.source_ref);
        const loaded = await loadRoutineFromWorkItem(sb, item);
        routineCommand = loaded.routineCommand;
        taskId = loaded.taskId;
        workItemKind = loaded.kind;
        checkinKind = loaded.checkinKind;
        taskKind = loaded.taskKind ?? null;
        bounceBrief = loaded.bounceBrief ?? null;
        wakeMessages = messagesFromBrief((item as { brief?: unknown }).brief);
      }
    } catch {
      // lookup failed — omit; agent can still work_clock_in with work_item_id alone.
    }
  }

  // P1a fleet correlation breadcrumbs (design 2026-08-12): wake cannot know
  // external_run_id yet — agent writes .chytr/correlation.json after
  // work_set_session (preferred); optional CHYTR_RUNTIME_RUN_ID /
  // CHYTR_CBMAIN_JSON override. callBody.cbmain carries work identity only.
  const cbmainBreadcrumb: Record<string, unknown> = {
    work_item_id: workItemId ?? null,
    project_id: prep.project_id ?? null,
    project_name: prep.project_name ?? null,
    source_kind: sourceKind,
    source_ref: sourceRef,
    lane: prep.job_name,
  };
  if (workItems && Object.keys(workItems).length) {
    cbmainBreadcrumb.work_items = workItems;
  }

  // Claim-based gate P1 (T#######) — issue a single-use dispatch nonce for the
  // singly-dispatched TASK work item only (taskId is set iff kind='task'). Order:
  // pre-insert heartbeat row (ok:null, phase:'pre_fire') -> work_item_claim_issue
  // -> fire -> finalize. Non-enforcing: any error/refusal is recorded in
  // payload.claim_issue_error and the dispatch proceeds unclaimed, unchanged.
  // T#######: only tickets claimed as a task (build, escalation) get a pickup nonce; QA /
  // review / fix tickets are claimed with work_clock_in alone.
  const claim: ClaimPreflight = workItemId && taskId && (checkinKind === "task" || checkinKind === "cos-escalation")
    ? await claimPreflight(sb, {
      jobName,
      prep,
      ownerUserId,
      workItemId,
      endpointUrl: normalizeEndpointUrl(prep.endpoint_url, prep.runtime_type),
    })
    : EMPTY_CLAIM;

  const callBody: Record<string, unknown> & { bound_jobs: string[] } = {
    job_name: prep.job_name,
    command: prep.command,
    prompt: prep.prompt,
    work_item_id: workItemId ?? null,
    // Universal work-ticket spine (2026-08-04): pre-minted job_name ->
    // work_item_id map for every bound job in this wake. Cursor-style
    // runtimes get the whole callBody as JSON, so this rides along
    // automatically; Claude runtimes resolve it inside buildDispatchRequest.
    work_items: workItems && Object.keys(workItems).length ? workItems : null,
    source_kind: sourceKind,   // 2026-07-29: attached for Claude wake-text
    source_ref: sourceRef,     // 2026-07-29: attached for Claude wake-text
    routine_command: routineCommand,
    task_id: taskId,
    work_item_kind: workItemKind,  // real ops.work_items.kind (task, task-qa, task-review; task-fix is legacy)
    claim_generation: claimGeneration,
    // T#######: wake/check-in kind (cos-escalation for an escalation subtask's ticket).
    // buildDispatchRequest renders the matching preamble: into the Claude text, and into
    // `instructions` + `checkin` on the JSON body for cursor_automation / grok_bot.
    checkin_kind: checkinKind,
    // T#######: fix brief of a bounced task (QA fail / review reject -> todo). Null otherwise.
    ...(bounceBrief ? { bounce_brief: bounceBrief } : {}),
    // T#######: messages from the work item's brief.messages, rendered into the wake for any kind.
    wake_messages: wakeMessages.length ? wakeMessages : null,
    source: "ops-dispatch",
    tick_at: tickAt ?? new Date().toISOString(),
    runtime_id: prep.runtime_id,
    runtime_name: prep.runtime_name,
    project_id: prep.project_id ?? null,
    project_name: prep.project_name ?? null,
    bound_jobs: boundJobs?.length ? boundJobs : [prep.job_name],
    // Chytr correlation contract (P0/P1a): breadcrumbs for hooks + MCP ingest.
    cbmain: cbmainBreadcrumb,
    chytr_cbmain_json: JSON.stringify(cbmainBreadcrumb),
    ...(claim.nonce ? { claim_nonce: claim.nonce } : {}),
  };

  const endpointUrl = normalizeEndpointUrl(prep.endpoint_url, prep.runtime_type);
  // Only Claude runtimes need the per-job command list (their body is text-only).
  const jobCommands = isClaudeRuntime(prep.runtime_type) && callBody.bound_jobs.length > 1
    ? await loadJobCommands(sb, ownerUserId)
    : undefined;
  const req = buildDispatchRequest(
    prep.runtime_type,
    String(token),
    callBody,
    jobCommands,
    managed
      ? buildPickupText({
        runtimeId: prep.runtime_id,
        runtimeName: prep.runtime_name ?? "",
        kind: taskKind === "meeting_extract" ? "meeting-note" : checkinKind ?? workItemKind,
        workItemId: workItemId ?? null,
        taskId,
        claimNonce: claim.nonce,
        command: routineCommand && taskKind !== "meeting_extract" ? routineCommand : prep.command,
        prompt: prep.prompt,
        bounce: bounceFromBrief(bounceBrief),
        messages: wakeMessages,
      })
      : null,
  );

  let httpStatus = 0;
  let responseText = "";
  let fetchError: string | undefined;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const resp = await fetch(endpointUrl, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    httpStatus = resp.status;
    // Redact BEFORE truncating so a token cut by the cap can't survive as a fragment.
    responseText = truncate(redactClaimTokens(await resp.text()));
  } catch (err) {
    fetchError = redactClaimTokens(err instanceof Error ? err.message : String(err));
  }

  const session: WakeSession = parseWakeResponse(prep.runtime_type, responseText);

  // Stamp every ticket this wake carries with dispatch breadcrumbs (the operator,
  // 2026-07-29; extended 2026-08-06 — fleet audit 2026-08-05 found only the
  // singly-dispatched job's ticket got stamped, leaving the other pre-minted
  // job-slot tickets in a multi-job wake's `workItems` map (universal
  // work-ticket spine, 2026-08-04) with no session info until the agent's own
  // work_clock_in — the Cockpit Work Items view showed "—" under Agent /
  // Session for those rows even though the wake that wrote them clearly had a
  // session (9/17 ops-heartbeat tickets observed unstamped). Stamp runs BEFORE
  // the heartbeat_runs insert below so a failure lands in the same payload
  // row instead of being invisible in an edge-function log. Agent's later
  // work_clock_in still owns claimed_by/claimed_at/run_id (via CAS); this only
  // touches session_url / session_kind / chyt_id / updated_at, so no writer
  // conflict.
  const stampIds = new Set<string>();
  if (workItemId) stampIds.add(workItemId);
  if (workItems) {
    for (const id of Object.values(workItems)) {
      if (id) stampIds.add(String(id));
    }
  }
  // Stamp via public.ops_work_item_stamp_dispatch (migration 20260729223500).
  // NEVER use PostgREST .schema("ops") here — ops is not exposed; that path
  // fails with "Invalid schema: ops" and left chyt_id/session dark after 2026-08-04.
  const stampErrors: Array<{ work_item_id: string; error: string }> = [];
  if (
    stampIds.size && !fetchError && httpStatus >= 200 && httpStatus < 300 &&
    (session.session_url || session.external_run_id)
  ) {
    for (const id of stampIds) {
      try {
        const { data: stampRes, error: stampErr } = await sb.rpc(
          "ops_work_item_stamp_dispatch",
          {
            p_id: id,
            p_session_url: session.session_url ?? null,
            p_session_kind: session.session_kind ?? null,
            // Legacy column name: holds runtime run id (bc-… / session_…), not a chytr uuid.
            p_chyt_id: session.external_run_id ?? null,
          },
        );
        if (stampErr) {
          stampErrors.push({ work_item_id: id, error: stampErr.message });
          continue;
        }
        const ok = stampRes && typeof stampRes === "object" &&
          (stampRes as { ok?: unknown }).ok === true;
        if (!ok) {
          stampErrors.push({
            work_item_id: id,
            error: typeof stampRes === "object" && stampRes
              ? JSON.stringify(stampRes)
              : "stamp_rpc_failed",
          });
        }
      } catch (e) {
        stampErrors.push({
          work_item_id: id,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  const dispatchPayload = {
    job_name: jobName,
    runtime_id: prep.runtime_id,
    runtime_name: prep.runtime_name,
    runtime_type: prep.runtime_type,
    endpoint_url: endpointUrl,
    http_status: httpStatus,
    response_preview: responseText,
    fetch_error: fetchError ?? null,
    ...(managed && (fetchError || httpStatus < 200 || httpStatus >= 300)
      ? { error_text: explainWakeError(prep.runtime_type, httpStatus, responseText, fetchError) }
      : {}),
    work_item_id: workItemId ?? null,
    // Ticket ids for every bound job in this wake (universal work-ticket
    // spine, 2026-08-04) — so a `kind='dispatch'` heartbeat_runs row carries
    // the full ticket set for its jobs, not just the singly-dispatched one.
    work_items: workItems && Object.keys(workItems).length ? workItems : null,
    ok: !fetchError && httpStatus >= 200 && httpStatus < 300,
    external_run_id: session.external_run_id,
    session_url: session.session_url,
    session_kind: session.session_kind,
    // Diagnosability for the stamp loop above (2026-08-06): null when nothing
    // was stamped or every stamp succeeded; an array of {work_item_id, error}
    // for whichever tickets failed, so a parsed-but-unstamped session (e.g.
    // work item 013b0a6b, 17:00Z 08-05) is visible in this same row instead of
    // only in a console.warn.
    session_stamp_error: stampErrors.length ? stampErrors : null,
    claim_issue_error: claim.issueError,
    claim_id: claim.claimId,
  };

  const { data: runId, error: runErr } = claim.preRunId
    ? await finalizeDispatchRow(sb, claim.preRunId, dispatchPayload, {
      kind: "dispatch",
      runtimeType: prep.runtime_type,
      runtimeId: prep.runtime_id,
      ownerUserId,
    })
    : await sb.rpc("ops_heartbeat_run_insert", {
      p_kind: "dispatch",
      p_orchestrator_runtime: prep.runtime_type,
      p_agent_runtime_id: prep.runtime_id,
      p_payload: redactClaimDeep(dispatchPayload),
      p_owner_user_id: ownerUserId,
    });

  if (runErr) {
    return {
      ok: false,
      error: redactClaimTokens(runErr.message),
      job_name: jobName,
      runtime_id: prep.runtime_id,
      http_status: httpStatus,
      response_preview: responseText,
    };
  }

  if (fetchError) {
    return {
      ok: false,
      error: redactClaimTokens(fetchError),
      job_name: jobName,
      runtime_id: prep.runtime_id,
      runtime_name: prep.runtime_name ?? undefined,
      endpoint_url: endpointUrl,
      http_status: httpStatus,
      response_preview: responseText,
      run_id: runId ? String(runId) : undefined,
      recorded: true,
      ...session,
    };
  }

  const ok = httpStatus >= 200 && httpStatus < 300;
  return {
    ok,
    job_name: jobName,
    runtime_id: prep.runtime_id,
    runtime_name: prep.runtime_name ?? undefined,
    endpoint_url: endpointUrl,
    http_status: httpStatus,
    response_preview: responseText,
    run_id: runId ? String(runId) : undefined,
    recorded: true,
    error: ok ? undefined : `http_${httpStatus}`,
    ...session,
  };
}

/**
 * Cursor Cloud Agents path — REST create via api.cursor.com, no webhook token.
 * OD-6: one VM per wake-carried work_item ticket (serial); tickets always in prompt.
 */
async function dispatchCursorCloud(sb: SupabaseClient, opts: WakeOpts): Promise<DispatchResult> {
  const { prep, jobName, ownerUserId, workItemId, workItems, tickAt, boundJobs, managed } =
    opts;

  const { data: secretsRaw, error: secErr } = await sb.rpc(
    "cursor_integration_get_secrets",
    { p_owner_user_id: ownerUserId },
  );
  if (secErr) return { ok: false, error: secErr.message, job_name: jobName };
  const secrets = (secretsRaw ?? {}) as Record<string, unknown>;
  const apiKey = typeof secrets.api_key === "string" ? secrets.api_key.trim() : "";
  if (!apiKey) {
    return {
      ok: false,
      error: "cursor_api_key_missing",
      job_name: jobName,
      runtime_id: prep.runtime_id ?? undefined,
    };
  }
  // The runtime's own repository, else the default under Integrations. Never one of ours.
  const repoUrl = [prep.repo_url, secrets.default_repo_url]
    .map((u) => (typeof u === "string" ? u.trim().replace(/\/$/, "") : ""))
    .find(Boolean);
  if (!repoUrl) {
    return { ok: false, error: "cursor_repo_missing", job_name: jobName, runtime_id: prep.runtime_id ?? undefined };
  }
  const modelId = typeof secrets.default_model === "string" &&
      secrets.default_model.trim()
    ? secrets.default_model.trim()
    : null;

  const jobCommands = await loadJobCommands(sb, ownerUserId);
  const names = boundJobs?.length ? boundJobs : [jobName];
  const tick = tickAt ?? new Date().toISOString();

  let sourceKind: string | null = null;
  let sourceRef: string | null = null;
  let routineCommand: string | null = null;
  let taskId: string | null = null;
  let workItemKind: string | null = null;
  let checkinKind: string | null = null;
  let taskKind: string | null = null;
  let bounceBrief: Record<string, unknown> | null = null;
  let wakeMessages: WakeMessage[] = [];
  if (workItemId) {
    try {
      const { data: statusRes } = await sb.rpc("work_status", {
        p_work_item_id: workItemId,
        p_kind: null,
        p_ref: null,
        p_run_id: null,
        p_owner_user_id: ownerUserId,
      });
      const items = statusRes && typeof statusRes === "object" &&
          Array.isArray((statusRes as { items?: unknown }).items)
        ? (statusRes as { items: Record<string, unknown>[] }).items
        : [];
      const item = items[0] ?? null;
      if (item && typeof item === "object") {
        if (typeof item.source_kind === "string") sourceKind = item.source_kind;
        if (item.source_ref != null) sourceRef = String(item.source_ref);
        const loaded = await loadRoutineFromWorkItem(sb, item);
        routineCommand = loaded.routineCommand;
        taskId = loaded.taskId;
        workItemKind = loaded.kind;
        checkinKind = loaded.checkinKind;
        taskKind = loaded.taskKind ?? null;
        bounceBrief = loaded.bounceBrief ?? null;
        wakeMessages = messagesFromBrief((item as { brief?: unknown }).brief);
      }
    } catch {
      // omit
    }
  }

  // Claim-based gate P1 (T#######): same pre-insert -> issue -> fire -> finalize
  // order as dispatchJob; singly-dispatched task ticket only; non-enforcing.
  // T#######: only tickets claimed as a task (build, escalation) get a pickup nonce; QA /
  // review / fix tickets are claimed with work_clock_in alone.
  const claim: ClaimPreflight = workItemId && taskId && (checkinKind === "task" || checkinKind === "cos-escalation")
    ? await claimPreflight(sb, {
      jobName,
      prep,
      ownerUserId,
      workItemId,
      endpointUrl: "cursor-cloud://dispatch",
    })
    : EMPTY_CLAIM;

  const workItemsMap = workItems && Object.keys(workItems).length ? workItems : {};
  const ticketIds = new Set<string>();
  if (workItemId) ticketIds.add(workItemId);
  for (const id of Object.values(workItemsMap)) {
    if (id) ticketIds.add(String(id));
  }
  // OD-6: one create per ticket; if none, still mint one VM (seed agentId).
  const tickets = ticketIds.size
    ? [...ticketIds]
    : [null as string | null];

  // Prefer MCP_RESOURCE_URL; else derive from platform SUPABASE_URL (no hardcoded host).
  const mcpFromEnv = (Deno.env.get("MCP_RESOURCE_URL") ?? "").trim().replace(/\/$/, "");
  const supabaseBase = (Deno.env.get("SUPABASE_URL") ?? "").trim().replace(/\/$/, "");
  const mcpUrl = mcpFromEnv ||
    (supabaseBase ? `${supabaseBase}/functions/v1/mcp` : "");
  const mcpPat = ((await getIntegrationSecretSvc("cursor", "cloud_mcp_pat")) ?? "").trim();
  const mcp = buildCbMainMcpServer({ url: mcpUrl || null, pat: mcpPat || null });
  const mcpServers = mcp ? [mcp] : null;

  const authHeader = basicAuthHeader(apiKey);
  const stampErrors: Array<{ work_item_id: string; error: string }> = [];
  let lastSession: ReturnType<typeof parseCreateResponse> = parseCreateResponse(null);
  let lastHttp = 0;
  let lastPreview = "";
  let lastFetchError: string | undefined;
  let anyOk = false;

  for (const ticket of tickets) {
    const jobs: WakeJob[] = names.map((name) => {
      const isDispatched = name === jobName;
      const mapped = workItemsMap[name] ?? null;
      const wi = ticket && isDispatched
        ? ticket
        : (isDispatched ? (workItemId ?? mapped) : mapped);
      return {
        name,
        command: (isDispatched ? prep.command : null) ??
          jobCommands.get(name) ?? null,
        workItemId: wi,
        sourceKind: isDispatched && wi === workItemId ? sourceKind : null,
        sourceRef: isDispatched && wi === workItemId ? sourceRef : null,
        routineCommand: isDispatched ? routineCommand : null,
        taskId: isDispatched ? taskId : null,
        claimNonce: isDispatched && wi === workItemId ? claim.nonce : null,
        workItemKind: isDispatched && wi === workItemId ? workItemKind : null,
        checkinKind: isDispatched && wi === workItemId ? checkinKind : null,
        bounce: isDispatched && wi === workItemId ? bounceFromBrief(bounceBrief) : null,
        messages: isDispatched && wi === workItemId ? wakeMessages : null,
      };
    });

    // Ensure this ticket appears on the dispatched job line even when map-only.
    if (ticket && !jobs.some((j) => j.workItemId === ticket)) {
      jobs[0] = {
        ...(jobs[0] ?? { name: jobName, command: prep.command }),
        workItemId: ticket,
        sourceKind: ticket === workItemId ? sourceKind : null,
        sourceRef: ticket === workItemId ? sourceRef : null,
        claimNonce: ticket === workItemId ? claim.nonce : null,
      };
    }

    const wake = managed
      ? buildPickupText({
        runtimeId: String(prep.runtime_id ?? ""),
        runtimeName: String(prep.runtime_name ?? ""),
        kind: taskKind === "meeting_extract" ? "meeting-note" : checkinKind ?? workItemKind,
        workItemId: ticket,
        taskId,
        claimNonce: ticket === workItemId ? claim.nonce : null,
        command: routineCommand && taskKind !== "meeting_extract" ? routineCommand : prep.command,
        prompt: prep.prompt,
        bounce: bounceFromBrief(bounceBrief),
        messages: wakeMessages,
      })
      : appendCursorCloudPromptFooter(buildWakeText({
        runtimeId: String(prep.runtime_id ?? ""),
        runtimeName: String(prep.runtime_name ?? ""),
        tickAt: tick,
        projectId: prep.project_id,
        projectName: prep.project_name,
        jobs,
      }));

    const agentId = ticket
      ? agentIdFromWorkItemId(ticket)
      : agentIdFromSeed(`${prep.runtime_id}:${jobName}:${tick.slice(0, 13)}`);

    const createBody = buildCreateBody({
      agentId,
      promptText: wake,
      jobName,
      workItemId: ticket,
      repoUrl,
      modelId,
      mcpServers,
    });

    let httpStatus = 0;
    let responseText = "";
    let fetchError: string | undefined;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const resp = await fetch(`${CURSOR_CLOUD_API_BASE}/agents`, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(createBody),
        signal: controller.signal,
      });
      clearTimeout(timer);
      httpStatus = resp.status;
      responseText = truncate(redactClaimTokens(await resp.text()));

      if (isAgentIdConflict(httpStatus, responseText)) {
        const getController = new AbortController();
        const getTimer = setTimeout(() => getController.abort(), FETCH_TIMEOUT_MS);
        const getResp = await fetch(
          `${CURSOR_CLOUD_API_BASE}/agents/${encodeURIComponent(agentId)}`,
          {
            method: "GET",
            headers: { Authorization: authHeader },
            signal: getController.signal,
          },
        );
        clearTimeout(getTimer);
        httpStatus = getResp.ok ? 200 : getResp.status;
        responseText = truncate(redactClaimTokens(await getResp.text()));
      }
    } catch (err) {
      fetchError = redactClaimTokens(err instanceof Error ? err.message : String(err));
    }

    lastHttp = httpStatus;
    lastPreview = responseText;
    lastFetchError = fetchError;

    const session = parseCreateResponse(responseText);
    lastSession = session;

    const createOk = !fetchError && httpStatus >= 200 && httpStatus < 300 &&
      !!(session.session_url || session.external_run_id);
    if (createOk) anyOk = true;

    // Persist session row (best-effort; stamp still runs).
    if (createOk && session.external_run_id && session.session_url && prep.runtime_id) {
      try {
        await sb.rpc("cursor_cloud_session_create", {
          p_owner_user_id: ownerUserId,
          p_runtime_id: prep.runtime_id,
          p_bc_id: session.external_run_id,
          p_agent_url: session.session_url,
          p_work_item_id: ticket,
          p_last_run_id: session.last_run_id,
          p_agent_status: session.agent_status,
          p_run_status: session.run_status,
          p_state: deriveSessionState(session.agent_status, session.run_status),
          p_model: modelId,
          p_repo_url: repoUrl,
          p_starting_ref: "main",
          p_prompt_preview: redactClaimTokens(wake).slice(0, 500),
          p_correlation: {
            job_name: jobName,
            work_item_id: ticket,
            agent_id: agentId,
          },
        });
      } catch (e) {
        console.warn(
          "cursor_cloud_session_create failed",
          e instanceof Error ? e.message : String(e),
        );
      }
    }

    // Stamp gate (G9): synthetic http 200 path — do not rely on webhook httpStatus=0.
    if (createOk && ticket) {
      try {
        const { data: stampRes, error: stampErr } = await sb.rpc(
          "ops_work_item_stamp_dispatch",
          {
            p_id: ticket,
            p_session_url: session.session_url ?? null,
            p_session_kind: CURSOR_CLOUD_SESSION_KIND,
            p_chyt_id: session.external_run_id ?? null,
          },
        );
        if (stampErr) {
          stampErrors.push({ work_item_id: ticket, error: stampErr.message });
        } else {
          const ok = stampRes && typeof stampRes === "object" &&
            (stampRes as { ok?: unknown }).ok === true;
          if (!ok) {
            stampErrors.push({
              work_item_id: ticket,
              error: typeof stampRes === "object" && stampRes
                ? JSON.stringify(stampRes)
                : "stamp_rpc_failed",
            });
          }
        }
      } catch (e) {
        stampErrors.push({
          work_item_id: ticket,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  const dispatchPayload = {
    job_name: jobName,
    runtime_id: prep.runtime_id,
    runtime_name: prep.runtime_name,
    runtime_type: prep.runtime_type,
    endpoint_url: "cursor-cloud://dispatch",
    http_status: lastHttp,
    response_preview: lastPreview,
    fetch_error: lastFetchError ?? null,
    ...(managed && !anyOk ? { error_text: explainWakeError("cursor_cloud", lastHttp, lastPreview, lastFetchError) } : {}),
    work_item_id: workItemId ?? null,
    work_items: workItems && Object.keys(workItems).length ? workItems : null,
    ok: anyOk,
    external_run_id: lastSession.external_run_id,
    session_url: lastSession.session_url,
    session_kind: lastSession.session_kind,
    session_stamp_error: stampErrors.length ? stampErrors : null,
    tickets_created: tickets.length,
    claim_issue_error: claim.issueError,
    claim_id: claim.claimId,
  };

  const { data: runId, error: runErr } = claim.preRunId
    ? await finalizeDispatchRow(sb, claim.preRunId, dispatchPayload, {
      kind: "dispatch",
      runtimeType: prep.runtime_type,
      runtimeId: prep.runtime_id,
      ownerUserId,
    })
    : await sb.rpc("ops_heartbeat_run_insert", {
      p_kind: "dispatch",
      p_orchestrator_runtime: prep.runtime_type,
      p_agent_runtime_id: prep.runtime_id,
      p_payload: redactClaimDeep(dispatchPayload),
      p_owner_user_id: ownerUserId,
    });

  if (runErr) {
    return {
      ok: false,
      error: redactClaimTokens(runErr.message),
      job_name: jobName,
      runtime_id: prep.runtime_id ?? undefined,
      http_status: lastHttp,
      response_preview: lastPreview,
    };
  }

  if (lastFetchError && !anyOk) {
    return {
      ok: false,
      error: redactClaimTokens(lastFetchError),
      job_name: jobName,
      runtime_id: prep.runtime_id ?? undefined,
      runtime_name: prep.runtime_name ?? undefined,
      endpoint_url: "cursor-cloud://dispatch",
      http_status: lastHttp,
      response_preview: lastPreview,
      run_id: runId ? String(runId) : undefined,
      recorded: true,
      external_run_id: lastSession.external_run_id,
      session_url: lastSession.session_url,
      session_kind: lastSession.session_kind,
    };
  }

  return {
    ok: anyOk,
    job_name: jobName,
    runtime_id: prep.runtime_id ?? undefined,
    runtime_name: prep.runtime_name ?? undefined,
    endpoint_url: "cursor-cloud://dispatch",
    http_status: lastHttp,
    response_preview: lastPreview,
    run_id: runId ? String(runId) : undefined,
    recorded: true,
    error: anyOk ? undefined : `http_${lastHttp}`,
    external_run_id: lastSession.external_run_id,
    session_url: lastSession.session_url,
    session_kind: lastSession.session_kind,
  };
}

// ---------------------------------------------------------------------------
// Claim-based gate P1 (T#######) — dispatch-side claim issuance. NON-ENFORCING:
// nothing here can change whether or where a dispatch fires.
//
// NOTE: these helpers live BELOW dispatchJob on purpose — the session-join
// structural test locates the first `sb.rpc("ops_heartbeat_run_insert"` literal
// and requires it after the stamp loop + dispatchPayload.
// ---------------------------------------------------------------------------

type ClaimPreflight = {
  /** Pre-inserted heartbeat row id (ok:null, phase:'pre_fire'); null = no pre-row. */
  preRunId: string | null;
  /** Plaintext nonce to carry in the wake; null = dispatch unclaimed. */
  nonce: string | null;
  claimId: string | null;
  /** Recorded verbatim (redacted) into payload.claim_issue_error. */
  issueError: unknown;
};

const EMPTY_CLAIM: ClaimPreflight = {
  preRunId: null,
  nonce: null,
  claimId: null,
  issueError: null,
};

async function claimPreflight(
  sb: SupabaseClient,
  o: {
    jobName: string;
    prep: DispatchPrep;
    ownerUserId: string;
    workItemId: string;
    endpointUrl: string;
  },
): Promise<ClaimPreflight> {
  const out: ClaimPreflight = { ...EMPTY_CLAIM };
  // 1. pre-insert: the row id is the claim's dispatch_run_id.
  try {
    const { data: preId, error: preErr } = await sb.rpc("ops_heartbeat_run_insert", {
      p_kind: "dispatch",
      p_orchestrator_runtime: o.prep.runtime_type,
      p_agent_runtime_id: o.prep.runtime_id,
      p_payload: {
        ok: null,
        phase: "pre_fire",
        job_name: o.jobName,
        runtime_id: o.prep.runtime_id,
        runtime_name: o.prep.runtime_name,
        runtime_type: o.prep.runtime_type,
        endpoint_url: o.endpointUrl,
        work_item_id: o.workItemId,
      },
      p_owner_user_id: o.ownerUserId,
    });
    if (preErr || !preId) {
      out.issueError = redactClaimDeep({
        stage: "pre_insert",
        error: preErr?.message ?? "no_run_id",
      });
      return out;
    }
    out.preRunId = String(preId);
  } catch (e) {
    out.issueError = redactClaimDeep({
      stage: "pre_insert",
      error: e instanceof Error ? e.message : String(e),
    });
    return out;
  }
  // 2. issue.
  try {
    const { data, error } = await sb.rpc("work_item_claim_issue", {
      p_work_item_id: o.workItemId,
      p_runtime_id: o.prep.runtime_id,
      p_dispatch_run_id: out.preRunId,
    });
    const res = data && typeof data === "object"
      ? data as Record<string, unknown>
      : null;
    if (error) {
      out.issueError = redactClaimDeep({ stage: "issue", error: error.message });
    } else if (res && res.ok === true && typeof res.nonce === "string" && res.nonce) {
      out.nonce = res.nonce;
      out.claimId = res.claim_id != null ? String(res.claim_id) : null;
      // A recorded runtime mismatch etc. may ride alongside ok:true — keep it visible.
      if (res.warning != null || res.claim_runtime_mismatch != null) {
        out.issueError = redactClaimDeep({
          stage: "issue",
          warning: res.warning ?? "claim_runtime_mismatch",
        });
      }
    } else {
      // {claimable:false} / {ok:false, reason} / malformed — a refusal, not a failure.
      out.issueError = redactClaimDeep({ stage: "issue", result: res ?? "empty_result" });
    }
  } catch (e) {
    out.issueError = redactClaimDeep({
      stage: "issue",
      error: e instanceof Error ? e.message : String(e),
    });
  }
  return out;
}

/** finalize the pre-inserted row; if that fails, fall back to a fresh insert so the
 * dispatch never leaves a permanent ok=null "in flight" row with no outcome. */
async function finalizeDispatchRow(
  sb: SupabaseClient,
  preRunId: string,
  payload: Record<string, unknown>,
  o: {
    kind: string;
    runtimeType: string | null;
    runtimeId: string | null;
    ownerUserId: string;
  },
): Promise<{ data: unknown; error: { message: string } | null }> {
  const safe = redactClaimDeep(payload);
  try {
    const { error } = await sb.rpc("ops_heartbeat_run_finalize", {
      p_id: preRunId,
      p_payload: { ...safe, phase: "finalized" },
    });
    if (!error) return { data: preRunId, error: null };
    return await sb.rpc("ops_heartbeat_run_insert", {
      p_kind: o.kind,
      p_orchestrator_runtime: o.runtimeType,
      p_agent_runtime_id: o.runtimeId,
      p_payload: { ...safe, finalize_error: redactClaimTokens(error.message), pre_run_id: preRunId },
      p_owner_user_id: o.ownerUserId,
    });
  } catch (e) {
    return {
      data: null,
      error: { message: redactClaimTokens(e instanceof Error ? e.message : String(e)) },
    };
  }
}

// Note: dispatchTaskDrain (a runtime-direct wake for a runtime with no bound
// ops.job_definitions row but >=1 todo task, keyed off the runtime_id/tasks
// body shape) used to live here — retired 2026-08-01, see
// (internal design doc) The
// underlying ops_runtime_get_for_dispatch RPC and its migration are left in
// place, just no longer called from this function. Job-name dispatch below
// is unaffected.

async function loadWakeConfig(sb: SupabaseClient): Promise<WakeConfig> {
  const { data, error } = await sb.rpc("agent_wake_config");
  if (error) throw new Error(error.message);
  return {
    managed: data?.managed === true,
    ownerUserId: typeof data?.owner_user_id === "string" ? data.owner_user_id : null,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  let body: DispatchBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const jobName = body.job_name?.trim();
  if (!jobName) return json({ error: "job_name required" }, 400);

  try {
    const sb = svc();
    const config = await loadWakeConfig(sb);
    const ownerUserId = body.owner_user_id?.trim() || config.ownerUserId;
    if (!ownerUserId) {
      return json({ ok: false, error: "owner_not_set", message: "app_settings owner_user_id is not set. Run the setup command first." }, 409);
    }

    const boundJobs = Array.isArray(body.bound_jobs)
      ? body.bound_jobs.map((j) => String(j).trim()).filter(Boolean)
      : undefined;
    const workItems = body.work_items && typeof body.work_items === "object"
      ? body.work_items
      : undefined;
    const result = await dispatchJob(sb, {
      jobName: jobName!,
      ownerUserId,
      workItemId: body.work_item_id,
      workItems,
      dryRun: body.dry_run === true,
      boundJobs,
      managed: config.managed,
    });
    return json(result, result.ok || result.skipped ? 200 : 502);
  } catch (err) {
    const message = redactClaimTokens(err instanceof Error ? err.message : String(err));
    return json({ ok: false, error: message }, 500);
  }
});
