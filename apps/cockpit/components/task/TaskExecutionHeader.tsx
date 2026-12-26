"use client";

import type { ExecSummary } from "@/lib/execution/types";
import {
  nextActorChainText,
  nextActorLabel,
  nextActorReasonText,
} from "@/lib/execution/nextActor";
import { pickPrimaryAction, primaryActionLabel } from "@/lib/execution/permittedActions";
import { STAGE_LABEL } from "@/components/task/taskExecutionLabels";

type Props = {
  summary: ExecSummary;
  stageLabel?: string;
  onPrimaryAction?: (action: NonNullable<ReturnType<typeof pickPrimaryAction>>) => void;
  busy?: boolean;
};

export function TaskExecutionHeader({
  summary,
  stageLabel,
  onPrimaryAction,
  busy,
}: Props) {
  const primary = pickPrimaryAction(summary);
  const findings = summary.findings_latest;
  const stage =
    stageLabel ?? STAGE_LABEL[summary.stage as keyof typeof STAGE_LABEL] ?? summary.stage;

  return (
    <header className="tb-sect" style={{ marginTop: 0, borderTop: "none" }}>
      <div className="tb-eyebrow">
        <span className="mono" style={{ opacity: 0.7 }}>
          {summary.short_id}
        </span>
        <span>{stage}</span>
      </div>
      <p className="task-desc" style={{ marginBottom: 8 }}>
        <strong>Delivery:</strong>{" "}
        {summary.delivery_owner?.label ?? summary.assignee?.label ?? "Unassigned"}
        {" · "}
        <strong>Next:</strong> {nextActorChainText(summary)}
      </p>
      {findings ? (
        <p className="task-desc">
          <strong>
            {findings.stage.toUpperCase()} {findings.outcome}:
          </strong>{" "}
          {findings.summary}
        </p>
      ) : null}
      {summary.next_actor ? (
        <p className="muted task-desc">
          {nextActorLabel(summary.next_actor)}
          {summary.next_actor.reason
            ? ` — ${nextActorReasonText(summary.next_actor.reason)}`
            : null}
        </p>
      ) : null}
      {primary && onPrimaryAction ? (
        <div className="row gap" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => onPrimaryAction(primary)}
          >
            {primaryActionLabel(primary)}
          </button>
        </div>
      ) : null}
    </header>
  );
}