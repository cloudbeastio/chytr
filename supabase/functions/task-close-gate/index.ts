/**
 * task-close-gate — the single chokepoint for closing a task with linked
 * GitHub PRs (T#######).
 *
 * POST { action: "context",         task_id: string }
 * POST { action: "merge_and_close", task_id: string, actor?: string, respect_close_gate?: boolean }
 *
 * `context` is read-only: it reports the task's own close-gate flag plus the
 * live merge-readiness of every PR linked to it (`public.task_prs_v`), and
 * never merges anything.
 *
 * `merge_and_close` is the chokepoint itself: no task may reach `done` with
 * an unmerged or CI-red linked PR. It re-evaluates every linked PR, refuses
 * (409) if any is not already merged and not ready, otherwise merges every
 * outstanding one (via the shared `mergeIfReady` — open + mergeable + every
 * check green, MERGE COMMIT, never squash — see
 * `../_shared/githubMergeGate.ts`), and only then calls
 * `task_close_after_merge_gate` to flip the task. `respect_close_gate`
 * defaults to true (honoring the task's own `human_approval_to_close` flag,
 * (internal spec) "Routine PR merge policy" / T#######); callers on an already
 * human-approved path (the operator's own Approvals/Board click) pass
 * `respect_close_gate: false` explicitly — the operator's action IS the
 * authorization, same shape `task_complete` already uses for gated tasks.
 *
 * T#######: that authorization covers the CLOSE, not review. A gated task is
 * refused 409 `review_pending` (`./reviewGate.ts`), whatever
 * `respect_close_gate` says, unless every named reviewer/verifier has passed
 * AND its PR-check gate (T#######, Build + Reviewer + Tester) is ok at the PR's
 * current head SHA. It fails closed: an unavailable gate evaluation, a failed
 * `task_review_gate_passed` lookup on a task with named roles, or a gated
 * task with neither a named role nor a PR-check gate that has an unmerged
 * linked PR to merge, stays blocked.
 * Checked after the read-only PR evaluation and before anything is merged.
 *
 * T####### (merge aea849fb): `merge_and_close` now calls
 * `task_close_preflight` BEFORE touching GitHub — the DB dry-runs the exact
 * close flip and a flip that would fail merges nothing (409
 * `close_preflight_failed`). A pr-check-gate step subtask never merges any
 * PR: its PR bindings point at the parent's PR. Ordering contract
 * (preflight -> gate-subtask skip -> evaluate -> review gate -> merge -> flip):
 * `../_shared/taskCloseOrder.ts`.
 *
 * T#######: a linked PR that was closed WITHOUT merging (an abandoned attempt)
 * is skipped — never merged, never blocking, not shown to the review gate.
 * When every linked PR is closed-unmerged nothing shipped: 409 `no_merged_pr`,
 * nothing merged, nothing flipped. `context` reports skipped PRs with
 * `skipped: true`.
 *
 * Auth: valid FIRST-PARTY user JWT REQUIRED for every action — this is a
 * Cockpit-only interactive endpoint, no cron path and no service-role caller
 * (the only callers are the four Cockpit routes behind
 * apps/cockpit/lib/api/mergeGate.ts; MCP task_request_close uses
 * ../_shared/githubMergeGate.ts in-process and never reaches this function).
 *   - An OAuth-client token (MCP connector; carries a `client_id` claim) is
 *     refused 403 — it is not a Cockpit session (../_shared/userAuth.ts).
 *   - `merge_and_close` additionally requires the caller to be a workspace
 *     owner/admin (`public.is_admin_for`), fail closed, 403 `admin_required`.
 *     Without that, any signed-up user could pass `respect_close_gate:false`
 *     and merge PRs with the repo's GitHub credentials.
 *   - `context` (read-only) is allowed for an admin, or for a user who can see
 *     the task under their own RLS.
 *   - The audit actor is derived from the verified user id; a client-supplied
 *     `actor` string is ignored.
 * Deploy: --no-verify-jwt (same as github-repo-status; this function verifies
 * the JWT itself).
 */

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { isClosedUnmerged, type PreflightResult, runMergeThenClose } from "../_shared/taskCloseOrder.ts";
import {
  bearerFromHeader,
  isOAuthClientToken,
  OAUTH_CLIENT_TOKEN_REJECTED,
  userIsAdmin,
} from "../_shared/userAuth.ts";
import {
  evaluateReadiness,
  mergeIfReady,
  parsePrUrl,
  notifyTaskPrBlocked,
  type CheckRunSummary,
} from "../_shared/githubMergeGate.ts";
import {
  asPrCheckGate,
  describePending,
  reviewGateDecision,
  type PrCheckGate,
  type ReviewGateDecision,
} from "./reviewGate.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

