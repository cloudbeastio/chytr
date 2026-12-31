/**
 * MCP tools to manage routines (scheduled tasks) — T####### (the operator, 2026-11-04).
 * Wired into TOOLS via spread in index.ts — this file is the SoT for these tools.
 *
 * Reads (list/get) sit under the existing tasks:read grant. Every mutation
 * (create, update, disable, enable, delete) requires the dedicated, separate
 * routines:write scope. No older scope is accepted: create takes an optional
 * id and edits an existing routine, so accepting it anywhere would be an edit bypass (pat_scopes + permission set 'routines-write'). The scope
 * gate runs centrally before run(); a PAT without it never reaches these bodies.
 * Ownership is enforced a second time inside the RPCs (may_schedule). Every change
 * writes public.task_scheduled_audit (who / which PAT / before / after).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type RoutineToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  patId?: string | null;
  scopes?: string[];
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type RoutineToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: RoutineToolCtx) => Promise<unknown>;
};

export const ROUTINES_WRITE_SCOPE = "routines:write";

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function errMsg(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

/** Map an RPC failure to a stable tool error (not_authorized → forbidden, mirrors the 403 contract). */
function rpcFail(error: unknown) {
  const message = errMsg(error);
  if (/not_authorized|no_actor|context_not_authorized/i.test(message)) {
    return { ok: false, error: "forbidden", status: 403, message };
  }
  if (/not_found|not_scheduled/i.test(message)) {
    return { ok: false, error: "not_found", status: 404, message };
  }
  return { ok: false, error: "rpc_failed", message };
}

function actor(ctx: RoutineToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId ?? null;
}

const PATCH_FIELDS = [
  "title",
  "description",
  "schedule_cron",
  "priority",
  "project_id",
  "scheduled_action",
  "scheduled_workflow_template_id",
  "scheduled_context_project_id",
  "assignee_type",
  "assignee_id",
  "domain",
] as const;

/**
 * Defence in depth. The central gate in index.ts already refuses a caller without routines:write
 * (def.scopes), but each mutation re-checks here so run() is safe on its own and the behaviour is
 * testable without the Deno edge runtime. Missing/unknown scopes => forbidden (403).
 */
function hasRoutinesWrite(scopes: string[] | undefined): boolean {
  return (scopes ?? []).some((x) => x.trim().toLowerCase() === ROUTINES_WRITE_SCOPE);
}

const FORBIDDEN_SCOPE = {
  ok: false,
  error: "forbidden",
  status: 403,
  message: "requires routines:write",
};

