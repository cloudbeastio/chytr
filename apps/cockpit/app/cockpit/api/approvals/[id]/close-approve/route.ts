import { callTaskCloseGate, describeMergeGateBlock } from "@/lib/api/mergeGate";
import { jsonErr, jsonOk, jsonWaiting, readJson, requireAdmin } from "@/lib/api/http";
import {
  ApprovalWaitingError,
  fetchApprovalDependencyState,
  resolveApproval,
} from "@/lib/cbmain";

type Body = { note?: string; approve_anyway?: boolean };

/**
 * POST /cockpit/api/approvals/:id/close-approve — approve a `task_close_ack`
 * card through the `task-close-gate` chokepoint (T#######), instead of the
 * generic PATCH /cockpit/api/approvals/:id (which does a raw approvals
 * status UPDATE and must never be used for this item_type going forward).
 *
 * the operator's explicit approve click on a gated close_ack IS the authorization the
 * gate's `close_gated` refusal exists to require elsewhere, so every linked
 * task is run with `respectCloseGate: false`.
 *
 * T#######: that flag does NOT bypass review. A gated task comes back 409
 * `review_pending` from the gate until every named reviewer/verifier has
 * passed and its PR-check gate (Build + Reviewer + Tester) is ok at the current
 * head; a gated task with neither stays blocked (fail closed) — nothing
 * merges, the card stays pending. The card itself names the PR(s) this click merges
 * (`approval.close_ack_prs`), and close-acks never ride bulk approve.
 *
 * If ANY linked task's PR(s) are not merge-ready, the WHOLE approve is
 * refused (409) and the approval stays pending — no partial approve, no
 * partial merge left half-done. On success the merge-gate's own RPC
 * (`task_close_after_merge_gate`) has already auto-resolved this approval as
 * part of flipping each task to done; this route re-reads the row as a
 * belt-and-suspenders check and force-resolves it directly only if it is
 * somehow still pending after every task succeeded (should not normally
 * happen — a data-drift safety net, not the primary path).
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};

  try {
    const { data: approval, error: apErr } = await auth.sb
      .from("approvals")
      .select("id, item_type, status, metadata")
      .eq("id", id)
      .maybeSingle();
    if (apErr) throw new Error(apErr.message);
    if (!approval) return jsonErr("approval not found", 404);
    if (approval.item_type !== "task_close_ack") {
      return jsonErr("approval is not a task_close_ack", 400);
    }
    if (approval.status !== "pending") {
      return jsonErr(`approval is ${approval.status}, not pending`, 409);
    }

    // T#######: refuse BEFORE the gate merges any PR — the DB guard would
    // otherwise fire only after the merge, on the final approvals UPDATE.
    // Rpc missing/erroring ⇒ proceed exactly as before.
    // approve_anyway skips the pre-check; the gate's own RPC resolves the ack
    // with a recorded override after the PRs merge.
    if (body.approve_anyway !== true) {
      const st = (await fetchApprovalDependencyState(auth.sb, [id]))?.find(
        (r) => r.approval_id === id,
      );
      if (st && st.dep_state && st.dep_state !== "ready") {
        const waitingOn = Array.isArray(st.waiting_on) ? (st.waiting_on as Array<{ label?: string }>) : [];
        const labels = waitingOn.map((w) => w.label || "?").join(", ");
        return jsonWaiting(
          st.dep_state === "flagged"
            ? `approval flagged — a predecessor was rejected or cancelled${labels ? `: ${labels}` : ""}`
            : `approval waiting on ${labels || "predecessors"}`,
          waitingOn,
        );
      }
    }

    const metadata = (approval.metadata || {}) as Record<string, unknown>;
    let taskIds: string[] = Array.isArray(metadata.task_ids)
      ? (metadata.task_ids as unknown[]).filter(
          (v): v is string => typeof v === "string" && v.trim().length > 0,
        )
      : [];
    if (!taskIds.length) {
      const { data: links, error: linkErr } = await auth.sb
        .from("approval_task_links")
        .select("task_id")
        .eq("approval_id", id)
        .eq("role", "target");
      if (linkErr) throw new Error(linkErr.message);
      taskIds = [
        ...new Set(
          (links ?? [])
            .map((l) => l.task_id as string)
            .filter((v): v is string => Boolean(v)),
        ),
      ];
    }
    if (!taskIds.length) return jsonErr("no linked tasks found on this approval", 409);

    const results: Record<string, unknown> = {};
    for (const taskId of taskIds) {
      const result = await callTaskCloseGate(auth.sb, "merge_and_close", taskId, {
        respectCloseGate: false,
      });
      results[taskId] = result;
      if (!result.ok) {
        return jsonErr(`task ${taskId}: ${describeMergeGateBlock(result)}`, 409);
      }
    }

    // Belt-and-suspenders: force-resolve if somehow still pending after
    // every linked task's gate call reported success.
    const { data: fresh } = await auth.sb
      .from("approvals")
      .select("id, status")
      .eq("id", id)
      .maybeSingle();
    if (fresh?.status === "pending") {
      // Task is already done + merged: the ack must not stay pending, so
      // resolve through the override RPC (a plain approve could hit CB409).
      await resolveApproval(auth.sb, id, "approved", body.note, { override: true });
    }

    const { data: final } = await auth.sb
      .from("approvals")
      .select("id, item_type, status, metadata, decided_at, decision_notes")
      .eq("id", id)
      .maybeSingle();

    return jsonOk({ ok: true, approval: final, results });
  } catch (e) {
    if (e instanceof ApprovalWaitingError) {
      return jsonWaiting(e.message, e.waitingOn);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
