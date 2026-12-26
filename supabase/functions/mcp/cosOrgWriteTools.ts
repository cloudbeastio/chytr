/**
 * T####### — CoS-gated organizational writes (task_scope_revise only in M12 lane).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { assertCosClaimForTask } from "../_shared/cosClaimCheck.ts";
import { resolveTaskId } from "./taskDependencyTools.ts";

export type CosOrgWriteToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  actorRuntimeId?: string | null;
  actorSource?: string | null;
};

export type CosOrgWriteToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run(ctx: CosOrgWriteToolCtx): Promise<unknown>;
};

export const COS_ORG_WRITE_TOOLS: Record<string, CosOrgWriteToolDef> = {
  task_scope_revise: {
    scopes: ["tasks:write"],
    description:
      "Append a scope revision (title/scope/acceptance_criteria) for a task. CoS runtime with a live work-item claim only (§5.1).",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        patch: {
          type: "object",
          properties: {
            title: { type: "string" },
            scope: { type: "string" },
            acceptance_criteria: { type: "array" },
          },
        },
        reason: { type: "string" },
        actor_runtime_id: { type: "string" },
      },
      required: ["task_id", "patch", "reason"],
    },
    async run(ctx) {
      const actor = ctx.actorRuntimeId;
      const taskId = await resolveTaskId(ctx, ctx.args.task_id, "task_id");
      const claim = await assertCosClaimForTask(ctx.serviceSb, actor, taskId);
      if (!claim.ok) return claim;

      const patch = ctx.args.patch && typeof ctx.args.patch === "object" && !Array.isArray(ctx.args.patch)
        ? ctx.args.patch
        : {};
      const reason = typeof ctx.args.reason === "string" ? ctx.args.reason : "";
      const { data, error } = await ctx.serviceSb.rpc("task_scope_revise", {
        p_task_id: taskId,
        p_patch: patch,
        p_reason: reason,
        p_actor_runtime_id: actor,
        p_actor_user_id: ctx.authUserId ?? ctx.patOwnerUserId,
      });
      if (error) throw error;
      return data;
    },
  },
};