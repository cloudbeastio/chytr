/**
 * Dash approvals chart buckets (T#######). URL status matches the series key.
 * open = pending. backlog = rejected with metadata.dismiss_kind = 'backlog'.
 */
import type { Approval } from "@/lib/types";

export const DASH_APPROVAL_STATUSES = ["approved", "backlog", "rejected", "open"] as const;
export type DashApprovalStatus = (typeof DASH_APPROVAL_STATUSES)[number];

export function isDashApprovalStatus(v: string | null | undefined): v is DashApprovalStatus {
  return v === "approved" || v === "backlog" || v === "rejected" || v === "open";
}

export function approvalDashBucket(a: Pick<Approval, "status" | "metadata">): DashApprovalStatus | null {
  if (a.status === "pending") return "open";
  if (a.status === "approved") return "approved";
  if (a.status === "rejected") {
    return a.metadata?.dismiss_kind === "backlog" ? "backlog" : "rejected";
  }
  return null;
}
