"use client";

import {
  depLabelWithReason,
  flaggedWarning,
  formatAsOfPT,
  rankedHeader,
  reviewFlag,
  tierLabel,
} from "@/lib/approvalQueueView";
import type { Approval } from "@/lib/types";

/** `#<queue_rank>` order chip — every approval card, every item type (T#######). */
export function ApprovalRankChip({ approval }: { approval: Approval }) {
  if (typeof approval.queue_rank !== "number") return null;
  return (
    <span
      className="chip chip-rank mono"
      title="Order in the approval queue (dependencies first, then priority, due, age)"
    >
      #{approval.queue_rank}
    </span>
  );
}

/**
 * T#######: CoS tier chip + one-line reason, or the review flag ("new since
 * review" / "not yet reviewed") for an unranked card. Renders nothing when no
 * review has ever happened (queue is in the plain dependency order).
 */
export function ApprovalPriorityChip({ approval }: { approval: Approval }) {
  const tier = tierLabel(approval.priority_tier);
  if (tier) {
    return (
      <span className="rank-chips" data-testid="approval-tier">
        <span
          className={`chip chip-tier chip-tier-${approval.priority_tier}`}
          title={
            approval.ranked_by
              ? `Ranked by ${approval.ranked_by}${approval.ready_as_of ? ` as of ${formatAsOfPT(approval.ready_as_of)}` : ""}`
              : "CoS priority tier"
          }
        >
          {tier}
          {typeof approval.priority_rank === "number" ? ` ${approval.priority_rank}` : ""}
        </span>
        {approval.rank_reason ? (
          <span className="rank-reason muted" data-testid="approval-rank-reason">
            {approval.rank_reason}
          </span>
        ) : null}
      </span>
    );
  }
  const flag = reviewFlag(approval);
  if (!flag) return null;
  return (
    <span
      className={`chip chip-review chip-${flag}`}
      data-testid={`approval-${flag}`}
      title={
        flag === "new_since_review"
          ? "Created after the last CoS ranking — not ranked yet"
          : "Not ranked in the last CoS review"
      }
    >
      {flag === "new_since_review" ? "New since review" : "Not yet reviewed"}
    </span>
  );
}

/** T#######: "Ranked by CoS as of <PT date>" above the queue (nothing when unranked). */
export function ApprovalsRankedHeader({ rows }: { rows: Approval[] }) {
  const h = rankedHeader(rows);
  if (!h) return null;
  const fresh = rows.filter((r) => r.new_since_review && !r.priority_tier).length;
  return (
    <p className="ranked-header muted" data-testid="approvals-ranked-header">
      Ranked by {h.rankedBy || "CoS"} as of {formatAsOfPT(h.asOf)}
      {fresh ? ` · ${fresh} new since review` : ""}
    </p>
  );
}

/** "unblocks: …", "waiting on …" and the flagged warning for one card. */
export function ApprovalDepInfo({ approval }: { approval: Approval }) {
  const unblocks = approval.unblocks ?? [];
  const waiting = approval.dep_state === "waiting";
  const flagged = approval.dep_state === "flagged";
  if (!unblocks.length && !waiting && !flagged) return null;
  const labels = (approval.waiting_on ?? []).map(depLabelWithReason).join(", ");
  return (
    <div className="dep-info">
      {flagged ? (
        <p className="dep-warn" role="alert">
          {flaggedWarning(approval.waiting_on)} — review before approving
          {labels ? `: ${labels}` : ""}
        </p>
      ) : null}
      {waiting ? (
        <p className="dep-waiting">waiting on {labels || "predecessors"}</p>
      ) : null}
      {unblocks.length ? (
        <p className="dep-unblocks">
          unblocks: {unblocks.map((u) => u.title || u.id).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

/** Shown after an approve came back 409 `waiting`: the list + explicit override. */
export function ApproveAnywayPrompt({
  title,
  message,
  waitingOn,
  busy,
  onApproveAnyway,
  onDismiss,
}: {
  title?: string;
  message: string;
  waitingOn: Array<{ label: string }>;
  busy?: boolean;
  onApproveAnyway: () => void;
  onDismiss?: () => void;
}) {
  return (
    <div className="dep-prompt error" role="alert">
      <strong>{title ? `"${title}" is waiting` : "Waiting on predecessors"}</strong>
      <p style={{ margin: "0.25rem 0" }}>{message}</p>
      {waitingOn.length ? (
        <ul style={{ margin: "0.25rem 0 0.5rem 1.1rem", padding: 0 }}>
          {waitingOn.map((w, i) => (
            <li key={`${w.label}-${i}`}>{w.label}</li>
          ))}
        </ul>
      ) : null}
      <div className="actions">
        <button type="button" className="btn btn-bad" disabled={busy} onClick={onApproveAnyway}>
          Approve anyway
        </button>
        {onDismiss ? (
          <button type="button" className="btn" disabled={busy} onClick={onDismiss}>
            Cancel
          </button>
        ) : null}
      </div>
    </div>
  );
}
