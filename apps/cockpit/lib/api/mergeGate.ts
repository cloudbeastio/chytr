import type { SupabaseClient } from "@supabase/supabase-js";

/** Same alias `lib/cbmain.ts` uses — keeps every caller passing `auth.sb` type-compatible. */
type Sb = SupabaseClient;

export type MergeGatePrStatus = {
  repo: string;
  number: number;
  merged: boolean;
  ready: boolean;
  reason?: string;
  detail?: string;
  state?: string;
  draft?: boolean;
  /** T#######: closed without merging — ignored when closing the task. */
  skipped?: boolean;
  checks?: Array<{ name: string; status: string; conclusion: string | null }>;
};

/** T#######: `qa` replaced `verify` and runs BEFORE `review`. `verify` stays accepted so a
 * Cockpit deploy that lands before the edge function still renders an old response. */
export type ReviewGateRole = "qa" | "review" | "verify";
export type ReviewGatePending = ReviewGateRole | "pr_check" | "review_loop";

export type MergeGateResult = {
  ok: boolean;
  reason?: string;
  already_closed?: boolean;
  blocking?: Array<{ repo: string; number: number; reason?: string; detail?: string }>;
  merged?: Array<{ repo: string; number: number }>;
  task?: Record<string, unknown>;
  prs?: MergeGatePrStatus[];
  /** T#######: on `reason: "review_pending"`, what has not passed yet:
   * a named role ("qa"/"review"), the PR-check gate ("pr_check",
   * Build + Reviewer + Tester at the current head), or — fail closed — the task
   * has no review loop at all and has an unmerged PR to merge
   * ("review_loop"). `required` = named roles. */
  pending?: ReviewGatePending[];
  required?: ReviewGateRole[];
  pr_gate_reason?: string | null;
  /** "review_gate_unavailable" when the named-role lookup errored (fail closed). */
  review_gate_reason?: string | null;
  /** `context` action: the same review-gate decision merge_and_close applies. */
  review_gate?: {
    blocked: boolean;
    required: ReviewGateRole[];
    pending?: ReviewGatePending[];
    pr_gate_reason?: string;
    review_gate_reason?: string;
  };
  error?: string;
  /** Free-text detail (T#######), or — T####### — close_preflight_failed /
   * close_flip_failed carry the DB refusal here. */
  detail?: unknown;
  /** T#######: set when the task is a pr-check-gate step subtask (never merges). */
  gate_role?: string | null;
  merges_skipped?: boolean;
  /** T#######: linked PRs that were closed without merging and were ignored.
   * On `reason: "no_merged_pr"` these are ALL of the task's linked PRs. */
  skipped?: Array<{ repo: string; number: number; reason?: string }>;
  /** `context` action: every linked PR is closed-unmerged (merge_and_close would refuse). */
  no_merged_pr?: boolean;
};

/**
 * Calls the `task-close-gate` Edge Function (T#######) — the single
 * chokepoint that checks/merges every GitHub PR linked to a task before it
 * may reach `done`. Every Cockpit route that flips a task to done, or
 * resolves a `task_close_ack`, MUST go through this — never a raw status
 * update or a raw approvals UPDATE.
 *
 * `action: "context"` is read-only (never merges — safe to poll for PR/CI
 * status). `action: "merge_and_close"` merges every ready PR then flips the
 * task to done via `task_close_after_merge_gate`, or refuses with a
 * `blocking` reason (the task stays wherever it was).
 *
 * No `actor` is ever sent (H3): the edge function derives the audit actor from the
 * verified session JWT, so there is nothing for a client to forge.
 *
 * Same call shape as the `github-repo-status` / `pull-requests` POST route:
 * session JWT via `auth.sb.auth.getSession()`, posted to the Edge function
 * with `Authorization: Bearer <token>` + `apikey: <anon>`.
 */
