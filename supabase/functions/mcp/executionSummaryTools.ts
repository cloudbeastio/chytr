/**
 * T####### — MCP read path for the shared execution summary (task_execution_detail RPC).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { resolveTaskId } from "./taskDependencyTools.ts";

export type ExecutionSummaryToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  actorRuntimeId?: string | null;
  actorSource?: string | null;
};

export type ExecutionSummaryToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run(ctx: ExecutionSummaryToolCtx): Promise<unknown>;
};

export const EXECUTION_SUMMARY_TOOLS: Record<string, ExecutionSummaryToolDef> = {
  task_execution_summary: {
    scopes: ["tasks:read"],
    description:
      "Shared execution summary for one task (T#######): origin, start_authority, stage, lease, " +
      "blockers, next_actor, permitted_actions, and detail fields (attempts, scope revisions, final_review). " +
      "Same JSON as Cockpit drawer / goose_task_context.execution.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "Task uuid or short_id." },
        allowed_domains: {
          type: "array",
          items: { type: "string" },
          description: "Optional domain wall (host domain set). Omit for no wall.",
        },
      },
      required: ["task_id"],
    },
    async run(ctx) {
      const taskId = await resolveTaskId(ctx, ctx.args.task_id, "task_id");
      const viewer = ctx.authUserId ?? ctx.patOwnerUserId;
      const domains = Array.isArray(ctx.args.allowed_domains)
        ? (ctx.args.allowed_domains as unknown[]).filter((d): d is string => typeof d === "string")
        : null;
      const { data, error } = await ctx.serviceSb.rpc("task_execution_detail", {
        p_task_id: taskId,
        p_viewer: viewer,
        p_allowed_domains: domains,
      });
      if (error) throw error;
      return { ok: true, ...(data as Record<string, unknown>) };
    },
  },
};