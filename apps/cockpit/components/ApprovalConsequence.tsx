import { approvalConsequence } from "@/lib/approvalConsequence";
import type { Approval } from "@/lib/types";

export function ApprovalConsequence({ approval }: { approval: Approval }) {
  const { approve, reject, backlog } = approvalConsequence(approval);
  return (
    <div className="approval-consequence">
      <p>
        <span className="approval-consequence-label">Approving this:</span>{" "}
        {approve}
      </p>
      <p>
        <span className="approval-consequence-label">Rejecting this:</span>{" "}
        {reject}
      </p>
      {backlog ? (
        <p>
          <span className="approval-consequence-label">Backlog this:</span>{" "}
          {backlog}
        </p>
      ) : null}
      <style>{`
        .approval-consequence {
          margin: 0.35rem 0 0.6rem;
          font-size: 0.92rem;
          line-height: 1.35;
        }
        .approval-consequence p { margin: 0.15rem 0; }
        .approval-consequence-label {
          font-weight: 600;
          color: var(--muted, #5b6573);
        }
      `}</style>
    </div>
  );
}
