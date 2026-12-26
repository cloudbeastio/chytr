import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { decideActivityQuality, decidePromotionReadiness, runGenericFlowJob } from "../_shared/decisionEngine.ts";
import {
  FLOW_KEY as PROMOTION_FLOW_KEY,
  type PromotionEvidence,
} from "../_shared/decisionPromotionReadiness.ts";
import { finishRoutineRun, getRoutineConfig, startRoutineRun } from "../_shared/routineRun.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import { errorMessage, serializeError } from "../_shared/errorSerialize.ts";

const ROUTINE_SLUG = "decision-worker";
const MAX_RETRIES = 5;

function svc(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("missing env");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { "X-Client-Info": "decision-worker" } },
  });
}

function j(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type JobMsg = {
  flow_key?: string;
  subject_kind?: string;
  subject_ref?: string;
  shadow?: boolean;
  live_quality_class?: string | null;
  classifier_run_id?: string | number;
  policy_version?: number;
  inbound?: { decision_id?: string; last_message_id?: string };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const cronAuth = await requireCronOrService(req);
  if (!cronAuth.ok) return cronAuth.res;

  const sb = svc();
  let runId: number | null = null;
  try {
    const cfg = await getRoutineConfig(sb, ROUTINE_SLUG);
    if (!cfg?.enabled) return j({ skipped: true, reason: "disabled" });
    runId = await startRoutineRun(sb, ROUTINE_SLUG);

    const { data: rows, error: re } = await sb.rpc("decision_jobs_read", {
      p_qty: cfg.max_work_units,
      p_visibility_timeout: 120,
    });
    if (re) throw re;

    const jobs = (rows ?? []) as Array<{
      msg_id: number;
      read_ct: number;
      enqueued_at: string;
      message: JobMsg;
    }>;

    let processed = 0;
    let disagreements = 0;
    let minted = 0;
    let errors = 0;

    for (const job of jobs) {
      const msg = job.message ?? {};
      const flowKey = msg.flow_key ?? "activity.quality";
      try {
        if (flowKey === PROMOTION_FLOW_KEY) {
          await processPromotionReadinessJob(sb, job, runId);
          processed++;
          continue;
        }

        // T#######: any other ENABLED flow runs on the generic path. It records a shadow
        // run and calls the flow's record hook — nothing else: no notification, no card,
        // no task. Its errors are short classes, never model output or item text.
        if (flowKey !== "activity.quality") {
          const g = await runGenericFlowJob(sb, msg, runId);
          await sb.rpc("decision_jobs_delete", { p_msg_id: job.msg_id });
          processed++;
          console.info(JSON.stringify({
            evt: "decision_generic_flow_run",
            flow_key: g.flow_key,
            run_id: g.run_id,
            answer: g.label,
            error: g.error,
            skipped: g.skipped ?? null,
          }));
          continue;
        }

        if (msg.subject_kind !== "activity" || !msg.subject_ref) {
          throw new Error("unsupported_decision_job");
        }

        const { data: act, error: ae } = await sb
          .from("activities")
          .select("id, type, summary, content, quality_class, owner_user_id")
          .eq("id", msg.subject_ref)
          .limit(1)
          .maybeSingle();
        if (ae) throw new Error(`activity_lookup_failed: ${errorMessage(ae)}`);
        if (!act) throw new Error("activity_not_found");

        const liveQc = msg.live_quality_class ?? act.quality_class ?? null;
        const result = await decideActivityQuality(
          sb,
          {
            activity_id: act.id,
            type: act.type,
            summary: act.summary ?? "",
            content_snippet: (act.content ?? "").slice(0, 4000),
            live_quality_class: liveQc,
          },
          { shadow: msg.shadow !== false, routineRunId: runId },
        );

        const shadowQc = result.answers[0]?.answer_choice ?? null;
        if (
          liveQc &&
          shadowQc &&
          String(liveQc).toLowerCase() !== String(shadowQc).toLowerCase()
        ) {
          disagreements++;
          await sb.rpc("decisions_notify_shadow_disagreement", {
            p_activity_id: act.id,
            p_live_class: String(liveQc),
            p_shadow_class: String(shadowQc),
            p_run_id: result.run_id,
            p_owner: act.owner_user_id ?? null,
          });

          const answerId = await lookupAnswerId(sb, result.run_id);
          if (answerId) {
            const { error: outErr } = await sb.rpc("decisions_outcome_insert", {
              p_answer_id: answerId,
              p_outcome_source: "shadow_disagreement",
              p_label: String(liveQc),
              p_agreed: false,
              p_evidence_ref: {
                shadow_class: shadowQc,
                classifier_run_id: msg.classifier_run_id ?? null,
              },
            });
            if (outErr) {
              console.warn(JSON.stringify({
                evt: "decisions_outcome_insert_fail",
                activity_id: act.id,
                err: errorMessage(outErr),
              }));
            }

            // T#######: give the disagreement a real, human-gated Approvals
            // card (decision_answer_id + confidence set) so approve/reject
            // actually reaches trg_decisions_outcome_from_approval and the
            // calibration loop has something to learn from. Shadow stays
            // hold-only (Gate A D2) -- this never mutates data on its own.
            const answerConfidence = result.answers[0]?.confidence ?? null;
            const { error: mintErr } = await sb.rpc("decisions_mint_activity_quality_reclass", {
              p_activity_id: act.id,
              p_live_class: String(liveQc),
              p_shadow_class: String(shadowQc),
              p_answer_id: answerId,
              p_confidence: answerConfidence,
              p_owner: act.owner_user_id ?? null,
            });
            if (mintErr) {
              console.warn(JSON.stringify({
                evt: "decisions_mint_activity_quality_reclass_fail",
                activity_id: act.id,
                err: errorMessage(mintErr),
              }));
            } else {
              minted++;
            }
          }
        }

        await sb.rpc("decision_jobs_delete", { p_msg_id: job.msg_id });
        processed++;
      } catch (e) {
        errors++;
        // supabase-js errors are plain objects: String(e) gave "[object Object]"
        // on all 339 dead letters before T#######. Serialize message + stack.
        const errMsg = errorMessage(e);
        if (job.read_ct >= MAX_RETRIES) {
          await sb.rpc("decision_jobs_dead_insert", {
            p_payload: msg as unknown as Record<string, unknown>,
            p_error: serializeError(e),
            p_read_ct: job.read_ct,
            p_enqueued_at: job.enqueued_at,
          });
          await sb.rpc("decision_jobs_delete", { p_msg_id: job.msg_id });
        }
        console.error(JSON.stringify({
          evt: "decision_worker_job_fail",
          msg_id: job.msg_id,
          read_ct: job.read_ct,
          error: errMsg,
        }));
      }
    }

    await finishRoutineRun(sb, runId, {
      status: errors && !processed ? "error" : "success",
      work_units: processed,
      summary: `${processed} decision jobs (${disagreements} shadow disagreements, ${minted} reclass proposals minted, ${errors} errors)`,
      metadataMerge: { disagreements, minted, errors },
    });

    return j({ ok: true, run_id: runId, processed, disagreements, minted, errors });
  } catch (e) {
    if (runId != null) {
      await finishRoutineRun(sb, runId, {
        status: "error",
        work_units: 0,
        error: serializeError(e),
      }).catch(() => {});
    }
    return j({ ok: false, error: errorMessage(e) }, 500);
  }
});

