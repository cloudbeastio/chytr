import { apiSend } from "@/lib/api/client";
import { optionDecisionNote } from "@/lib/approvalOptions";

export type VerdictStatus = "approved" | "rejected";
export type VerdictOpts = { cancelTask?: boolean; backlog?: boolean; approveAnyway?: boolean };

export async function sendApprovalVerdict(args: {
  id: string;
  itemType: string | null | undefined;
  status: VerdictStatus;
  note?: string;
  opts?: VerdictOpts;
  option?: string;
}): Promise<void> {
  const { id, itemType, status, note, opts, option } = args;

  // task_close_ack cards must never be approved via the generic PATCH —
  // that route does a bare status='approved' UPDATE and skips the linked
  // PR merge-readiness gate entirely. close-approve runs the gate first
  // and only then merges + flips the task to done. Reject (and every
  // other item_type's approve) is unaffected — same as the merge_proposal
  // precedent below, this is an approve-only redirect for one item_type.
  if (status === "approved" && itemType === "task_close_ack") {
    await apiSend(`/cockpit/api/approvals/${id}/close-approve`, "POST", {
      note,
      ...(opts?.approveAnyway ? { approve_anyway: true } : {}),
    });
  } else if (status === "rejected" && opts?.backlog) {
    // T#######: Backlog on ANY card — dismiss only, no reject side effect.
    await apiSend(`/cockpit/api/approvals/${id}/backlog`, "POST", {
      note,
    });
  } else if (
    // T#######: the "Reject" button on a task_promote card cancels the
    // linked task(s) — a distinct route from the plain PATCH, which is
    // now the "Backlog" button (dismiss only, task stays in backlog).
    status === "rejected" &&
    opts?.cancelTask &&
    itemType === "task_promote"
  ) {
    await apiSend(`/cockpit/api/approvals/${id}/reject-cancel`, "POST", {
      note,
    });
  } else {
    await apiSend(`/cockpit/api/approvals/${id}`, "PATCH", {
      status,
      // T#######: an option pick is recorded as `selected: <option>`,
      // with the typed note after it.
      note:
        status === "approved" && option
          ? optionDecisionNote(option, note)
          : note,
      ...(opts?.approveAnyway ? { approve_anyway: true } : {}),
    });
  }
}
