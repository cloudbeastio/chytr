/**
 * T####### batch 1 — MCP access gaps CoS hit 11/25–27 (each forced a raw-SQL workaround).
 * Wired into TOOLS via spread in index.ts — this file is the SoT for these tools.
 *
 *   #3 task_bulk_cancel / task_bulk_complete — id-list wrappers over the single-task RPCs
 *      (task_cancel / task_complete). Per-row status re-check right before each write, so a
 *      row that a parent cascade already closed mid-batch is reported `already_terminal`
 *      instead of aborting the batch. Reason required. Canary mode (canary=N) runs the
 *      first N and returns the rest untouched; dry_run reports without writing.
 *      task_bulk_complete keeps task_complete's T####### rule: agents never set task status
 *      (they check in a work item), so an agent caller is refused exactly as task_complete
 *      refuses it. task_bulk_cancel matches task_cancel, which agents may call.
 *   #9 dispatch_health / cron_status — read-only telemetry over ops.heartbeat_runs and
 *      cron.job / cron.job_run_details / net._http_response (20261201200500). Redacted in SQL.
 *
 * #7 (approval actor stamping) and #8 (compact responses) are response wrappers in
 * responseShaping.ts; #8's comment_list / task_scheduled_list arg changes live on those tools.
 */
import { agentStatusWriteRefusal, isAgentCaller } from "../_shared/checkinContract.ts";
import { patRuntimeId, type TaskCommentToolCtx, type TaskCommentToolDef } from "./taskCommentTools.ts";

export const BULK_MAX = 200;
const TERMINAL = new Set(["done", "cancelled"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_RE = /^T\d+$/i;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export type BulkRow = {
  input: string;
  task_id: string | null;
  short_id: string | null;
  status_before: string | null;
  outcome:
    | "cancelled" | "completed" | "would_cancel" | "would_complete"
    | "already_terminal" | "not_found" | "close_gated" | "cas_miss" | "unsupported_status" | "failed";
  status_after?: string | null;
  message?: string;
};

/** Parse + validate the shared bulk args. Pure (unit-tested). */
export function parseBulkArgs(args: Record<string, unknown>): {
  ok: true; ids: string[]; reason: string; canary: number | null; dryRun: boolean;
} | { ok: false; error: string; message: string } {
  const raw = Array.isArray(args.task_ids) ? args.task_ids : [];
  const ids = [...new Set(raw.map((x) => String(x ?? "").trim()).filter(Boolean))];
  if (ids.length === 0) return { ok: false, error: "invalid_arguments", message: "task_ids[] is required (uuids or T-short ids)" };
  if (ids.length > BULK_MAX) {
    return { ok: false, error: "too_many", message: `at most ${BULK_MAX} task_ids per call (got ${ids.length}); split the batch` };
  }
  const bad = ids.filter((x) => !UUID_RE.test(x) && !SHORT_RE.test(x));
  if (bad.length) return { ok: false, error: "invalid_arguments", message: `not a task uuid or short id: ${bad.slice(0, 5).join(", ")}` };
  const reason = str(args.reason);
  if (!reason) return { ok: false, error: "reason_required", message: "reason is required: say why these tasks are being closed" };
  let canary: number | null = null;
  if (args.canary !== undefined && args.canary !== null) {
    const n = Number(args.canary);
    if (!Number.isInteger(n) || n < 1) return { ok: false, error: "invalid_arguments", message: "canary must be a positive integer" };
    canary = n;
  }
  return { ok: true, ids, reason, canary, dryRun: args.dry_run === true };
}

/** Classify an RPC error message into a per-row outcome. Pure (unit-tested). */
export function classifyRowError(msg: string): BulkRow["outcome"] {
  if (/already terminal/i.test(msg)) return "already_terminal";
  if (/close_gated/i.test(msg)) return "close_gated";
  if (/cas_miss/i.test(msg)) return "cas_miss";
  if (/unsupported status/i.test(msg)) return "unsupported_status";
  if (/not found|no task/i.test(msg)) return "not_found";
  return "failed";
}

export function summarize(rows: BulkRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.outcome] = (out[r.outcome] ?? 0) + 1;
  return out;
}

type TaskRow = { id: string; short_id: string | null; status: string; human_approval_to_close?: boolean | null };

async function loadTasks(ctx: TaskCommentToolCtx, inputs: string[]): Promise<Map<string, TaskRow>> {
  const uuids = inputs.filter((x) => UUID_RE.test(x));
  const shorts = inputs.filter((x) => SHORT_RE.test(x)).map((x) => x.toUpperCase());
  const byInput = new Map<string, TaskRow>();
  const cols = "id, short_id, status, human_approval_to_close";
  if (uuids.length) {
    const { data, error } = await ctx.serviceSb.from("tasks").select(cols).in("id", uuids);
    if (error) throw error;
    for (const t of (data ?? []) as TaskRow[]) byInput.set(t.id.toLowerCase(), t);
  }
  if (shorts.length) {
    const { data, error } = await ctx.serviceSb.from("tasks").select(cols).in("short_id", shorts);
    if (error) throw error;
    for (const t of (data ?? []) as TaskRow[]) if (t.short_id) byInput.set(t.short_id.toUpperCase(), t);
  }
  return byInput;
}

async function currentStatus(ctx: TaskCommentToolCtx, id: string): Promise<string | null> {
  const { data, error } = await ctx.serviceSb.from("tasks").select("status").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as { status?: string } | null)?.status ?? null;
}

