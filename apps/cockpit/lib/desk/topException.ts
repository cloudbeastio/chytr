/**
 * Display helpers for desk_page_read `top_exception` (T####### B3).
 * Pure formatting only — does not compute exceptions.
 */

export type TopExceptionPayload = {
  kind?: string;
  title?: string;
  health?: { label?: string; reason?: string };
  approval_id?: string;
  item_type?: string;
  outcome_id?: string;
  target_date?: string;
} | null;

export function formatTopExceptionSummary(
  ex: TopExceptionPayload,
): string | null {
  if (!ex || typeof ex !== "object") return null;
  const kind = typeof ex.kind === "string" ? ex.kind : "";
  const title = typeof ex.title === "string" ? ex.title.trim() : "";

  switch (kind) {
    case "blocked_commitment": {
      const label = ex.health?.label ?? "blocked";
      const reason = ex.health?.reason;
      return reason
        ? `Blocked commitment (${label}: ${reason})`
        : `Blocked commitment (${label})`;
    }
    case "ready_decision":
      return title ? `Decision ready: ${title}` : "A decision is ready for you";
    case "deadline":
      return title && ex.target_date
        ? `Deadline approaching: ${title} · ${ex.target_date}`
        : title
          ? `Deadline approaching: ${title}`
          : "A commitment deadline is approaching";
    case "next_commitment":
      return title
        ? `Next commitment: ${title}`
        : "Review the next commitment";
    case "last_verified":
      return title ? `Last verified: ${title}` : "Last verified outcome";
    default:
      return title || null;
  }
}

export function topExceptionActionHref(
  ex: TopExceptionPayload,
): string | null {
  if (!ex || typeof ex !== "object") return null;
  const kind = typeof ex.kind === "string" ? ex.kind : "";
  if (kind === "ready_decision" && typeof ex.approval_id === "string") {
    return `/approvals?open=approvals:${ex.approval_id}`;
  }
  if (
    (kind === "deadline" || kind === "next_commitment" || kind === "last_verified") &&
    typeof ex.outcome_id === "string"
  ) {
    return null;
  }
  return null;
}