async function lookupAnswerId(sb: SupabaseClient, runId: string): Promise<string | null> {
  const { data, error } = await sb.rpc("decisions_answer_id_for_run", {
    p_run_id: runId,
    p_question_key: "quality_class",
  });
  if (error) {
    console.warn(JSON.stringify({ evt: "decisions_answer_id_lookup_fail", run_id: runId, err: errorMessage(error) }));
    return null;
  }
  return typeof data === "string" && data ? data : null;
}

async function processPromotionReadinessJob(
  sb: SupabaseClient,
  job: { msg_id: number; message: JobMsg },
  runId: number | null,
): Promise<void> {
  const msg = job.message ?? {};
  if (
    msg.flow_key !== PROMOTION_FLOW_KEY ||
    msg.subject_kind !== "approval" ||
    !msg.subject_ref
  ) {
    throw new Error("unsupported_decision_job");
  }

  const evidence = await loadPromotionEvidence(sb, msg.subject_ref);
  const result = await decidePromotionReadiness(sb, evidence, {
    shadow: msg.shadow !== false,
    routineRunId: runId,
  });

  await sb.rpc("decision_jobs_delete", { p_msg_id: job.msg_id });

  console.info(JSON.stringify({
    evt: "decision_pilot_shadow_run",
    approval_id: msg.subject_ref,
    run_id: result.run_id,
    answer: result.answers[0]?.answer_choice,
    confidence: result.answers[0]?.confidence,
  }));
}

