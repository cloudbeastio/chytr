/**
 * T####### batch 2 — MCP access gaps CoS hit 11/25–27 (each forced raw SQL).
 * Wired into TOOLS via spread in index.ts — this file is the SoT for these tools.
 *
 *   #5  workflow_template_step_update — repoint a template step's assignee. Owner or admin.
 *       Audited (public.mcp_config_audit). An active template stays active: the assignee is not
 *       part of the targeting signature that demotes a retargeted template.
 *   #6  routine_upsert — partial create/update of an ops.routines INSTANT (desk-pickup) row.
 *       task_scheduled_* does not cover these: it writes cron-bound scheduled TASKS only. Scheduled
 *       routine rows are refused here so the two tools never overlap. Admin only. Audited.
 *   #10 runtime_token_health — per-runtime routine-token verdict from real dispatch outcomes (a
 *       passive probe: no request is sent, no secret is read). The 401/403 Cockpit alert is a DB
 *       trigger on ops.heartbeat_runs (20261209201000). Rotation stays the operator-only.
 *
 * #4 (no-PR submit into the review loop) is the `no_pr` arg on task_request_close
 * (taskCommentTools.ts), backed by public.task_submit_no_pr.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type Batch2Ctx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  patId?: string | null;
  scopes?: string[];
  actorRuntimeId?: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type Batch2ToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: Batch2Ctx) => Promise<unknown>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}
function optUuid(v: unknown): string | null {
  const s = str(v);
  return s ? s : null;
}
function actor(ctx: Batch2Ctx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId ?? null;
}
function hasScope(scopes: string[] | undefined, want: string): boolean {
  return (scopes ?? []).some((x) => x.trim().toLowerCase() === want);
}
function rpcFail(error: unknown) {
  const message = error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : String(error);
  return { ok: false, error: "rpc_failed", message };
}

/** Validate step_update args. Pure (unit-tested). */
export function parseStepUpdateArgs(a: Record<string, unknown>):
  | { ok: true; stepId: string | null; templateId: string | null; position: number | null; type: string | null; id: string | null; note: string | null }
  | { ok: false; error: string; message: string } {
  const stepId = str(a.step_id) || null;
  const templateId = str(a.template_id) || null;
  const position = a.position != null && a.position !== "" ? Number(a.position) : null;
  if (!stepId && !(templateId && position != null)) {
    return { ok: false, error: "invalid_arguments", message: "pass step_id, or template_id + position" };
  }
  for (const [k, v] of [["step_id", stepId], ["template_id", templateId]] as const) {
    if (v && !UUID_RE.test(v)) return { ok: false, error: "invalid_arguments", message: `${k} must be a uuid` };
  }
  if (position != null && (!Number.isInteger(position) || position < 1)) {
    return { ok: false, error: "invalid_arguments", message: "position must be an integer >= 1" };
  }
  if (!("assignee_type" in a) && !("assignee_id" in a)) {
    return { ok: false, error: "invalid_arguments", message: "assignee_type + assignee_id required (pass both null to clear)" };
  }
  const type = str(a.assignee_type).toLowerCase() || null;
  const id = str(a.assignee_id) || null;
  if ((type === null) !== (id === null)) {
    return { ok: false, error: "invalid_arguments", message: "assignee_type and assignee_id go together (both null clears)" };
  }
  if (type && type !== "agent_runtime" && type !== "user") {
    return { ok: false, error: "invalid_arguments", message: "assignee_type must be agent_runtime or user" };
  }
  if (id && !UUID_RE.test(id)) return { ok: false, error: "invalid_arguments", message: "assignee_id must be a uuid" };
  return { ok: true, stepId, templateId, position, type, id, note: str(a.note) || null };
}

/** Validate routine_upsert args. Pure (unit-tested). */
export function parseRoutineUpsertArgs(a: Record<string, unknown>):
  | { ok: true; name: string }
  | { ok: false; error: string; message: string } {
  const name = str(a.name).toLowerCase();
  if (!name) return { ok: false, error: "invalid_arguments", message: "name required" };
  if (!SLUG_RE.test(name)) return { ok: false, error: "invalid_arguments", message: "name must be a slug (a-z, 0-9, - or _)" };
  if (a.trigger_mode != null && str(a.trigger_mode).toLowerCase() !== "instant") {
    return {
      ok: false,
      error: "not_instant",
      message: "routine_upsert writes instant (desk-pickup) routines only; scheduled routines use task_scheduled_create / task_scheduled_update",
    };
  }
  if (a.schedule_cron != null && str(a.schedule_cron) !== "") {
    return { ok: false, error: "not_instant", message: "instant routines take no schedule_cron; use task_scheduled_* for cron" };
  }
  for (const k of ["primary_runtime_id", "alt_runtime_id", "project_id"]) {
    const v = str(a[k]);
    if (v && !UUID_RE.test(v)) return { ok: false, error: "invalid_arguments", message: `${k} must be a uuid` };
  }
  if (a.task_defaults != null && (typeof a.task_defaults !== "object" || Array.isArray(a.task_defaults))) {
    return { ok: false, error: "invalid_arguments", message: "task_defaults must be an object" };
  }
  for (const k of ["lease_ttl_minutes", "timeout_minutes", "max_concurrency"]) {
    if (a[k] != null && (!Number.isInteger(Number(a[k])) || Number(a[k]) < 1)) {
      return { ok: false, error: "invalid_arguments", message: `${k} must be an integer >= 1` };
    }
  }
  return { ok: true, name };
}

