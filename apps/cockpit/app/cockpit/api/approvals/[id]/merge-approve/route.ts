import { jsonErr, jsonOk, jsonWaiting, readJson, requireUser } from "@/lib/api/http";
import { isWaitingError, parseWaitingDetail } from "@/lib/approvalDeps";
import { ApprovalWaitingError, resolveApproval } from "@/lib/cbmain";
import {
  isMergeRecordTable,
  loadMergeApproval,
  resolveMergeContext,
} from "@/lib/api/mergeContext";

type Body = {
  winner_id?: string;
  loser_id?: string;
  record_table?: string;
  note?: string;
  /** T#######: approve despite unmet predecessors. */
  approve_anyway?: boolean;
};

/**
 * POST /cockpit/api/approvals/:id/merge-approve — approve a merge_proposal
 * with a chosen survivor. Per the contract agreed with the DB lane, this is
 * ONE single UPDATE to the approvals row (session JWT, RLS-gated) setting:
 *   - metadata.merge_decision = { record_table, winner_id, loser_id,
 *     decided_by, decided_at }   (merged into existing metadata keys)
 *   - on_approve = [{ kind: "entity_merge" }]
 *   - status = 'approved' (+ decided_at / decision_notes, the same fields
 *     `resolveApproval` in lib/cbmain.ts writes on every approve)
 * The DB trigger reads metadata.merge_decision on the pending→approved flip,
 * executes the merge, and writes metadata.on_approve_result — which this
 * route re-reads and returns so the UI can show the outcome immediately.
 *
 * The client's winner/loser ids are NEVER trusted blindly: both sides are
 * re-resolved server-side (same path the merge-context GET uses) and the
 * submitted pair must equal the freshly-resolved pair exactly.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;

  const body = await readJson<Body>(request);
  const winnerId = typeof body?.winner_id === "string" ? body.winner_id.trim() : "";
  const loserId = typeof body?.loser_id === "string" ? body.loser_id.trim() : "";
  if (!winnerId || !loserId) {
    return jsonErr("winner_id and loser_id are required");
  }
  if (winnerId === loserId) {
    return jsonErr("winner_id and loser_id must be different records");
  }
  if (!isMergeRecordTable(body?.record_table)) {
    return jsonErr("record_table must be contacts|accounts");
  }

  try {
    const approval = await loadMergeApproval(auth.sb, id);
    if (approval.status !== "pending") {
      return jsonErr(`approval is ${approval.status}, not pending`, 409);
    }

    // Fresh server-side resolution — the submitted ids must match it exactly.
    const context = await resolveMergeContext(auth.sb, approval);
    if (context.degenerate || !context.left || !context.right) {
      return jsonErr(
        context.degenerate?.message ||
          "merge context did not resolve to two records",
        409,
      );
    }
    if (body.record_table !== context.record_table) {
      return jsonErr(
        `record_table mismatch — resolved ${context.record_table}, got ${body.record_table}`,
        409,
      );
    }
    const resolved = new Set([context.left.id, context.right.id]);
    if (!resolved.has(winnerId) || !resolved.has(loserId)) {
      return jsonErr(
        "winner/loser ids do not match the freshly-resolved merge pair — reload and retry",
        409,
      );
    }

    // The single contract UPDATE. metadata.merge_decision merges into the
    // row's existing metadata keys (title/metadata are empty on today's
    // producer rows, but never clobber what's there). Guarded by
    // .eq(status,'pending') like resolveApproval, so a concurrent decision
    // elsewhere updates 0 rows instead of double-firing the trigger.
    const nowIso = new Date().toISOString();
    const mergedMetadata = {
      ...(approval.metadata || {}),
      merge_decision: {
        record_table: context.record_table,
        winner_id: winnerId,
        loser_id: loserId,
        decided_by: auth.user.id,
        decided_at: nowIso,
      },
    };
    const decisionNotes = body?.note?.trim() || null;
    if (body?.approve_anyway === true) {
      // T#######: stage metadata + on_approve while still pending (no status
      // change), then approve via the override RPC.
      const { error: stageErr } = await auth.sb
        .from("approvals")
        .update({
          metadata: mergedMetadata,
          on_approve: [{ kind: "entity_merge" }],
        })
        .eq("id", id)
        .eq("status", "pending");
      if (stageErr) throw new Error(stageErr.message || "merge approve stage failed");
      let n: number;
      try {
        n = await resolveApproval(auth.sb, id, "approved", decisionNotes ?? undefined, {
          override: true,
        });
      } catch (e) {
        if (e instanceof ApprovalWaitingError) return jsonWaiting(e.message, e.waitingOn);
        throw e;
      }
      if (!n) return jsonErr("approval was already decided elsewhere", 409);
    } else {
      const { data: updatedRows, error: upErr } = await auth.sb
        .from("approvals")
        .update({
          metadata: mergedMetadata,
          on_approve: [{ kind: "entity_merge" }],
          status: "approved",
          decided_at: nowIso,
          decision_notes: decisionNotes,
        })
        .eq("id", id)
        .eq("status", "pending")
        .select("id");
      if (upErr) {
        if (isWaitingError(upErr)) {
          return jsonWaiting(
            upErr.message || "approval waiting on predecessors",
            parseWaitingDetail((upErr as { details?: string }).details),
          );
        }
        throw new Error(upErr.message || "merge approve update failed");
      }
      if (!updatedRows?.length) {
        return jsonErr("approval was already decided elsewhere", 409);
      }
    }

    // Re-read the row: the on_approve trigger may write on_approve_result via
    // its own update, which the UPDATE's returning image wouldn't include.
    const { data: fresh, error: freshErr } = await auth.sb
      .from("approvals")
      .select("id, item_type, item_id, status, metadata, decided_at, decision_notes")
      .eq("id", id)
      .maybeSingle();
    if (freshErr) throw new Error(freshErr.message || "reload approval failed");
    const meta = (fresh?.metadata || {}) as Record<string, unknown>;
    return jsonOk({
      ok: true,
      id,
      status: "approved",
      approval: fresh,
      merge_result: meta.on_approve_result ?? null,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "not_found") return jsonErr("approval not found", 404);
    if (msg === "not_merge_proposal") {
      return jsonErr("approval is not a merge_proposal", 400);
    }
    return jsonErr(msg, 500);
  }
}