async function loadPromotionEvidence(sb: SupabaseClient, approvalId: string): Promise<PromotionEvidence> {
  const { data: links, error: le } = await sb
    .from("approval_task_links")
    .select("task_id")
    .eq("approval_id", approvalId)
    .eq("role", "target");
  if (le) throw new Error(`approval_links_failed:${errorMessage(le)}`);
  const taskIds = (links ?? []).map((r) => r.task_id).filter(Boolean);
  if (taskIds.length !== 1) {
    return emptyEvidence(approvalId, "", "missing");
  }
  const taskId = String(taskIds[0]);

  const { data: task, error: te } = await sb
    .from("tasks")
    .select("id, title, description, priority, due_date, assignee_type, assignee_id, metadata, project_id")
    .eq("id", taskId)
    .maybeSingle();
  if (te || !task) {
    return emptyEvidence(approvalId, taskId, "missing");
  }

  const { data: originRow } = await sb
    .from("task_origins")
    .select("origin_kind, verified")
    .eq("task_id", taskId)
    .maybeSingle();

  let reconstruction: PromotionEvidence["reconstruction"] = "partial";
  let scope: string | null = task.description ?? null;
  let acceptance: unknown[] = [];
  let startAuthority = { authorized: true as boolean, basis: "unknown" };
  let blockers: Array<{ kind: string }> = [];
  let depsUnmet = 0;
  let gatesOpen = 0;
  let routeState: string | null = null;

  const { data: detail, error: de } = await sb.rpc("task_execution_detail", {
    p_task_id: taskId,
    p_viewer: null,
    p_allowed_domains: null,
  });
  if (!de && detail && typeof detail === "object" && (detail as { found?: boolean }).found) {
    reconstruction = "ok";
    const sum = (detail as { summary?: Record<string, unknown> }).summary ?? {};
    scope = (sum.scope as string) ?? scope;
    acceptance = (sum.acceptance_criteria as unknown[]) ?? acceptance;
    const sa = sum.start_authority as { authorized?: boolean; basis?: string } | undefined;
    if (sa) startAuthority = { authorized: sa.authorized !== false, basis: sa.basis ?? "unknown" };
    blockers = (sum.blockers as Array<{ kind: string }>) ?? blockers;
  }

  const capKey = (task.metadata as Record<string, unknown> | null)?.capability_key;
  if (typeof capKey === "string" && task.project_id) {
    const { data: preview } = await sb.rpc("capability_route_preview", {
      p_capability_key: capKey,
      p_project_id: task.project_id,
      p_task_id: taskId,
      p_viewer: null,
    });
    if (preview && typeof preview === "object") {
      routeState = (preview as { state?: string }).state ?? null;
    }
  } else if (typeof capKey === "string") {
    routeState = "unknown";
  }

  const meta = task.metadata as Record<string, unknown> | null;
  if (meta && Array.isArray(meta.pending_decisions)) {
    gatesOpen = meta.pending_decisions.length;
  }

  return {
    approval_id: approvalId,
    task_id: taskId,
    title: task.title ?? null,
    scope,
    acceptance_criteria: acceptance,
    priority: task.priority ?? null,
    due_date: task.due_date ?? null,
    assignee: {
      type: task.assignee_type ?? null,
      id: task.assignee_id ?? null,
      label: null,
    },
    origin: {
      kind: originRow?.origin_kind ?? "legacy_unknown",
      verified: originRow?.verified === true,
    },
    start_authority: startAuthority,
    blockers,
    route_state: routeState,
    dependencies_unmet: depsUnmet,
    gates_open: gatesOpen,
    reconstruction,
  };
}

function emptyEvidence(
  approvalId: string,
  taskId: string,
  reconstruction: PromotionEvidence["reconstruction"],
): PromotionEvidence {
  return {
    approval_id: approvalId,
    task_id: taskId,
    title: null,
    scope: null,
    acceptance_criteria: [],
    priority: null,
    due_date: null,
    assignee: { type: null, id: null, label: null },
    origin: { kind: "legacy_unknown", verified: false },
    start_authority: { authorized: false },
    blockers: [],
    route_state: null,
    dependencies_unmet: 0,
    gates_open: 0,
    reconstruction,
  };
}