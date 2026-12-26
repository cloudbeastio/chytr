/**
 * T####### / T####### — task `verifier` (nullable agent_runtime | user) on the task MCP surface.
 * Pure parse helper (unit-testable) + one existence check. The DB trigger
 * `trg_tasks_verifier_validate` is the backstop; this gives a clean tool error first.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const VERIFIER_TYPES = ["agent_runtime", "user"] as const;
export type VerifierPlan = { verifier_type: string | null; verifier_id: string | null };

/** undefined = caller did not touch the verifier; null plan = clear it. */
export function parseVerifierArgs(a: Record<string, unknown>): VerifierPlan | undefined {
  const hasObj = "verifier" in a;
  const hasPair = "verifier_type" in a || "verifier_id" in a;
  if (!hasObj && !hasPair) return undefined;
  if (hasObj && hasPair) throw new Error("pass either verifier {type,id} or verifier_type+verifier_id, not both");
  let type: unknown;
  let id: unknown;
  if (hasObj) {
    const v = a.verifier;
    if (v === null) return { verifier_type: null, verifier_id: null };
    if (typeof v !== "object" || Array.isArray(v)) throw new Error("verifier must be {type, id} or null");
    type = (v as Record<string, unknown>).type;
    id = (v as Record<string, unknown>).id;
  } else {
    type = a.verifier_type;
    id = a.verifier_id;
    if ((type === null || type === undefined || type === "") && (id === null || id === undefined || id === "")) {
      return { verifier_type: null, verifier_id: null };
    }
  }
  const t = String(type ?? "").trim();
  const i = String(id ?? "").trim();
  if (!t || !i) throw new Error("verifier type and id must be sent together (or both null to clear)");
  if (!(VERIFIER_TYPES as readonly string[]).includes(t)) throw new Error("verifier type must be agent_runtime or user");
  if (!UUID_RE.test(i)) throw new Error("verifier id must be a uuid");
  return { verifier_type: t, verifier_id: i.toLowerCase() };
}

export async function verifyVerifierExists(sb: SupabaseClient, plan: VerifierPlan | undefined): Promise<void> {
  if (!plan || !plan.verifier_id) return;
  if (plan.verifier_type === "agent_runtime") {
    // T#######: PostgREST does not expose the `ops` schema (PGRST106), so the existence
    // check goes through a public, service-role-only RPC — never sb.schema("ops").
    const { data, error } = await sb.rpc("ops_agent_runtime_exists", { p_id: plan.verifier_id });
    if (error) throw error;
    if (data !== true) throw new Error(`verifier agent runtime ${plan.verifier_id} not found`);
  } else {
    const { data, error } = await sb.auth.admin.getUserById(plan.verifier_id);
    if (error || !data?.user) throw new Error(`verifier user ${plan.verifier_id} not found`);
  }
}

// ---------------------------------------------------------------------------
// Reviewer (T#######) — same polymorphic {type,id} shape as the verifier.
// ---------------------------------------------------------------------------
export type ReviewerPlan = { reviewer_type: string | null; reviewer_id: string | null };

/** undefined = caller did not touch the reviewer; null plan = clear it. */
export function parseReviewerArgs(a: Record<string, unknown>): ReviewerPlan | undefined {
  const hasObj = "reviewer" in a;
  const hasPair = "reviewer_type" in a || "reviewer_id" in a;
  if (!hasObj && !hasPair) return undefined;
  if (hasObj && hasPair) throw new Error("pass either reviewer {type,id} or reviewer_type+reviewer_id, not both");
  let type: unknown;
  let id: unknown;
  if (hasObj) {
    const v = a.reviewer;
    if (v === null) return { reviewer_type: null, reviewer_id: null };
    if (typeof v !== "object" || Array.isArray(v)) throw new Error("reviewer must be {type, id} or null");
    type = (v as Record<string, unknown>).type;
    id = (v as Record<string, unknown>).id;
  } else {
    type = a.reviewer_type;
    id = a.reviewer_id;
    if ((type === null || type === undefined || type === "") && (id === null || id === undefined || id === "")) {
      return { reviewer_type: null, reviewer_id: null };
    }
  }
  const t = String(type ?? "").trim();
  const i = String(id ?? "").trim();
  if (!t || !i) throw new Error("reviewer type and id must be sent together (or both null to clear)");
  if (!(VERIFIER_TYPES as readonly string[]).includes(t)) throw new Error("reviewer type must be agent_runtime or user");
  if (!UUID_RE.test(i)) throw new Error("reviewer id must be a uuid");
  return { reviewer_type: t, reviewer_id: i.toLowerCase() };
}

export async function verifyReviewerExists(sb: SupabaseClient, plan: ReviewerPlan | undefined): Promise<void> {
  if (!plan || !plan.reviewer_id) return;
  if (plan.reviewer_type === "agent_runtime") {
    // T#######: same PGRST106 trap as the verifier — use the service-role-only RPC.
    const { data, error } = await sb.rpc("ops_agent_runtime_exists", { p_id: plan.reviewer_id });
    if (error) throw error;
    if (data !== true) throw new Error(`reviewer agent runtime ${plan.reviewer_id} not found`);
  } else {
    const { data, error } = await sb.auth.admin.getUserById(plan.reviewer_id);
    if (error || !data?.user) throw new Error(`reviewer user ${plan.reviewer_id} not found`);
  }
}