type TaskRow = {
  id: string;
  short_id: string | null;
  status: string | null;
  human_approval_to_close: boolean | null;
  reviewer_id: string | null;
  verifier_id: string | null;
  metadata: Record<string, unknown> | null;
};

/** T#######: the PR head SHA the PR-check gate is evaluated against — the PR
 * `task_pr_gate_context` resolves for the task (the same one the check agents
 * record their SHA on), else the first linked PR. Re-reads GitHub when the
 * evaluated row has no SHA (cached-merged rows skip the live call). */
async function gateHeadSha(svc: SupabaseClient, taskId: string, evaluated: PrEval[]): Promise<string | null> {
  let target: { repo: string; number: number } | null = null;
  const { data: ctxRow, error: ctxErr } = await svc.rpc("task_pr_gate_context", { p_task_id: taskId });
  if (ctxErr) {
    console.error(JSON.stringify({ evt: "task_close_gate_pr_context_error", task_id: taskId, error: ctxErr.message }));
  }
  const prUrl = String((ctxRow as { pr_url?: string | null } | null)?.pr_url ?? "").trim();
  const parsed = prUrl ? parsePrUrl(prUrl) : null;
  if (parsed) target = { repo: parsed.repo, number: parsed.number };
  else if (evaluated[0]) target = { repo: evaluated[0].repo, number: evaluated[0].number };
  if (!target) return null;
  const hit = evaluated.find(
    (p) => p.repo.toLowerCase() === target!.repo.toLowerCase() && p.number === target!.number,
  );
  if (hit?.headSha) return hit.headSha;
  const readiness = await evaluateReadiness(target.repo, target.number);
  return readiness.headSha ?? null;
}

/** T#######: decide the review gate for a task. Ungated tasks are never
 * blocked here. For a gated task: ask the DB (`task_review_gate_passed`,
 * T#######) about the named roles — an RPC error leaves `dbPassed` null,
 * which blocks every named role (`review_gate_unavailable`; never a fallback
 * to `metadata.review_passes`, which agents can write) — and evaluate the
 * PR-check gate (`task_pr_gate_evaluate`, T#######; read-only) at the PR's
 * current head SHA. An evaluation error leaves `prGate` null, which blocks
 * (fail closed). The no-review-loop block applies only when a linked PR is
 * still unmerged (`hasUnmergedPr`) — a task with nothing to merge is a plain
 * close. */
async function checkReviewGate(
  svc: SupabaseClient,
  task: TaskRow,
  evaluated: PrEval[],
): Promise<ReviewGateDecision> {
  if (!task.human_approval_to_close) return reviewGateDecision(task, null, null);

  let dbPassed: boolean | null = null;
  if (task.reviewer_id || task.verifier_id) {
    const { data, error } = await svc.rpc("task_review_gate_passed", { p_task_id: task.id });
    if (error) {
      console.error(JSON.stringify({ evt: "task_close_gate_review_rpc_error", task_id: task.id, error: error.message }));
    } else {
      dbPassed = data === true;
    }
  }

  let prGate: PrCheckGate | null = null;
  try {
    const headSha = await gateHeadSha(svc, task.id, evaluated);
    const { data, error } = await svc.rpc("task_pr_gate_evaluate", {
      p_task_id: task.id,
      p_current_head_sha: headSha,
      p_check_sha: true,
    });
    if (error) {
      console.error(JSON.stringify({ evt: "task_close_gate_pr_gate_rpc_error", task_id: task.id, error: error.message }));
    } else {
      prGate = asPrCheckGate(data);
    }
  } catch (e) {
    console.error(JSON.stringify({ evt: "task_close_gate_pr_gate_error", task_id: task.id, error: String(e) }));
  }

  const hasUnmergedPr = evaluated.some((p) => !p.merged);
  return reviewGateDecision(task, dbPassed, prGate, { hasUnmergedPr });
}