type Mode = "cancel" | "complete";

async function runBulk(ctx: TaskCommentToolCtx, mode: Mode) {
  const parsed = parseBulkArgs(ctx.args);
  if (!parsed.ok) return parsed;
  const { ids, reason, canary, dryRun } = parsed;
  const actor = str(ctx.args.actor) || `mcp:task_bulk_${mode}`;
  const found = await loadTasks(ctx, ids);
  const toRun = canary ? ids.slice(0, canary) : ids;
  const deferred = canary ? ids.slice(canary) : [];
  const rows: BulkRow[] = [];

  for (const input of toRun) {
    const key = UUID_RE.test(input) ? input.toLowerCase() : input.toUpperCase();
    const t = found.get(key);
    if (!t) {
      rows.push({ input, task_id: null, short_id: null, status_before: null, outcome: "not_found" });
      continue;
    }
    // Re-check right before the write: an earlier row's parent cascade may have closed it.
    const status = await currentStatus(ctx, t.id);
    const base = { input, task_id: t.id, short_id: t.short_id, status_before: status };
    if (status === null) { rows.push({ ...base, outcome: "not_found" }); continue; }
    if (TERMINAL.has(status)) { rows.push({ ...base, outcome: "already_terminal" }); continue; }
    if (mode === "complete" && t.human_approval_to_close) {
      rows.push({ ...base, outcome: "close_gated",
        message: "human_approval_to_close=true: the operator closes it from Cockpit (task_request_close mints the card)" });
      continue;
    }
    if (dryRun) { rows.push({ ...base, outcome: mode === "cancel" ? "would_cancel" : "would_complete" }); continue; }
    try {
      const { error } = mode === "cancel"
        ? await ctx.serviceSb.rpc("task_cancel", { p_task_id: t.id, p_reason: reason, p_actor: actor })
        : await ctx.serviceSb.rpc("task_complete", { p_task_id: t.id, p_actor: actor, p_result: { bulk_reason: reason } });
      if (error) {
        const msg = String(error.message ?? error);
        const outcome = classifyRowError(msg);
        // A cascade can close the row between the re-check and the write; that is a skip, not a failure.
        const after = outcome === "cas_miss" || outcome === "failed" ? await currentStatus(ctx, t.id) : null;
        if (after && TERMINAL.has(after)) rows.push({ ...base, outcome: "already_terminal", status_after: after, message: msg });
        else rows.push({ ...base, outcome, message: msg });
        continue;
      }
      rows.push({ ...base, outcome: mode === "cancel" ? "cancelled" : "completed",
        status_after: mode === "cancel" ? "cancelled" : await currentStatus(ctx, t.id) });
    } catch (e) {
      rows.push({ ...base, outcome: "failed", message: String((e as Error)?.message ?? e) });
    }
  }

  return {
    ok: true,
    mode,
    dry_run: dryRun,
    reason,
    processed: rows.length,
    summary: summarize(rows),
    results: rows,
    ...(canary ? { canary, remaining_task_ids: deferred,
      next_step: deferred.length ? "check the canary results, then call again with remaining_task_ids" : null } : {}),
  };
}

