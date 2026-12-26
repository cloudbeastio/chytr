"use client";

import type { ExecDetail } from "@/lib/execution/types";
import {
  canCancel,
  canClose,
  canOverride,
} from "@/lib/execution/permittedActions";

type Props = {
  detail: ExecDetail | null;
  loading?: boolean;
  error?: string | null;
  onCancel?: () => void;
  onOverride?: () => void;
  onClose?: () => void;
  busy?: boolean;
};

export function TaskDetailsTab({
  detail,
  loading,
  error,
  onCancel,
  onOverride,
  onClose,
  busy,
}: Props) {
  if (loading) return <p className="task-desc">Loading details…</p>;
  if (error) return <p className="error">{error}</p>;
  if (!detail) return <p className="task-desc">No execution detail.</p>;

  const fr = detail.final_review;

  return (
    <div className="tb-sect">
      <dl className="drawer-props">
        <dt>Assignee</dt>
        <dd>{detail.assignee?.label ?? "—"}</dd>
        <dt>Delivery owner</dt>
        <dd>{detail.delivery_owner?.label ?? "—"}</dd>
        <dt>Stage</dt>
        <dd>{detail.stage}</dd>
        <dt>Scope revision</dt>
        <dd>{detail.scope_revision}</dd>
        <dt>Project</dt>
        <dd>{detail.project?.name ?? "—"}</dd>
        <dt>Expected steps</dt>
        <dd>{detail.expected_steps.join(" → ") || "—"}</dd>
        <dt>Final review</dt>
        <dd>
          {fr.required
            ? fr.satisfied
              ? "Satisfied"
              : `Required — ${fr.hold_reason ?? "pending"}`
            : "Not required"}
        </dd>
        <dt>Close gate</dt>
        <dd>
          {detail.permitted_actions.includes("close")
            ? "Human approval to close"
            : "—"}
        </dd>
      </dl>

      <div className="row gap" style={{ marginTop: 16 }}>
        {canCancel(detail) && onCancel ? (
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel task
          </button>
        ) : null}
        {canOverride(detail) && onOverride ? (
          <button type="button" className="btn" disabled={busy} onClick={onOverride}>
            Override move
          </button>
        ) : null}
        {canClose(detail) && onClose ? (
          <button type="button" className="primary" disabled={busy} onClick={onClose}>
            Close task
          </button>
        ) : null}
      </div>
    </div>
  );
}