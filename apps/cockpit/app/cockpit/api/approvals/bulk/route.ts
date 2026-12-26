import { ApprovalWaitingError, fetchApprovalDependencyState, resolveApprovals } from "@/lib/cbmain";
import { jsonErr, jsonOk, jsonWaiting, readJson, requireUser } from "@/lib/api/http";
import { bulkDepSkips } from "@/lib/approvalDeps";
import { isBatchApprovable } from "@/lib/closeAckPrs";
import { isOptionQuestion } from "@/lib/approvalOptions";

type Body = {
  ids?: string[];
  status?: "approved" | "rejected";
  note?: string;
};

/** POST /cockpit/api/approvals/bulk — mass approve/reject pending approvals.
 *
 * T#######: a bulk APPROVE skips every `task_close_ack` (approving one merges
 * its PRs) and `merge_proposal` (needs a chosen survivor). They come back in
 * `skipped` and stay pending — each is approved on its own card. The client
 * already filters them out; this is the server-side backstop so no caller can
 * batch-approve a close-ack. Bulk REJECT is unchanged.
 *
 * T#######: a bulk APPROVE also skips cards whose dependency state is
 * `waiting` (unmet predecessors) or `flagged` (a predecessor was rejected) —
 * reported in `skipped` with `reason`, never approved anyway (override is a
 * per-card, explicit act).
 *
 * T#######: a bulk APPROVE also skips every `cockpit_question` card that
 * carries options (reason `needs_option`) — each is answered by picking an
 * option on its own card. */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<Body>(request);
  if (!body?.status || !["approved", "rejected"].includes(body.status)) {
    return jsonErr("status must be approved|rejected");
  }
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    return jsonErr("ids must be a non-empty array");
  }
  if (body.ids.length > 200) {
    return jsonErr("ids max 200 per request");
  }
  try {
    let ids = body.ids;
    let skipped: Array<{ id: string; item_type?: string; reason?: string }> = [];
    if (body.status === "approved") {
      const { data, error } = await auth.sb
        .from("approvals")
        .select("id, item_type, metadata, item_snapshot")
        .in("id", ids);
      if (error) throw new Error(error.message || "approval type lookup failed");
      type TypeRow = {
        id: string;
        item_type: string;
        metadata: Record<string, unknown> | null;
        item_snapshot: Record<string, unknown> | null;
      };
      skipped = ((data ?? []) as TypeRow[])
        .filter((r) => !isBatchApprovable(r.item_type) || isOptionQuestion(r))
        .map((r) => ({
          id: r.id,
          item_type: r.item_type,
          // T#######: an option question card needs its own pick.
          reason: isBatchApprovable(r.item_type) ? "needs_option" : "item_type",
        }));
      let skip = new Set(skipped.map((r) => r.id));
      ids = ids.filter((id) => !skip.has(String(id)));
      // Dependency skips — non-fatal: rpc missing ⇒ nothing skipped.
      const depSkips = bulkDepSkips(
        ids.length ? await fetchApprovalDependencyState(auth.sb, ids) : null,
        ids,
      );
      if (depSkips.length) {
        const types = new Map(
          ((data ?? []) as Array<{ id: string; item_type: string }>).map((r) => [r.id, r.item_type] as const),
        );
        for (const d of depSkips) {
          skipped.push({ id: d.id, item_type: types.get(d.id), reason: d.reason });
        }
        skip = new Set(depSkips.map((d) => d.id));
        ids = ids.filter((id) => !skip.has(String(id)));
      }
    }
    const depSkipped = skipped.filter((r) => r.reason === "waiting" || r.reason === "flagged");
    const result = ids.length
      ? await resolveApprovals(auth.sb, ids, body.status, body.note)
      : { updated: 0 };
    const optionSkipped = skipped.filter((r) => r.reason === "needs_option");
    const message = [
      depSkipped.length
        ? `${depSkipped.length} skipped — waiting on predecessors (or a predecessor was rejected)`
        : null,
      optionSkipped.length
        ? `${optionSkipped.length} question card(s) skipped — pick an option on each card`
        : null,
    ].filter(Boolean).join("; ") || undefined;
    return jsonOk({ ok: true, ...result, status: body.status, skipped, message });
  } catch (e) {
    if (e instanceof ApprovalWaitingError) {
      return jsonWaiting(e.message, e.waitingOn);
    }
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
