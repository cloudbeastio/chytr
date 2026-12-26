/**
 * MCP tools for task reassignment + pickup (the operator, 2026-08-21).
 * Wired into TOOLS via spread in index.ts — keep this file as the SoT for these tools.
 *
 * task_reassign — hand a task to a new agent runtime/user with a MANDATORY
 *   handoff comment; gated by the dedicated tasks:reassign scope so
 *   reassignment can be granted per-runtime.
 * task_pickup — work-item-scoped claim that also returns the task's FULL
 *   comment history AND its project's comment history, and auto-acks unread
 *   handoff comments to the claimer. The desk-pickup envelope uses this
 *   instead of task_claim_work_item.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type TaskReassignToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  /** Validated actor runtime (index.ts resolveActorRuntime) — T####### / T####### F-1. */
  actorRuntimeId?: string | null;
};

export type TaskReassignToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: TaskReassignToolCtx) => Promise<unknown>;
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export const TASK_REASSIGN_TOOLS: Record<string, TaskReassignToolDef> = {
  task_reassign: {
    scopes: ["tasks:reassign"],
    description:
      "Reassign a task (ANY status) to a new agent runtime or user with a MANDATORY handoff_note (written as a handoff comment linked to the task, auto-surfaced to the new agent by task_pickup). Validates the target runtime exists and is enabled. Status rules: todo/doing/stuck/review land in todo and re-dispatch (review: the stale pending close ack is rejected) to the new runtime; backlog stays backlog (promotion is human-gated); done/cancelled are record-only reassigns (task_reopen resurrects). The hop is appended to tasks.metadata.reassignments and assignee changes land in field_history.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "public.tasks.id" },
        assignee_type: { type: "string", enum: ["user", "agent_runtime"] },
        assignee_id: {
          type: "string",
          description: "ops.agent_runtimes.id (agent_runtime) or auth.users.id (user)",
        },
        handoff_note: {
          type: "string",
          description:
            "Handoff instructions for the receiving agent — context, state, what to do next. Required.",
        },
        actor: { type: "string", description: "Who is reassigning (runtime slug / agent name)." },
        reason: { type: "string", description: "Optional short reason for the reassignment." },
      },
      required: ["task_id", "assignee_type", "assignee_id", "handoff_note"],
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("task_reassign", {
        p_task_id: str(ctx.args.task_id),
        p_assignee_type: str(ctx.args.assignee_type),
        p_assignee_id: str(ctx.args.assignee_id),
        p_handoff_note: str(ctx.args.handoff_note),
        p_actor: str(ctx.args.actor) || null,
        p_reason: str(ctx.args.reason) || null,
      });
      if (error) throw error;
      return data;
    },
  },

  task_pickup: {
    scopes: ["tasks:write", "comments:read"],
    description:
      "Claim the one task ticket a dispatched work_item references (same loud-error semantics as task_claim_work_item; any ticket kind — build, task-qa, task-review, and legacy task-fix — T#######) AND return the task's FULL comment history plus its project's FULL comment history (oldest first) in one call. Also returns desk_context: the desk scratch pad and desk memory (pinned plus the last 30 days). Unread handoff comments on the task are auto-acknowledged to the claimer. Use this — not task_claim_work_item — in the desk-pickup envelope so reassignment handoff instructions are never missed.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "ops.work_items.id — the dispatched unit's id" },
        claimed_by: { type: "string" },
        claim_nonce: {
          type: "string",
          description: "Optional one-time claim nonce from the dispatch wake (T####### P1). Redeemed for claim.secret; keep it private.",
        },
      },
      required: ["work_item_id"],
    },
    async run(ctx) {
      const nonce = str(ctx.args.claim_nonce);
      const { data, error } = await ctx.serviceSb.rpc("task_pickup", {
        p_work_item_id: str(ctx.args.work_item_id),
        // T####### F-1: the validated actor runtime is the claimant (T#######).
        p_claimed_by: ctx.actorRuntimeId || str(ctx.args.claimed_by) || null,
        ...(nonce ? { p_claim_nonce: nonce } : {}),
      });
      if (error) throw error;
      return data;
    },
  },
};
