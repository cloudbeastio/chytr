// T####### — `work_item_checkin`: the one agent call that finishes a unit of task work.
// Cockpit (the public.work_item_checkin RPC) owns every task status transition; this layer only
// adds what SQL cannot do: the GitHub merge for ungated tasks. Skill: work-item-checkin.
import {
  closeUngatedTask,
  normalizeBlockedReason,
  patRuntimeId,
  type TaskCommentToolCtx,
  type UngatedTask,
} from "./taskCommentTools.ts";
import { ALL_CHECKIN_OUTCOMES, normalizeCheckinArgs } from "../_shared/checkinContract.ts";

type Obj = Record<string, unknown>;

async function loadTask(ctx: TaskCommentToolCtx, taskId: string): Promise<UngatedTask | null> {
  const { data, error } = await ctx.serviceSb
    .from("tasks")
    .select("id, short_id, status")
    .eq("id", taskId)
    .maybeSingle();
  if (error) throw error;
  return (data as UngatedTask | null) ?? null;
}

/** Same blocked-entry shape task_request_close returns (mode:blocked + normalized blocked_reason). */
function blockedEntry(r: Obj): Obj {
  return { ...r, blocked_reason: normalizeBlockedReason(typeof r.reason === "string" ? r.reason : undefined) };
}

export const CHECKIN_TOOLS = {
  work_item_checkin: {
    scopes: ["work:write", "tasks:write"],
    description:
      "The one agent call to finish task work (T#######): check in a claimed work item with an outcome, a note and " +
      "evidence. Outcomes by kind: build submitted|blocked; task-qa pass|fail; task-review approve|reject|needs_joe (reject takes evidence.return_to=qa when only QA is incomplete); a scoped/partial QA pass is refused (incomplete_pass); " +
      "cos-escalation unblocked|needs_joe|cancel. Cockpit decides the task's next status, mints the next work item and " +
      "wakes the next runtime; for an ungated task with a PR this call also merges it on green. Requires " +
      "actor_runtime_id and the work-item claim. Idempotent. See skill work-item-checkin for the evidence each " +
      "outcome needs.",
    inputSchema: {
      type: "object",
      properties: {
        work_item_id: { type: "string", description: "The dispatched ops.work_items.id you hold the claim on." },
        outcome: { type: "string", enum: [...ALL_CHECKIN_OUTCOMES] },
        note: { type: "string", description: "What changed / the specific ask / the findings, per outcome." },
        evidence: { type: "object", description: "pr_url, head_sha, results, file_ids, no_pr, summary ... per outcome." },
        claim_generation: {
          type: "integer",
          description: "ops.work_items.claim_generation from work_status / dispatch wake; required after claim transfer when enforce mode is on.",
        },
      },
      required: ["work_item_id", "outcome"],
    },
    async run(ctx: TaskCommentToolCtx): Promise<unknown> {
      const norm = normalizeCheckinArgs(ctx.args);
      if (!norm.ok) return norm;
      const actor = ctx.actorRuntimeId || (await patRuntimeId(ctx));
      if (!actor) {
        return {
          ok: false,
          error: "actor_required",
          message: "work_item_checkin requires actor_runtime_id (your ops.agent_runtimes id from the dispatch)",
        };
      }
      const owner = ctx.patOwnerUserId ?? ctx.authUserId;
      const claimGenerationRaw = ctx.args.claim_generation;
      const claimGeneration =
        claimGenerationRaw === undefined || claimGenerationRaw === null
          ? null
          : Number(claimGenerationRaw);
      const base: Record<string, unknown> = {
        p_work_item_id: norm.work_item_id,
        p_outcome: norm.outcome,
        p_note: norm.note,
        p_evidence: norm.evidence,
        p_actor_runtime_id: actor,
        p_owner_user_id: owner,
      };
      if (claimGeneration !== null && Number.isFinite(claimGeneration)) {
        base.p_claim_generation = Math.floor(claimGeneration);
      }

      // a. Validate only: claim + outcome + evidence, nothing changes.
      const { data: vData, error: vErr } = await ctx.serviceSb.rpc("work_item_checkin", {
        ...base,
        p_validate_only: true,
        p_transitioned: false,
      });
      if (vErr) throw vErr;
      const v = (vData ?? {}) as Obj;
      if (v.ok !== true) return v;

      // b. Ungated build submit with nothing downstream: the PR must merge before the RPC closes the task.
      let transitioned = false;
      const plan = (v.plan ?? {}) as { merge_required?: boolean; pr_url?: string | null };
      if (plan.merge_required === true) {
        const taskId = typeof v.task_id === "string" ? v.task_id : "";
        const task = taskId ? await loadTask(ctx, taskId) : null;
        if (!task) return { ok: false, error: "not_found", message: "task for this work item not found" };
        const closed = (await closeUngatedTask(ctx, task, {
          prUrlArg: plan.pr_url ?? "",
          evidenceUrl: typeof norm.evidence?.pr_url === "string" ? norm.evidence.pr_url.trim() : "",
          actor: "work_item_checkin",
        })) as Obj;
        if (closed.mode === "blocked") {
          // The work item stays claimed so the agent can retry after fixing the PR.
          return { ok: false, error: "pr_not_ready", blocked: [blockedEntry(closed)] };
        }
        transitioned = true;
      }

      // c. Final call.
      const { data: fData, error: fErr } = await ctx.serviceSb.rpc("work_item_checkin", {
        ...base,
        p_validate_only: false,
        p_transitioned: transitioned,
      });
      if (fErr) throw fErr;
      const out = (fData ?? {}) as Obj;
      if (out.ok !== true) return out;

      // d. QA pass / review approve on an ungated task with a PR: try the merge now (best-effort).
      const next = (out.next ?? null) as Obj | null;
      if (next && next.action === "merge_and_close") {
        let merge: Obj;
        try {
          const taskId = typeof out.task_id === "string" ? out.task_id : "";
          const task = taskId ? await loadTask(ctx, taskId) : null;
          if (!task) {
            merge = { closed: false, blocked_reason: "task_not_found", detail: "task row not found" };
          } else {
            const r = (await closeUngatedTask(ctx, task, {
              prUrlArg: typeof next.pr_url === "string" ? next.pr_url : "",
              evidenceUrl: "",
              actor: "work_item_checkin",
            })) as Obj;
            merge = r.mode === "blocked"
              ? {
                closed: false,
                blocked_reason: normalizeBlockedReason(typeof r.reason === "string" ? r.reason : undefined),
                detail: r.detail ?? r.reason ?? null,
              }
              : { closed: true };
          }
        } catch (e) {
          merge = { closed: false, blocked_reason: "merge_error", detail: String((e as Error)?.message ?? e) };
        }
        out.next = { ...next, merge };
      }

      // T#######: blocked with no chief of staff agent set. The task waits and a person has the card.
      if (next && next.action === "escalated" && !next.escalation_id) {
        out.next = {
          action: "waiting_for_person",
          message: "No chief of staff agent is set, so a person was asked. The task stays blocked until they answer. End the session.",
        };
      }

      // e. chytr session_end ingest is NOT done here: chytrIngest lives in index.ts (importing it would be
      // circular). The RPC returns chyt_id/claimed_by so the dispatcher side can mirror it.
      return out;
    },
  },
} as const;