export async function callTaskCloseGate(
  sb: Sb,
  action: "context" | "merge_and_close",
  taskId: string,
  opts?: { respectCloseGate?: boolean },
): Promise<MergeGateResult> {
  const {
    data: { session },
  } = await sb.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error("no session");

  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  if (!base) throw new Error("NEXT_PUBLIC_SUPABASE_URL missing");

  const res = await fetch(`${base}/functions/v1/task-close-gate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      apikey: anon,
    },
    body: JSON.stringify({
      action,
      task_id: taskId,
      respect_close_gate: opts?.respectCloseGate,
    }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { error: text.slice(0, 300) };
  }
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as MergeGateResult;
  // Non-2xx is NOT necessarily a thrown error here — a 409 "blocked" response
  // is a meaningful result the caller must branch on (task stays open), not
  // an exception. Only a genuinely malformed/network-level failure throws —
  // recognized by the body carrying no `ok` field at all.
  if (!res.ok && body.ok === undefined) {
    throw new Error(body.error || `task-close-gate ${res.status}`);
  }
  return { ...body, ok: body.ok ?? false };
}

/**
 * T#######: what would still stop a close after the owner skips QA and review, read
 * from a `context` result. Null: nothing. The override skips the named roles only.
 */
export function overrideRefusal(ctx: MergeGateResult): MergeGateResult | null {
  if (!ctx.ok) return ctx;
  const prs = ctx.prs ?? [];
  if (ctx.no_merged_pr) return { ok: false, reason: "no_merged_pr", skipped: prs };
  const blocking = prs.filter((p) => !p.merged && !p.ready && !p.skipped);
  if (blocking.length) return { ok: false, reason: "prs_not_ready", blocking };
  const gate = ctx.review_gate;
  const pending = (gate?.pending ?? []).filter((p) => p !== "qa" && p !== "verify" && p !== "review");
  if (gate?.blocked && pending.length) {
    return { ok: false, reason: "review_pending", pending, pr_gate_reason: gate.pr_gate_reason ?? null };
  }
  return null;
}

/** Human-readable summary of a blocked merge-gate result, for jsonErr(...). */
export function describeMergeGateBlock(result: MergeGateResult): string {
  if (result.reason === "close_gated") {
    return "task is close-gated (human_approval_to_close) — a person must close it";
  }
  if (result.reason === "close_preflight_failed") {
    // T#######: the DB refused the close in a dry run, so NO PR was merged.
    const why = typeof result.detail === "string" ? result.detail : "close refused";
    const gate = result.gate_role ? ` (pr-check-gate '${result.gate_role}' step — closes via its role runtime)` : "";
    return `close refused, nothing merged: ${why}${gate}`;
  }
  if (result.reason === "no_merged_pr") {
    // T#######: every linked PR was closed without merging — nothing shipped, nothing merged.
    const names = (result.skipped ?? []).map((p) => `${p.repo}#${p.number}`).join(", ");
    return `no_merged_pr — every linked PR was closed without merging${names ? ` (${names})` : ""}, so nothing shipped and the task was not closed. Link the PR that carries the work, or reject the card / cancel the task`;
  }
  if (result.reason === "review_pending") {
    const unavailable = result.review_gate_reason ? ` (${result.review_gate_reason})` : "";
    const who = (result.pending ?? [])
      .map((r) => {
        if (r === "qa" || r === "verify") return `QA${unavailable}`;
        if (r === "review") return `the reviewer${unavailable}`;
        if (r === "pr_check") {
          return `the PR check gate (Build + Reviewer + Tester${result.pr_gate_reason ? `: ${result.pr_gate_reason}` : ""})`;
        }
        return "a QA runtime/reviewer or PR check gate (none is set on this gated task, and it has an unmerged PR to merge)";
      })
      .join(" and ");
    return `review_pending — ${who || "QA/the reviewer"} has not passed this task yet; nothing was merged`;
  }
  if (result.blocking?.length) {
    return result.blocking
      .map((b) => `${b.repo}#${b.number}: ${b.reason || "not ready"}${b.detail ? ` (${b.detail})` : ""}`)
      .join("; ");
  }
  return result.reason || result.error || "merge gate refused";
}
