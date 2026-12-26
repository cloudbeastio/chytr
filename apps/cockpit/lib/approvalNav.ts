import { recordNavVisit } from "@/components/navItemsStore";
import { approvalViewHref } from "@/lib/navPrefs";

/** Log an approval open/click to Recents + History (New UI only). */
export function recordApprovalNavVisit(approvalId: string, label: string) {
  const trimmed = label.replace(/\s+/g, " ").trim().slice(0, 80) || "Approval";
  recordNavVisit({ href: approvalViewHref(approvalId), label: trimmed });
}