type TaskPrLinkRow = {
  repo_full_name: string;
  pr_number: number;
  pr_state: string | null;
};

type PrEval = {
  repo: string;
  number: number;
  merged: boolean;
  ready: boolean;
  reason?: string;
  detail?: string;
  state?: string;
  draft?: boolean;
  headSha?: string | null;
  checks: CheckRunSummary[];
  /** T#######: closed without merging — ignored for close readiness. */
  skipped?: boolean;
};

/** Dedupe task_prs_v rows by (repo_full_name, pr_number) — a task can have
 * more than one work-item/task binding to the SAME pr. */
function dedupePrLinks(rows: TaskPrLinkRow[]): TaskPrLinkRow[] {
  const byKey = new Map<string, TaskPrLinkRow>();
  for (const row of rows) {
    const key = `${row.repo_full_name}#${row.pr_number}`;
    if (!byKey.has(key)) byKey.set(key, row);
  }
  return [...byKey.values()];
}

/** Cached-merged PRs skip the live GitHub call; everything else is
 * re-evaluated against GitHub right now — the whole point of a chokepoint
 * is not trusting a stale cache to decide whether a task can close.
 * T#######: a PR GitHub reports as closed and not merged is marked `skipped`
 * (decided from the LIVE state, never the cache — a closed PR can be reopened). */
