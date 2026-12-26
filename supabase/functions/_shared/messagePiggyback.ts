// T####### — pure helpers for the MCP dispatcher's message piggyback. Import-free (Node 22 can
// import it directly in tests). The dispatcher calls rpc `message_piggyback` after EVERY
// successful tools/call that has a declared actor runtime and attaches the result as
// `pending_messages`. A piggyback failure must never fail the tool call.

/** Tools that never piggyback: the ack itself and the messenger host's own calls. */
export const PIGGYBACK_SKIP_TOOLS: ReadonlySet<string> = new Set([
  "message_ack",
  "messenger_claim",
  "messenger_report",
  "messenger_health_report",
]);

export function shouldPiggyback(tool: string, actorRuntimeId: string | null | undefined): boolean {
  return !!actorRuntimeId && !PIGGYBACK_SKIP_TOOLS.has(tool);
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export type PiggybackRpcArgs = {
  p_actor_runtime_id: string;
  p_work_item_id: string | null;
  p_task_ref: string | null;
};

/**
 * Build the message_piggyback RPC args from a tool call's args. Only string values are passed
 * (uuid or short_id like T####### / W####### are accepted server-side). task ref precedence:
 * `task_id`, then `task`, then a single-element `task_ids`. Multi-task calls pass no task ref.
 */
export function piggybackArgs(actorRuntimeId: string, args: Record<string, unknown> | null | undefined): PiggybackRpcArgs {
  const a = args ?? {};
  let taskRef = nonEmptyString(a.task_id) ?? nonEmptyString(a.task);
  if (!taskRef && Array.isArray(a.task_ids) && a.task_ids.length === 1) {
    taskRef = nonEmptyString(a.task_ids[0]);
  }
  return {
    p_actor_runtime_id: actorRuntimeId,
    p_work_item_id: nonEmptyString(a.work_item_id),
    p_task_ref: taskRef,
  };
}

/** Attach `pending_messages` to a plain-object result; arrays/primitives/null pass through untouched. */
export function attachPendingMessages(result: unknown, pending: unknown): unknown {
  if (pending == null || typeof pending !== "object" || Array.isArray(pending)) return result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  return { ...(result as Record<string, unknown>), pending_messages: pending };
}
