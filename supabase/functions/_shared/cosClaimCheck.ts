/**
 * T####### §5.1 — CoS work-item claim gate for organizational MCP writes.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CosClaimCheckResult =
  | { ok: true }
  | { ok: false; error: "cos_claim_required"; message: string };

/**
 * Declared runtime must be CoS and hold a live lease on a work item for the target task
 * family (public.cos_claim_covers_task).
 */
export async function assertCosClaimForTask(
  sb: SupabaseClient,
  actorRuntimeId: string | null | undefined,
  taskId: string,
): Promise<CosClaimCheckResult> {
  if (!actorRuntimeId || !UUID_RE.test(actorRuntimeId) || !UUID_RE.test(taskId)) {
    return {
      ok: false,
      error: "cos_claim_required",
      message: "Organizational write requires a declared CoS runtime on a live work-item claim",
    };
  }

  const { data: cosId, error: cosErr } = await sb.rpc("escalation_cos_runtime_id");
  if (cosErr) throw cosErr;
  if (!cosId || String(cosId) !== actorRuntimeId) {
    return { ok: false, error: "cos_claim_required", message: "actor_runtime_id is not the CoS runtime" };
  }

  const { data: covered, error } = await sb.rpc("cos_claim_covers_task", {
    p_actor_runtime_id: actorRuntimeId,
    p_task_id: taskId,
  });
  if (error) throw error;
  if (covered === true) return { ok: true };

  return {
    ok: false,
    error: "cos_claim_required",
    message: "CoS runtime does not hold a live lease on this task family",
  };
}