// (indented 4: the manifest-drift test reads 2-space keys in this file as tool names)
const BULK_SCHEMA = {
    type: "object",
    properties: {
      task_ids: { type: "array", items: { type: "string" }, description: `Task uuids or short ids (T#######). Max ${BULK_MAX}.` },
      reason: { type: "string", description: "Required: why these tasks are being closed. Recorded on every row." },
      canary: { type: "integer", minimum: 1, description: "Run only the first N ids; the rest come back in remaining_task_ids untouched." },
      dry_run: { type: "boolean", description: "Report what would happen per row; write nothing." },
      actor: { type: "string" },
    },
    required: ["task_ids", "reason"],
};

export const MCP_GAPS_BATCH1_TOOLS: Record<string, TaskCommentToolDef> = {
  task_bulk_cancel: {
    scopes: ["tasks:write"],
    description:
      "T####### #3: cancel many tasks in one call (task_cancel per row). task_ids[] (uuid or T-short id, max 200), " +
      "reason REQUIRED. Each row's status is re-read right before its write; a row already done/cancelled (e.g. closed " +
      "by an earlier row's parent cascade) is reported already_terminal and the batch continues — one bad row never " +
      "aborts the rest. canary=N runs the first N and returns remaining_task_ids; dry_run=true writes nothing. " +
      "Returns summary counts + per-row outcome.",
    inputSchema: BULK_SCHEMA,
    run: (ctx) => runBulk(ctx, "cancel"),
  },

  task_bulk_complete: {
    scopes: ["tasks:write"],
    description:
      "T####### #3: complete many tasks in one call (task_complete per row). HUMAN/Cockpit use only, same as " +
      "task_complete (T#######): an agent caller is refused — agents check in work items instead. Same args and " +
      "per-row semantics as task_bulk_cancel; close-gated tasks (human_approval_to_close) are skipped as close_gated.",
    inputSchema: BULK_SCHEMA,
    async run(ctx) {
      if (isAgentCaller({ patId: ctx.patId, actorRuntimeId: ctx.actorRuntimeId, boundRuntimeId: await patRuntimeId(ctx) })) {
        return agentStatusWriteRefusal("task_complete");
      }
      return runBulk(ctx, "complete");
    },
  },

  dispatch_health: {
    scopes: ["work:read"],
    description:
      "T####### #9: ops-dispatch outcomes per agent runtime over the last since_hours (default 24, max 720), from " +
      "ops.heartbeat_runs. Each runtime: total/ok/failed, healthy flag, last_ok_at/last_failure_at, by_class counts " +
      "(auth = 401/403 e.g. a revoked routine token; billing = 402 or balance/credit text; network; timeout; " +
      "not_found; rate_limited; bad_request; upstream_5xx) and the last N attempts (redacted preview, endpoint host only). " +
      "Failing runtimes sort first. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        runtime_id: { type: "string", description: "ops.agent_runtimes.id; omit for every runtime" },
        since_hours: { type: "integer", default: 24 },
        limit_per_runtime: { type: "integer", default: 5, description: "recent attempts per runtime (max 50)" },
        only_failing: { type: "boolean", description: "only runtimes with failures, and only their failed attempts" },
      },
    },
    async run(ctx) {
      const rid = str(ctx.args.runtime_id);
      if (rid && !UUID_RE.test(rid)) return { ok: false, error: "invalid_arguments", message: "runtime_id must be a uuid" };
      const { data, error } = await ctx.serviceSb.rpc("dispatch_health", {
        p_runtime_id: rid || null,
        p_since_hours: ctx.args.since_hours != null ? Number(ctx.args.since_hours) : 24,
        p_limit_per_runtime: ctx.args.limit_per_runtime != null ? Number(ctx.args.limit_per_runtime) : 5,
        p_only_failing: ctx.args.only_failing === true,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },

  cron_status: {
    scopes: ["work:read"],
    description:
      "T####### #9: pg_cron jobs with schedule, active, last run status/message and runs/failures in the window " +
      "(since_hours default 24, max 168), failing jobs first, plus a pg_net (net._http_response) summary with the " +
      "last 10 failed/timed-out responses. Never returns a job's command text; messages are redacted. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        jobname_like: { type: "string", description: "ILIKE pattern, e.g. 'ops-%'" },
        only_failing: { type: "boolean" },
        since_hours: { type: "integer", default: 24 },
      },
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("cron_status", {
        p_jobname_like: str(ctx.args.jobname_like) || null,
        p_only_failing: ctx.args.only_failing === true,
        p_since_hours: ctx.args.since_hours != null ? Number(ctx.args.since_hours) : 24,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
