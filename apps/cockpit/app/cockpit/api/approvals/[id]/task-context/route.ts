import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { DispatchRoute, Task } from "@/lib/types";

const TASK_CONTEXT_SELECT =
  "id,short_id,title,description,status,priority,domain,project_id,assignee_type,assignee_id,verifier_type,verifier_id,reviewer_type,reviewer_id,updated_at";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /cockpit/api/approvals/:id/task-context — resolve the task an approval
 * fronts (via `approval_task_links`) and return its full row, so the approval
 * card can render the complete `description` handoff instead of the ~80-char
 * `approvals.summary` blurb. Read LIVE from `public.tasks` every render —
 * never snapshotted onto the approval — so the operator always sees the exact
 * description the dispatched agent will execute (see task
 * `00000000-0000-4000-a000-2a2e4f5e40ce` for the rationale).
 *
 * Many approvals (merge_proposal, scorecard_action, plain manual) legitimately
 * front no task — that is NOT an error, it's a 200 with `task: null` so the
 * caller can render nothing.
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!id) return jsonErr("id required", 400);

  try {
    const { data: link, error: linkErr } = await auth.sb
      .from("approval_task_links")
      .select("task_id")
      .eq("approval_id", id)
      .limit(1)
      .maybeSingle();
    if (linkErr) throw new Error(linkErr.message);
    if (!link?.task_id) return jsonOk({ ok: true, task: null });

    const { data: task, error: taskErr } = await auth.sb
      .from("tasks")
      .select(TASK_CONTEXT_SELECT)
      .eq("id", link.task_id as string)
      .maybeSingle<Task>();
    if (taskErr) throw new Error(taskErr.message);

    // Resolve the dispatch route LIVE, same discipline as the description
    // above: what the operator is told this click will do must be recomputed now, not
    // read from a snapshot that can drift once a job is disabled or re-moded
    // (§8.3 — the capability can be revoked after the card was minted).
    let route: DispatchRoute | null = null;
    if (task?.project_id) {
      const runtimeId =
        task.assignee_type === "agent_runtime" && UUID_RE.test(task.assignee_id)
          ? task.assignee_id
          : null;
      const { data: routeData, error: routeErr } = await auth.sb.rpc(
        "project_dispatch_route",
        { p_project_id: task.project_id, p_runtime_override: runtimeId },
      );
      // A route we cannot resolve is not a card failure — the spec still
      // renders, the assignment line just falls back to what the card carries.
      if (!routeErr && routeData) route = routeData as DispatchRoute;
    }

    return jsonOk({ ok: true, task: task ?? null, route });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
