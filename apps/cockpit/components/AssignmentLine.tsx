"use client";

/**
 * Assignment + route line for a task-fronting approval card (§8.2 / §12 of
 * (internal design doc)).
 *
 * WHY THIS IS LOAD-BEARING, NOT COSMETIC. Approving a *promote / proposed*
 * agent-assigned task flips it `backlog → todo`, which can dispatch a live
 * agent on the click; approving a the operator-assigned one just puts it on his board.
 * Same click, materially different consequence. And with N projects each
 * declaring `instant` or `drain`, that one click now has N possible latencies
 * — so the card has to say which route it will take BEFORE it is clicked.
 *
 * Do not mount on `task_close_ack`. That click marks the task `done` (or
 * sends it back to `doing` on reject). Claiming a dispatch here is a lie —
 * T####### showed "assign to CB Meetings / pick up on the click" on a close
 * card whose trigger is `doing|review → done`.
 *
 * Two sources, in this order:
 *   1. The LIVE resolved route (`project_dispatch_route`, recomputed on every
 *      render by the task-context route) — authoritative, because a job can be
 *      disabled or re-moded after the card was minted.
 *   2. The card's own `metadata.assignment` — the producer's stated intent,
 *      used for the label/rationale and as the whole line's fallback on cards
 *      minted before the live route existed.
 *
 * When the two disagree, the LIVE route wins and the disagreement is shown —
 * a card that promises instant dispatch into a project that can no longer
 * honour it is exactly the thing this line exists to stop.
 */

import { OWNER_USER_ID, type CardAssignment, type DispatchRoute, type Task } from "@/lib/types";

export type AssignmentLineProps = {
  /** `approvals.metadata.assignment`, if the producer set one. */
  assignment?: CardAssignment | null;
  /** Live route resolved by `project_dispatch_route` at render time. */
  route?: DispatchRoute | null;
  /** The linked task, when the card fronts one. */
  task?: Task | null;
  /** Close-ack approve is `done`, not backlog→todo — never render. */
  itemType?: string;
};

function readAssignment(meta: unknown): CardAssignment | null {
  if (!meta || typeof meta !== "object") return null;
  const a = (meta as Record<string, unknown>).assignment;
  if (!a || typeof a !== "object") return null;
  return a as CardAssignment;
}

/** `approvals.metadata` → the §8.2 assignment block, or null. Exported so
 * mount sites don't each re-implement the shape check. */
export function assignmentFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): CardAssignment | null {
  return readAssignment(metadata);
}

export function AssignmentLine({
  assignment,
  route,
  task,
  itemType,
}: AssignmentLineProps) {
  // Close-ack: approve = done. This line's copy is backlog→todo dispatch.
  if (itemType === "task_close_ack") return null;

  const isAgent =
    task?.assignee_type === "agent_runtime" ||
    (!task && assignment?.assignee_type === "agent_runtime");

  const who =
    (task?.assignee_type === "agent_runtime"
      ? route?.runtime_name || assignment?.assignee_label
      : assignment?.assignee_label) ||
    "an agent runtime";
  // The person deciding the card owns these tasks: say "your board", not the label the card was minted
  // with. A task given to somebody else still names them.
  const personId = task?.assignee_id ?? assignment?.assignee_id;
  const otherPerson =
    personId && personId !== OWNER_USER_ID ? assignment?.assignee_label : null;

  // Nothing worth saying: no task, no assignment block.
  if (!task && !assignment) return null;

  const mode = route?.mode ?? assignment?.route ?? null;
  const detail = route?.ok
    ? route.route_detail
    : (assignment?.route_detail ?? null);
  const blocked = route ? route.ok === false : false;

  // Human-assigned: no dispatch, no latency — say so plainly and stop.
  if (!isAgent) {
    return (
      <div className="assign-line assign-user">
        <style>{ASSIGN_STYLE}</style>
        <span className="assign-icon" aria-hidden="true">
          ●
        </span>
        <span>
          Approving puts this on{" "}
          {otherPerson ? (
            <>
              <strong>{otherPerson}</strong>&rsquo;s
            </>
          ) : (
            <strong>your</strong>
          )}{" "}
          board. Nothing is dispatched.
        </span>
      </div>
    );
  }

  return (
    <div className={`assign-line ${blocked ? "assign-blocked" : "assign-agent"}`}>
      <style>{ASSIGN_STYLE}</style>
      <span className="assign-icon" aria-hidden="true">
        {blocked ? "▲" : "▸"}
      </span>
      <span>
        Approving assigns this to <strong>{who}</strong>
        {route?.project_name ? <> ({route.project_name})</> : null}
        {blocked ? (
          <>
            {" "}
            — but it <strong>cannot run</strong>:{" "}
            {route?.missing || "no dispatch path"}.
          </>
        ) : detail ? (
          <> — it will pick this up {detail}.</>
        ) : mode === "drain" ? (
          <> — it will pick this up on its next scheduled wake.</>
        ) : mode === "instant" ? (
          <> — it will pick this up on the click.</>
        ) : (
          <>. Route undeclared — this project has no dispatch mode set.</>
        )}
        {route && route.mode_source === "derived" && !blocked ? (
          <span className="assign-note">
            {" "}
            (route derived from the runtime&rsquo;s jobs — this project has not
            declared a dispatch mode)
          </span>
        ) : null}
        {assignment?.route && mode && assignment.route !== mode ? (
          <span className="assign-note">
            {" "}
            (card was minted claiming <code>{assignment.route}</code>; the project
            now declares <code>{mode}</code>)
          </span>
        ) : null}
      </span>
      {assignment?.rationale ? (
        <span className="assign-why">{assignment.rationale}</span>
      ) : null}
    </div>
  );
}

const ASSIGN_STYLE = `
.assign-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 8px 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, #2a2a2a);
  background: var(--panel-2, rgba(255,255,255,0.03));
  font-size: 13px;
  line-height: 1.45;
}
.assign-line .assign-icon { font-size: 11px; opacity: 0.8; }
.assign-agent { border-color: color-mix(in srgb, var(--good, #3fb950) 45%, transparent); }
.assign-blocked { border-color: color-mix(in srgb, var(--warn, #d29922) 60%, transparent); }
.assign-user { opacity: 0.9; }
.assign-note { opacity: 0.7; }
.assign-why {
  flex-basis: 100%;
  opacity: 0.75;
  font-style: italic;
}
.assign-line code {
  font-size: 12px;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--panel, rgba(255,255,255,0.06));
}
`;