const intOrNull = (v: unknown) => (v != null && v !== "" ? Number(v) : null);

export const MCP_GAPS_BATCH2_TOOLS: Record<string, Batch2ToolDef> = {
  workflow_template_step_update: {
    scopes: ["workflows:write"],
    description:
      "T####### #5: repoint one workflow template step's assignee. Select the step by step_id, or template_id + position. " +
      "assignee_type agent_runtime | user with assignee_id (uuid, must exist); both null clears it. Template owner or admin. " +
      "Audited with before/after (mcp_config_audit). The assignee is not targeting, so an active template stays active. " +
      "Applies to tasks minted after the change; existing tasks keep theirs (task_reassign).",
    inputSchema: {
      type: "object",
      properties: {
        step_id: { type: "string" },
        template_id: { type: "string" },
        position: { type: "integer", minimum: 1 },
        assignee_type: { type: ["string", "null"], enum: ["agent_runtime", "user", null] },
        assignee_id: { type: ["string", "null"] },
        note: { type: "string", description: "why — stored on the audit row" },
      },
    },
    async run(ctx) {
      if (!hasScope(ctx.scopes, "workflows:write")) return { ok: false, error: "forbidden", status: 403, message: "requires workflows:write" };
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const p = parseStepUpdateArgs(ctx.args);
      if (!p.ok) return p;
      const { data, error } = await ctx.serviceSb.rpc("workflow_template_step_update", {
        p_step_id: p.stepId,
        p_template_id: p.templateId,
        p_position: p.position,
        p_assignee_type: p.type,
        p_assignee_id: p.id,
        p_note: p.note,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },

  routine_upsert: {
    scopes: ["routines:write"],
    description:
      "T####### #6: create or partially update an ops.routines INSTANT (desk-pickup) row — the dispatch binding that wakes a " +
      "runtime when a task on its desk flips to todo. Only the keys you pass change. Create needs name + command " +
      "(e.g. /desk-pickup) and lands disabled unless enabled=true. Scheduled (cron) routines are refused: use " +
      "task_scheduled_create / task_scheduled_update. Admin only. Audited with before/after (prompt length only).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "routine slug, e.g. desk-pickup-cos-grok" },
        command: { type: "string" },
        primary_runtime_id: { type: "string" },
        alt_runtime_id: { type: "string" },
        project_id: { type: "string", description: "the desk (projects.id) whose todo tasks this routine dispatches" },
        prompt: { type: "string" },
        enabled: { type: "boolean" },
        task_defaults: { type: "object" },
        lease_ttl_minutes: { type: "integer", minimum: 1 },
        timeout_minutes: { type: "integer", minimum: 1 },
        max_concurrency: { type: "integer", minimum: 1 },
        note: { type: "string", description: "why — stored on the audit row" },
      },
      required: ["name"],
    },
    async run(ctx) {
      if (!hasScope(ctx.scopes, "routines:write")) return { ok: false, error: "forbidden", status: 403, message: "requires routines:write" };
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const p = parseRoutineUpsertArgs(ctx.args);
      if (!p.ok) return p;
      const a = ctx.args;
      const { data, error } = await ctx.serviceSb.rpc("routine_upsert_instant", {
        p_name: p.name,
        p_command: str(a.command) || null,
        p_primary_runtime_id: optUuid(a.primary_runtime_id),
        p_alt_runtime_id: optUuid(a.alt_runtime_id),
        p_project_id: optUuid(a.project_id),
        p_prompt: a.prompt != null ? String(a.prompt) : null,
        p_enabled: typeof a.enabled === "boolean" ? a.enabled : null,
        p_task_defaults: a.task_defaults ?? null,
        p_lease_ttl_minutes: intOrNull(a.lease_ttl_minutes),
        p_timeout_minutes: intOrNull(a.timeout_minutes),
        p_max_concurrency: intOrNull(a.max_concurrency),
        p_note: str(a.note) || null,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },

  runtime_token_health: {
    scopes: ["work:read"],
    description:
      "T####### #10: routine-token health per agent runtime, from real ops-dispatch outcomes over since_hours (default 168, " +
      "max 720). verdict: auth_failing (last dispatch got 401/403 — token revoked or expired) | no_secret (endpoint but no " +
      "vault secret) | failing_other | no_recent_dispatch | ok, with auth_failures_since_last_ok and the open Cockpit " +
      "alert (kind runtime_auth_failed, raised automatically on a 401/403). Passive: sends nothing, never reads a secret. " +
      "Only a person can rotate a token. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        runtime_id: { type: "string", description: "ops.agent_runtimes.id; omit for every runtime" },
        since_hours: { type: "integer", default: 168 },
      },
    },
    async run(ctx) {
      const rid = str(ctx.args.runtime_id);
      if (rid && !UUID_RE.test(rid)) return { ok: false, error: "invalid_arguments", message: "runtime_id must be a uuid" };
      const { data, error } = await ctx.serviceSb.rpc("runtime_token_health", {
        p_runtime_id: rid || null,
        p_since_hours: ctx.args.since_hours != null ? Number(ctx.args.since_hours) : 168,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },
};