export const ROUTINE_TOOLS: Record<string, RoutineToolDef> = {
  task_scheduled_list: {
    scopes: ["tasks:read"],
    description:
      "List routines (scheduled tasks) you may manage (project owner or admin). Optional project_id filter; soft-deleted rows hidden unless include_deleted. " +
      "Paginated (limit default 50, max 200; offset) with total + next_offset, and compact by default: metadata.field_updates " +
      "is replaced by field_updates_count (T####### #8). verbose=true returns full rows.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        include_deleted: { type: "boolean" },
        limit: { type: "integer", default: 50 },
        offset: { type: "integer", default: 0 },
        verbose: { type: "boolean", description: "true = include metadata.field_updates" },
      },
    },
    async run(ctx) {
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_list", {
        p_project_id: str(ctx.args.project_id) || null,
        p_include_deleted: ctx.args.include_deleted === true,
        p_actor_user_id: who,
        p_limit: ctx.args.limit != null ? Number(ctx.args.limit) || 50 : 50,
        p_offset: ctx.args.offset != null ? Number(ctx.args.offset) || 0 : 0,
        p_compact: ctx.args.verbose !== true,
      });
      if (error) return rpcFail(error);
      return data ?? { ok: true, items: [] };
    },
  },

  task_scheduled_get: {
    scopes: ["tasks:read"],
    description: "Get one routine (scheduled task) by uuid plus its bound ops.routines row.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
    },
    async run(ctx) {
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const task_id = str(ctx.args.task_id);
      if (!task_id) return { ok: false, error: "invalid_arguments", message: "task_id required" };
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_get", {
        p_task_id: task_id,
        p_actor_user_id: who,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },

  task_scheduled_create: {
    scopes: [ROUTINES_WRITE_SCOPE],
    description:
      "Create a routine (scheduled task; held in backlog until it is started: on a self-hosted install a person approves the card from task_schedule_propose, elsewhere task_scheduled_enable). Pass id to update an existing one in full (prefer task_scheduled_update for partial edits; logged as an update with before-state). Requires routines:write. Audited in the same transaction.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        title: { type: "string" },
        schedule_cron: { type: "string" },
        scheduled_action: { type: "string", enum: ["workflow_apply", "spawn_occurrence"] },
        id: { type: "string", description: "Existing scheduled task id for full update" },
        scheduled_workflow_template_id: { type: "string" },
        scheduled_context_project_id: { type: "string" },
        assignee_type: { type: "string" },
        assignee_id: { type: "string" },
        domain: { type: "string" },
      },
      required: ["project_id", "title", "schedule_cron", "scheduled_action"],
    },
    async run(ctx) {
      if (!hasRoutinesWrite(ctx.scopes)) return FORBIDDEN_SCOPE;
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const a = ctx.args;
      const project_id = str(a.project_id);
      const title = str(a.title);
      const schedule_cron = str(a.schedule_cron);
      const scheduled_action = str(a.scheduled_action);
      if (!project_id || !title || !schedule_cron || !scheduled_action) {
        return {
          ok: false,
          error: "invalid_arguments",
          message: "project_id, title, schedule_cron, scheduled_action required",
        };
      }
      const opt = (k: string) => (a[k] != null ? String(a[k]) : null);
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_upsert", {
        p_id: opt("id"),
        p_project_id: project_id,
        p_title: title,
        p_schedule_cron: schedule_cron,
        p_scheduled_action: scheduled_action,
        p_scheduled_workflow_template_id: opt("scheduled_workflow_template_id"),
        p_scheduled_context_project_id: opt("scheduled_context_project_id"),
        p_assignee_type: opt("assignee_type"),
        p_assignee_id: opt("assignee_id"),
        p_domain: opt("domain"),
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
      });
      if (error) return rpcFail(error);
      return data ?? { ok: true };
    },
  },

  task_scheduled_update: {
    scopes: [ROUTINES_WRITE_SCOPE],
    description:
      "Edit a routine (partial patch): title, description, schedule_cron, priority, project_id, scheduled_action, scheduled_workflow_template_id, scheduled_context_project_id, assignee_type, assignee_id, domain. A cron change on an enabled routine updates the live job; retargeting (project/template/context) auto-disables it — re-enable explicitly. Requires routines:write. Audited (before/after).",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        schedule_cron: { type: "string" },
        priority: { type: "integer" },
        project_id: { type: "string" },
        scheduled_action: { type: "string", enum: ["workflow_apply", "spawn_occurrence"] },
        scheduled_workflow_template_id: { type: "string" },
        scheduled_context_project_id: { type: "string" },
        assignee_type: { type: "string" },
        assignee_id: { type: "string" },
        domain: { type: "string" },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      if (!hasRoutinesWrite(ctx.scopes)) return FORBIDDEN_SCOPE;
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const task_id = str(ctx.args.task_id);
      if (!task_id) return { ok: false, error: "invalid_arguments", message: "task_id required" };
      const patch: Record<string, unknown> = {};
      for (const k of PATCH_FIELDS) {
        if (k in ctx.args) patch[k] = ctx.args[k];
      }
      if (Object.keys(patch).length === 0) {
        return { ok: false, error: "invalid_arguments", message: "no editable fields supplied" };
      }
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_update", {
        p_task_id: task_id,
        p_patch: patch,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },

  task_scheduled_disable: {
    scopes: [ROUTINES_WRITE_SCOPE],
    description:
      "Disable a routine: sets schedule_enabled=false and disables its ops.routines row so no further task is minted. Reversible with task_scheduled_enable. Requires routines:write. Audited.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
    },
    async run(ctx) {
      if (!hasRoutinesWrite(ctx.scopes)) return FORBIDDEN_SCOPE;
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const task_id = str(ctx.args.task_id);
      if (!task_id) return { ok: false, error: "invalid_arguments", message: "task_id required" };
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_disable", {
        p_task_id: task_id,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },

  task_scheduled_enable: {
    scopes: [ROUTINES_WRITE_SCOPE],
    description:
      "Enable a routine and bind its ops.routines row (rpc: fire, null runtime). On a self-hosted install an agent is refused: use task_schedule_propose, a person approves. Requires routines:write. Audited in the same transaction.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
    },
    async run(ctx) {
      if (!hasRoutinesWrite(ctx.scopes)) return FORBIDDEN_SCOPE;
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const task_id = str(ctx.args.task_id);
      if (!task_id) return { ok: false, error: "invalid_arguments", message: "task_id required" };
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_enable", {
        p_task_id: task_id,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
      });
      if (error) return rpcFail(error);
      return data ?? { ok: true };
    },
  },

  task_scheduled_delete: {
    scopes: [ROUTINES_WRITE_SCOPE],
    description:
      "Soft-delete a routine: disables the schedule and job, sets status=cancelled and metadata.deleted_at. Hidden from task_scheduled_list by default. Requires routines:write. Audited.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
    },
    async run(ctx) {
      if (!hasRoutinesWrite(ctx.scopes)) return FORBIDDEN_SCOPE;
      const who = actor(ctx);
      if (!who) return { ok: false, error: "auth", message: "no owner for token" };
      const task_id = str(ctx.args.task_id);
      if (!task_id) return { ok: false, error: "invalid_arguments", message: "task_id required" };
      const { data, error } = await ctx.serviceSb.rpc("task_scheduled_delete", {
        p_task_id: task_id,
        p_actor_user_id: who,
        p_token_id: ctx.patId ?? null,
      });
      if (error) return rpcFail(error);
      return data;
    },
  },
};