async function evaluatePrLinks(links: TaskPrLinkRow[]): Promise<PrEval[]> {
  const out: PrEval[] = [];
  for (const link of links) {
    if (link.pr_state === "merged") {
      out.push({
        repo: link.repo_full_name,
        number: link.pr_number,
        merged: true,
        ready: true,
        state: "merged",
        checks: [],
      });
      continue;
    }
    const readiness = await evaluateReadiness(link.repo_full_name, link.pr_number);
    out.push({
      repo: link.repo_full_name,
      number: link.pr_number,
      merged: readiness.merged,
      ready: readiness.ready,
      reason: readiness.reason,
      detail: readiness.detail,
      state: readiness.state,
      draft: readiness.draft,
      headSha: readiness.headSha ?? null,
      checks: readiness.checks,
      skipped: isClosedUnmerged(readiness),
    });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";

  if (!SUPABASE_URL || !SERVICE_ROLE) {
    return json({ error: "missing_env" }, 500);
  }

  let body: { action?: string; task_id?: string; actor?: string; respect_close_gate?: boolean };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const action = (body.action ?? "").trim();
  if (action !== "context" && action !== "merge_and_close") {
    return json({ error: "unsupported_action" }, 400);
  }

  const taskId = typeof body.task_id === "string" ? body.task_id.trim() : "";
  if (!taskId) {
    return json({ error: "task_id required" }, 400);
  }

  const respectCloseGate = body.respect_close_gate !== false;

  // Auth: ALWAYS require a valid user JWT — no cron/no-header path here,
  // unlike github-repo-status's reconcile action.
  const userToken = bearerFromHeader(req.headers.get("authorization"));
  if (!userToken) {
    return json({ error: "unauthorized" }, 401);
  }
  if (!ANON_KEY) return json({ error: "missing_anon_key" }, 500);

  const anon = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await anon.auth.getUser(userToken);
  if (userErr || !userData?.user?.id) {
    return json({ error: "unauthorized" }, 401);
  }
  const actorUserId = userData.user.id;
  // H8: an OAuth-client (MCP connector) token is a valid user JWT but NOT a
  // Cockpit session — its read-only floor is only enforced inside `mcp`.
  if (isOAuthClientToken(userToken)) {
    console.log(JSON.stringify({
      evt: "task_close_gate",
      action,
      task_id: taskId,
      actor: actorUserId,
      result: "denied_oauth_client_token",
    }));
    return json(OAUTH_CLIENT_TOKEN_REJECTED, 403);
  }
  // Audit actor: derived from the VERIFIED user id only. `body.actor` is
  // client-supplied and is deliberately never used.
  const auditActor = `cockpit:task-close-gate:${actorUserId}`;

  const svc: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // H3: authorization. Fail closed.
  const callerIsAdmin = await userIsAdmin(svc, actorUserId);
  if (!callerIsAdmin) {
    let allowed = false;
    if (action === "context") {
      // Read-only: allowed when the caller can see this task under their own RLS.
      try {
        const asUser = createClient(SUPABASE_URL, ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { Authorization: `Bearer ${userToken}` } },
        });
        const { data: visible, error: visErr } = await asUser
          .from("tasks")
          .select("id")
          .eq("id", taskId)
          .maybeSingle();
        allowed = !visErr && !!visible;
      } catch {
        allowed = false;
      }
    }
    if (!allowed) {
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result: "denied_not_admin",
      }));
      return json({ error: "admin_required" }, 403);
    }
  }

  try {
    // 1. Load the task.
    const { data: taskRow, error: taskErr } = await svc
      .from("tasks")
      .select("id, short_id, status, human_approval_to_close, reviewer_id, verifier_id, metadata")
      .eq("id", taskId)
      .maybeSingle();
    if (taskErr) throw new Error(`task_load_failed:${taskErr.message}`);
    if (!taskRow) {
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result: "not_found",
      }));
      return json({ error: "task_not_found" }, 404);
    }
    const task = taskRow as TaskRow;

    // 2. Resolve + dedupe linked PRs via the service client (bypasses the
    // security_invoker/RLS issue that forces `authenticated` callers through
    // task_prs_list — we query the view directly here, no new RPC).
    const { data: prLinkRows, error: linksErr } = await svc
      .from("task_prs_v")
      .select("repo_full_name, pr_number, pr_state")
      .eq("task_id", taskId);
    if (linksErr) throw new Error(`task_prs_load_failed:${linksErr.message}`);
    const links = dedupePrLinks(
      ((prLinkRows ?? []) as TaskPrLinkRow[]).filter(
        (r) => r.repo_full_name && Number.isFinite(r.pr_number),
      ),
    );

    // ---- action: context (read-only, never merges) ------------------------
    if (action === "context") {
      const linked = await evaluatePrLinks(links);
      // T#######: closed-unmerged PRs are not part of the close (same rule as merge_and_close).
      const evaluated = linked.filter((p) => !p.skipped);
      const reviewGate = await checkReviewGate(svc, task, evaluated);
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result: "ok",
      }));
      return json({
        ok: true,
        task: {
          id: task.id,
          short_id: task.short_id,
          status: task.status,
          human_approval_to_close: task.human_approval_to_close,
        },
        review_gate: reviewGate,
        // Every linked PR is closed-unmerged: merge_and_close would refuse with no_merged_pr.
        no_merged_pr: linked.length > 0 && evaluated.length === 0,
        prs: linked.map((p) => ({
          repo: p.repo,
          number: p.number,
          merged: p.merged,
          ready: p.ready,
          reason: p.reason,
          detail: p.detail,
          state: p.state,
          draft: p.draft,
          checks: p.checks,
          skipped: p.skipped === true,
        })),
      });
    }

    // ---- action: merge_and_close -------------------------------------------
    if (task.status === "done" || task.status === "cancelled") {
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result: "already_closed",
      }));
      return json({ ok: true, already_closed: true, task });
    }

    if (respectCloseGate && task.human_approval_to_close) {
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result: "blocked",
      }));
      return json({ ok: false, reason: "close_gated" }, 409);
    }

    // T#######: preflight -> (gate subtask: never merge) -> evaluate -> review gate
    // (T#######) -> merge -> flip. Ordering lives in ../_shared/taskCloseOrder.ts;
    // nothing merges until the DB has dry-run the exact close flip and said it would
    // commit, AND the review gate has passed.
    const logResult = (result: string, extra: Record<string, unknown> = {}) =>
      console.log(JSON.stringify({
        evt: "task_close_gate",
        action,
        task_id: taskId,
        actor: actorUserId,
        result,
        ...extra,
      }));

    const outcome = await runMergeThenClose<PrEval, ReviewGateDecision>({
      preflight: async () => {
        const { data, error } = await svc.rpc("task_close_preflight", { p_task_id: taskId });
        if (error) return { ok: false, reason: "preflight_rpc_failed", detail: error.message };
        return (data ?? { ok: false, reason: "preflight_empty" }) as PreflightResult;
      },
      // Read-only: live merge-readiness (and head SHA) of every linked PR.
      evaluate: () => evaluatePrLinks(links),
      // T#######: review gates the MERGE, not just the card. NOT bypassed by
      // respect_close_gate:false — the operator's approve click authorizes the close of
      // a task whose reviewer/verifier and PR-check gate have passed, never one
      // that hasn't. Fails closed (see ./reviewGate.ts).
      reviewGate: (evaluated) => checkReviewGate(svc, task, evaluated),
      merge: async (p) => {
        const m = await mergeIfReady(p.repo, p.number);
        return m.merged
          ? { merged: true }
          : { merged: false, reason: m.reason, detail: "detail" in m ? m.detail : undefined };
      },
      flip: async () => {
        const { data, error } = await svc.rpc("task_close_after_merge_gate", {
          p_task_id: taskId,
          p_actor: auditActor,
        });
        if (error) return { ok: false, reason: "rpc_error", detail: error.message };
        const r = data as { ok?: boolean; reason?: string; detail?: unknown } | null;
        return { ok: !!r?.ok, reason: r?.reason, detail: r?.detail };
      },
    });

    if (outcome.kind === "already_closed") {
      logResult("already_closed");
      return json({ ok: true, already_closed: true, task });
    }
    if (outcome.kind === "preflight_failed") {
      logResult("blocked", { reason: "close_preflight_failed", gate_role: outcome.gate_role ?? null });
      return json({
        ok: false,
        reason: "close_preflight_failed",
        detail: outcome.detail ?? outcome.reason,
        gate_role: outcome.gate_role ?? null,
        merged: [],
      }, 409);
    }
    if (outcome.kind === "review_pending") {
      const reviewGate = outcome.decision;
      if (!reviewGate || !reviewGate.blocked) {
        // The gate evaluation itself threw — fail closed, nothing merged.
        logResult("review_pending", { review_gate_reason: "review_gate_unavailable", error: outcome.error ?? null });
        return json({
          ok: false,
          reason: "review_pending",
          pending: [],
          required: [],
          pr_gate: null,
          pr_gate_reason: null,
          review_gate_reason: "review_gate_unavailable",
          detail: `${task.short_id ?? taskId} review gate could not be evaluated (${outcome.error ?? "error"}); nothing was merged`,
        }, 409);
      }
      logResult("review_pending", {
        pending: reviewGate.pending,
        pr_gate_reason: reviewGate.pr_gate_reason ?? null,
        review_gate_reason: reviewGate.review_gate_reason ?? null,
      });
      return json({
        ok: false,
        reason: "review_pending",
        pending: reviewGate.pending,
        required: reviewGate.required,
        pr_gate: reviewGate.pr_gate ?? null,
        pr_gate_reason: reviewGate.pr_gate_reason ?? null,
        review_gate_reason: reviewGate.review_gate_reason ?? null,
        detail: `${task.short_id ?? taskId} needs ${describePending(reviewGate.pending, reviewGate.pr_gate_reason, reviewGate.review_gate_reason)} to pass before its PR(s) can merge`,
      }, 409);
    }
    if (outcome.kind === "no_merged_pr") {
      // T#######: every linked PR was closed without merging, so no code shipped.
      // Never close as if it had — nothing was merged, the task stays where it is.
      const names = outcome.skipped.map((p) => `${p.repo}#${p.number}`).join(", ");
      logResult("blocked", { reason: "no_merged_pr", skipped: names });
      return json({
        ok: false,
        reason: "no_merged_pr",
        detail: `${task.short_id ?? taskId}: every linked PR was closed without merging (${names}), so nothing shipped. ` +
          "Link the PR that carries the work, or reject the card / cancel the task if the work was dropped.",
        skipped: outcome.skipped.map((p) => ({ repo: p.repo, number: p.number, reason: "closed_unmerged" })),
        merged: [],
      }, 409);
    }
    if (outcome.kind === "prs_not_ready") {
      logResult("blocked");
      // T#######: this endpoint is also reachable from a non-interactive
      // caller (e.g. task_pr_autoclose_sweep-adjacent tooling) as well as
      // the operator's own Board/Approvals click — write the callout unconditionally
      // for the first blocking PR; notifyTaskPrBlocked itself skips transient
      // reasons and dedupes, so an interactive click that the operator already sees
      // inline never produces more than one extra, deduped row.
      const first = outcome.blocking[0]!;
      await notifyTaskPrBlocked(svc, {
        taskId,
        reason: first.reason ?? "not_ready",
        repo: first.repo,
        prNumber: first.number,
        detail: first.detail,
        actor: auditActor,
      });
      return json({
        ok: false,
        reason: "prs_not_ready",
        blocking: outcome.blocking.map((p) => ({
          repo: p.repo,
          number: p.number,
          reason: p.reason,
          detail: p.detail,
        })),
      }, 409);
    }
    if (outcome.kind === "merge_failed") {
      // Stops on the first failure — any PR merged earlier in the loop stays
      // merged on GitHub; a retry sees it pre-merged (task_prs_v pr_state='merged').
      logResult("blocked");
      await notifyTaskPrBlocked(svc, {
        taskId,
        reason: outcome.reason ?? "merge_failed",
        repo: outcome.pr.repo,
        prNumber: outcome.pr.number,
        detail: outcome.detail,
        actor: auditActor,
      });
      return json({
        ok: false,
        reason: "merge_failed",
        blocking: [{ repo: outcome.pr.repo, number: outcome.pr.number, reason: outcome.reason, detail: outcome.detail }],
      }, 409);
    }
    if (outcome.kind === "flip_failed") {
      const mergedRefs = outcome.merged.map((p) => ({ repo: p.repo, number: p.number }));
      // Preflight passed, so a failure here is a race. If anything merged, say so loudly.
      const reason = mergedRefs.length > 0 ? "close_flip_failed_after_merge" : "close_flip_failed";
      logResult("error", { reason, merged: mergedRefs });
      return json({
        ok: false,
        reason,
        detail: typeof outcome.detail === "string" ? outcome.detail : outcome.reason,
        merged: mergedRefs,
      }, 500);
    }
    const merged = outcome.merged.map((p) => ({ repo: p.repo, number: p.number }));

    const { data: freshTask, error: freshErr } = await svc
      .from("tasks")
      .select("*")
      .eq("id", taskId)
      .maybeSingle();
    if (freshErr) throw new Error(`task_reload_failed:${freshErr.message}`);

    console.log(JSON.stringify({
      evt: "task_close_gate",
      action,
      task_id: taskId,
      actor: actorUserId,
      result: "ok",
    }));
    return json({
      ok: true,
      merged,
      merges_skipped: outcome.merges_skipped,
      // T#######: closed-unmerged PRs that were ignored.
      skipped: (outcome.skipped ?? []).map((p) => ({ repo: p.repo, number: p.number, reason: "closed_unmerged" })),
      gate_role: outcome.gate_role,
      task: freshTask,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "task_close_gate_error", action, task_id: taskId, error: msg }));
    return json({ error: msg }, 500);
  }
});
