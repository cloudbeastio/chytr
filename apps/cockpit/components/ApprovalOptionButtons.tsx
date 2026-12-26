"use client";

import { questionOrigin, type QuestionOrigin } from "@/lib/approvalOptions";

/**
 * T####### — one Approve button per option on an a-b-c `cockpit_question`
 * card. Replaces the single Approve button on /approvals, desk rows and the
 * approvals drawer (the /deck SwipeCard has its own option buttons). The
 * caller approves with `optionDecisionNote(option, typedNote)`.
 */
export function ApprovalOptionButtons({
  options,
  disabled,
  onPick,
  className = "btn btn-good",
}: {
  options: string[];
  disabled?: boolean;
  onPick: (option: string) => void;
  className?: string;
}) {
  const labels = "abcdefghijklmnopqrstuvwxyz";
  return (
    <>
      {options.map((opt, i) => (
        <button
          key={`${i}:${opt}`}
          type="button"
          className={className}
          disabled={disabled}
          title={`Approve with option ${labels[i] ?? i + 1}: ${opt}`}
          data-testid="approval-option"
          onClick={() => onPick(opt)}
        >
          {labels[i] ? `${labels[i]}) ` : ""}
          {opt}
        </button>
      ))}
    </>
  );
}

function shortRef(o: QuestionOrigin): string {
  const s = o.session_ref || "";
  const tail = s.split("/").filter(Boolean).pop() || s;
  return tail.length > 28 ? `${tail.slice(0, 28)}…` : tail;
}

/**
 * T####### item 6 — where a question card came from: the work item + agent
 * session that asked (metadata.origin), or an `origin missing` flag when the
 * asking session could not be resolved at creation.
 */
export function QuestionOriginLine({
  approval,
}: {
  approval: {
    item_type?: string | null;
    metadata?: Record<string, unknown> | null;
  };
}) {
  const { origin, missing } = questionOrigin(approval);
  if (!origin && !missing) return null;
  if (missing && !origin?.session_ref) {
    return (
      <p className="muted" data-testid="question-origin-missing">
        <span className="chip chip-warn">origin missing</span>{" "}
        {origin?.work_item_short_id || origin?.work_item_id
          ? `work item ${origin.work_item_short_id || origin.work_item_id} has no session — the answer goes to a fresh run`
          : "no asking work item or session was recorded — the answer cannot wake the asker directly"}
      </p>
    );
  }
  if (!origin) return null;
  return (
    <p className="muted" data-testid="question-origin">
      Asked from{" "}
      {origin.work_item_short_id || origin.work_item_id ? (
        <span className="mono">{origin.work_item_short_id || origin.work_item_id}</span>
      ) : (
        "an unknown work item"
      )}
      {origin.task_short_id ? <> on <span className="mono">{origin.task_short_id}</span></> : null}
      {origin.session_ref ? (
        <>
          {" · session "}
          {/^https?:\/\//.test(origin.session_ref) ? (
            <a href={origin.session_ref} target="_blank" rel="noreferrer" className="mono">
              {shortRef(origin)}
            </a>
          ) : (
            <span className="mono">{shortRef(origin)}</span>
          )}
        </>
      ) : null}
    </p>
  );
}
