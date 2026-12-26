/**
 * T####### — Capability routing + CoS claim transfer MCP tools (M11).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { assertCosClaimForTask } from "../_shared/cosClaimCheck.ts";
import { resolveTaskId } from "./taskDependencyTools.ts";

export type RoutingToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  actorRuntimeId?: string | null;
  actorSource?: string | null;
};

export type RoutingToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run(ctx: RoutingToolCtx): Promise<unknown>;
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function ownerOf(ctx: RoutingToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rpcMessageSend(
  ctx: RoutingToolCtx,
  workItemId: string,
  body: string,
): Promise<void> {
  const { error } = await ctx.serviceSb.rpc("message_send", {
    p_target_type: "work_item",
    p_target: workItemId,
    p_body: body,
    p_urgency: "normal",
    p_from_runtime_id: ctx.actorRuntimeId ?? null,
    p_from_label: null,
    p_source: {},
    p_dedupe_key: null,
    p_owner_user_id: ownerOf(ctx),
  });
  if (error) throw error;
}

export const ROUTING_TOOLS: Record<string, RoutingToolDef> = {
  capability_route_preview: {
    scopes: ["tasks:read"],
    description:
      "Preview capability routing for a project/capability key. Read-only; writes no tasks, work items, or routing decisions.",
    inputSchema: {
      type: "object",
      properties: {
        capability_key: { type: "string" },
        project_id: { type: "string" },
        task_id: { type: "string" },
        viewer_user_id: { type: "string", description: "Optional when called with service_role" },
      },
      required: ["capability_key", "project_id"],
    },
    async run(ctx) {
      const capabilityKey = str(ctx.args.capability_key);
      const projectId = str(ctx.args.project_id);
      if (!capabilityKey || !UUID_RE.test(projectId)) {
        throw new Error("capability_key and project_id (uuid) required");
      }
      const taskId = str(ctx.args.task_id);
      const viewer = str(ctx.args.viewer_user_id) || ownerOf(ctx);
      const { data, error } = await ctx.serviceSb.rpc("capability_route_preview", {
        p_capability_key: capabilityKey,
        p_project_id: projectId,
        p_task_id: taskId && UUID_RE.test(taskId) ? taskId : null,
        p_viewer: viewer && UUID_RE.test(viewer) ? viewer : null,
      });
      if (error) throw error;
      return data;
    },
  },

  task_route_apply: {
    scopes: ["tasks:write"],
    description:
      "Apply capability routing to a task (CoS runtime with live work-item claim only). Honors routing.mode off/shadow/enforce.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        capability_key: { type: "string" },
        reason: { type: "string" },
        actor_runtime_id: { type: "string" },
      },
      required: ["task_id", "capability_key", "reason", "actor_runtime_id"],
    },
    async run(ctx) {
      const actor = ctx.actorRuntimeId;
      const taskId = await resolveTaskId(ctx, ctx.args.task_id, "task_id");
      const claim = await assertCosClaimForTask(ctx.serviceSb, actor, taskId);
      if (!claim.ok) return claim;

      const capabilityKey = str(ctx.args.capability_key);
      const reason = str(ctx.args.reason);
      if (!capabilityKey || !reason) {
        throw new Error("capability_key and reason required");
      }

      const { data, error } = await ctx.serviceSb.rpc("task_route_apply", {
        p_task_id: taskId,
        p_capability_key: capabilityKey,
        p_reason: reason,
        p_actor_runtime_id: actor,
      });
      if (error) throw error;
      return data;
    },
  },

  task_transfer_claim: {
    scopes: ["tasks:write"],
    description:
      "Transfer delivery ownership for a task to another runtime or user (CoS claim required). Sends claim-transferred message to the build ticket after commit.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        to_type: { type: "string", enum: ["user", "agent_runtime"] },
        to_id: { type: "string" },
        reason: { type: "string" },
        handoff_note: { type: "string" },
        actor_runtime_id: { type: "string" },
      },
      required: ["task_id", "to_type", "to_id", "reason", "handoff_note", "actor_runtime_id"],
    },
    async run(ctx) {
      const actor = ctx.actorRuntimeId;
      const taskId = await resolveTaskId(ctx, ctx.args.task_id, "task_id");
      const claim = await assertCosClaimForTask(ctx.serviceSb, actor, taskId);
      if (!claim.ok) return claim;

      const toType = str(ctx.args.to_type);
      const toId = str(ctx.args.to_id);
      const reason = str(ctx.args.reason);
      const handoff = str(ctx.args.handoff_note);
      if (!toId || !reason || !handoff) {
        throw new Error("to_id, reason, and handoff_note required");
      }

      const { data, error } = await ctx.serviceSb.rpc("task_transfer_claim", {
        p_task_id: taskId,
        p_to_type: toType,
        p_to_id: toId,
        p_reason: reason,
        p_actor: "agent",
        p_actor_runtime_id: actor,
        p_handoff_note: handoff,
      });
      if (error) throw error;

      const result = data as Record<string, unknown>;
      if (result?.ok === false) {
        return data;
      }
      const workItemId = typeof result?.work_item_id === "string" ? result.work_item_id : null;
      if (workItemId && UUID_RE.test(workItemId)) {
        const from = result.from as { type?: string; id?: string } | undefined;
        const to = result.to as { type?: string; id?: string } | undefined;
        const body =
          `claim transferred: ${from?.type ?? "?"}:${from?.id ?? "?"} -> ${to?.type ?? "?"}:${to?.id ?? "?"} — ${handoff}`;
        await rpcMessageSend(ctx, workItemId, body);
      }
      return data;
    },
  },
};