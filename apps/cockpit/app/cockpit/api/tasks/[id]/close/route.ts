import { NextResponse } from "next/server";
import { callTaskCloseGate, describeMergeGateBlock, overrideRefusal } from "@/lib/api/mergeGate";
import { jsonErr, jsonOk, jsonWaiting, readJson, requireAdmin } from "@/lib/api/http";
import { fetchApprovalDependencyState } from "@/lib/cbmain";

type Body = { note?: string; approve_anyway?: boolean; waive_review_gates?: boolean };

function parseReviewPending(errMsg: string): boolean {
  return /review_pending/i.test(errMsg);
}

/**
 * POST /cockpit/api/tasks/:id/close — close-gated ack, routed through the
 * `task-close-gate` chokepoint (T#######).
 *
 * Previously this called `closeTaskAsJoe` (lib/cbmain.ts), which minted a
 * `task_close_ack` via `task_request_close` and then immediately
 * self-approved it with a raw `approvals` UPDATE — no merge check in
 * between. That self-approve is now replaced: the ack is still minted the
 * same way (identical RPC args `closeTaskAsJoe` used), but it is only
 * resolved by the gate's own RPC (`task_close_after_merge_gate`), which
 * fires only once every linked PR is actually merged.
 *
 * `respectCloseGate: false` here is deliberate — the operator's explicit "Close" click
 * on a gated task IS the human authorization the gate's `close_gated` refusal
 * exists to require elsewhere (see the ungated /complete route, which keeps
 * `respectCloseGate: true`).
 *
 * Owner|admin only (H3) — this route bypasses the close gate, so a plain
 * member must not reach it. `p_requested_by` stays the registered Cockpit
 * SURFACE actor (`ops.agent_actors` refuses an approvals insert from an
 * unregistered `requested_by`); the PERSON is taken from the session and
 * stamped on the ack note. Nothing identifying the actor comes from the body.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const body = (await readJson<Body>(request)) || {};
  const who = auth.user.email || auth.user.id;
  const baseNote =
    typeof body.note === "string" && body.note.trim()
      ? body.note.trim().slice(0, 2000)
      : "Close ack via Cockpit board";
  const note = `${baseNote} (closed by ${who})`;

  try {
    let approvalId: string;
    if (body.waive_review_gates === true) {
      // T#######: "Override and close" closes the task or changes nothing. What the
      // override does not skip (pull requests, any other gate) is read first, and the
      // waive and the close card are one transaction.
      const pre = await callTaskCloseGate(auth.sb, "context", id);
      const refused = overrideRefusal(pre);
      if (refused) return jsonErr(describeMergeGateBlock(refused), 409);

      const { data, error } = await auth.sb.rpc("task_close_owner_override", {
        p_task_id: id,
        p_note: body.note ?? null,
        p_close_note: note,
        p_requested_by: "owner:cockpit-next",
      });
      if (error) throw new Error(error.message || "task_close_owner_override failed");
      const res = (data ?? {}) as {
        ok?: boolean;
        approval_id?: string;
        reason?: string;
        detail?: string;
      };
      if (!res.ok || !res.approval_id) {
        return jsonErr(`close refused, nothing changed: ${res.detail ?? res.reason ?? "unknown"}`, 409);
      }
      approvalId = res.approval_id;
    } else {
      const { data: approval, error } = await auth.sb.rpc("task_request_close", {
        p_task_ids: [id],
        p_note: note,
        p_requested_by: "owner:cockpit-next",
      });
      if (error) {
        const msg = error.message || "task_request_close failed";
        if (parseReviewPending(msg)) {
          const { data: gates } = await auth.sb.rpc("task_close_pending_review_gates", {
            p_task_id: id,
          });
          return NextResponse.json(
            {
              ok: false,
              error: "review_pending",
              message: msg,
              gates: gates ?? null,
              can_override: true,
            },
            { status: 409 },
          );
        }
        throw new Error(msg);
      }
      approvalId = (approval as { id: string }).id;
    }

    // T#######: pre-check BEFORE the gate merges anything. The ack stays
    // pending as the trail. Rpc missing/erroring (null) ⇒ proceed.
    if (body.approve_anyway !== true) {
      const st = (await fetchApprovalDependencyState(auth.sb, [approvalId]))?.find(
        (r) => r.approval_id === approvalId,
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

    const result = await callTaskCloseGate(auth.sb, "merge_and_close", id, {
      respectCloseGate: false,
    });
    if (!result.ok) {
      // The close_ack minted above stays PENDING — visible in Approvals as
      // the trail of "the operator tried to close this, PRs weren't ready yet."
      // Never reject/delete it here.
      if (result.reason === "review_pending" && body.waive_review_gates !== true) {
        const { data: gates } = await auth.sb.rpc("task_close_pending_review_gates", {
          p_task_id: id,
        });
        return NextResponse.json(
          {
            ok: false,
            error: "review_pending",
            message: describeMergeGateBlock(result),
            gates: gates ?? null,
            merge_gate: result,
            can_override: true,
          },
          { status: 409 },
        );
      }
      return jsonErr(describeMergeGateBlock(result), 409);
    }

    // The gate's own RPC (task_close_after_merge_gate) already resolved this
    // same close_ack approval as part of flipping the task to done — do NOT
    // also raw-UPDATE approvals here, that would be redundant and could race.
    return jsonOk({
      ok: true,
      approvalId,
      task: result.task,
      merged: result.merged,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
