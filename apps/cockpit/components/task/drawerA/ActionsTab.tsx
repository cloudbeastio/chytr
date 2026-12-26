"use client";

import { useState } from "react";
import { Icon, type IconName } from "@/components/task/drawerA/icons";
import { STAGE_LABEL } from "@/components/task/taskExecutionLabels";
import { allowedDropStatuses, hasPermittedAction } from "@/lib/execution/permittedActions";
import type { ExecSummary, TaskStage } from "@/lib/execution/types";
import type { AgentRuntime } from "@/lib/cbmain";
import { OWNER_USER_ID } from "@/lib/types";

export type DrawerActionId =
  | "chat"
  | "message"
  | "open_decision"
  | "request_promote"
  | "edit"
  | "reassign"
  | "view_pr"
  | "override"
  | "close"
  | "cancel";

type ActionDef = { id: DrawerActionId; icon: IconName; title: string; hint: string };

const GROUPS: Array<{ label: string; actions: ActionDef[] }> = [
  {
    label: "Communicate",
    actions: [
      { id: "chat", icon: "chat", title: "Chat with Goose", hint: "Discuss this task privately or continue a thread." },
      { id: "message", icon: "send", title: "Message agent", hint: "Send instructions to the current work item." },
      { id: "open_decision", icon: "decision", title: "Open decision", hint: "A decision on this task is waiting for you." },
    ],
  },
  {
    label: "Manage task",
    actions: [
      { id: "request_promote", icon: "promote", title: "Request promote", hint: "Move this task from backlog to todo." },
      { id: "edit", icon: "edit", title: "Edit task", hint: "Update title, scope or project." },
      { id: "reassign", icon: "person", title: "Reassign", hint: "Choose a new assignee." },
      { id: "view_pr", icon: "branch", title: "View pull request", hint: "Review the linked change and checks." },
    ],
  },
  {
    label: "Change status",
    actions: [
      { id: "override", icon: "move", title: "Override move", hint: "Choose a permitted stage and confirm the move." },
      { id: "close", icon: "check", title: "Close task", hint: "Check reviews and linked changes before closing." },
      { id: "cancel", icon: "stop", title: "Cancel task", hint: "Stop work after confirmation." },
    ],
  },
];

/** Stages Override may target — `override` permits these (permittedActions.ts). */
const OVERRIDE_STAGES: TaskStage[] = ["backlog", "todo", "doing", "review", "stuck"];

type Props = {
  summary: ExecSummary | null;
  currentStage: TaskStage;
  prUrl: string | null;
  runtimes: AgentRuntime[];
  currentAssigneeKey: string;
  currentAssigneeLabel: string;
  messageTargetLabel: string;
  closeWarning: string | null;
  busy: boolean;
  /** Open the pane for one action (from outside, e.g. the header). */
  pane: DrawerActionId | null;
  onPaneChange: (pane: DrawerActionId | null) => void;
  onChat: () => void;
  onMessage: () => void;
  onEdit: () => void;
  onOpenDecision: () => void;
  onPromote: () => Promise<void> | void;
  onReassign: (assigneeType: string, assigneeId: string) => Promise<void> | void;
  onOverride: (stage: TaskStage, note: string) => Promise<void> | void;
  onCloseTask: () => Promise<void> | void;
  onCancelTask: (reason: string) => Promise<void> | void;
};

/** Which actions to show — anything the server did not permit is hidden. */
export function visibleActions(summary: ExecSummary | null, prUrl: string | null): Set<DrawerActionId> {
  const out = new Set<DrawerActionId>(["chat", "edit"]);
  if (!summary) return out;
  const p = (a: Parameters<typeof hasPermittedAction>[1]) => hasPermittedAction(summary, a);
  if (p("message")) out.add("message");
  if (p("open_decision")) out.add("open_decision");
  if (p("request_promote")) out.add("request_promote");
  if (p("reassign")) out.add("reassign");
  if (p("view_pr") && prUrl) out.add("view_pr");
  if (p("override")) out.add("override");
  if (p("close")) out.add("close");
  if (p("cancel")) out.add("cancel");
  return out;
}

export function ActionsTab(props: Props) {
  const { summary, prUrl, pane, onPaneChange, busy } = props;
  const visible = visibleActions(summary, prUrl);

  function run(id: DrawerActionId) {
    switch (id) {
      case "chat":
        props.onChat();
        return;
      case "message":
        props.onMessage();
        return;
      case "edit":
        props.onEdit();
        return;
      case "open_decision":
        props.onOpenDecision();
        return;
      case "view_pr":
        if (prUrl) window.open(prUrl, "_blank", "noopener,noreferrer");
        return;
      default:
        onPaneChange(id);
    }
  }

  if (pane) {
    return (
      <ActionPane
        {...props}
        pane={pane}
        busy={busy}
        onBack={() => onPaneChange(null)}
      />
    );
  }

  return (
    <div className="tda-pane" data-testid="tda-actions">
      {GROUPS.map((g) => {
        const acts = g.actions.filter((a) => visible.has(a.id));
        if (acts.length === 0) return null;
        return (
          <div className="tda-group" key={g.label}>
            <div className="tda-label">{g.label}</div>
            {acts.map((a) => (
              <button
                type="button"
                className="tda-resource"
                key={a.id}
                data-action={a.id}
                disabled={busy && a.id !== "chat"}
                onClick={() => run(a.id)}
              >
                <span className="tda-node">
                  <Icon name={a.icon} />
                </span>
                <span>
                  <b>{a.title}</b>
                  <small>{a.hint}</small>
                </span>
                <Icon name={a.id === "view_pr" ? "arrow" : "right"} size={15} />
              </button>
            ))}
          </div>
        );
      })}
      <div className="tda-hint">
        Actions depend on permissions and task stage. Promotion and pending decisions appear here when relevant.
      </div>
    </div>
  );
}

function ActionPane({
  pane,
  summary,
  currentStage,
  runtimes,
  currentAssigneeKey,
  currentAssigneeLabel,
  closeWarning,
  busy,
  onBack,
  onPromote,
  onReassign,
  onOverride,
  onCloseTask,
  onCancelTask,
}: Props & { pane: DrawerActionId; onBack: () => void }) {
  const [stage, setStage] = useState<TaskStage | null>(null);
  const [note, setNote] = useState("");
  const [assignee, setAssignee] = useState(currentAssigneeKey);

  const def = GROUPS.flatMap((g) => g.actions).find((a) => a.id === pane);
  const overrideStages = summary
    ? allowedDropStatuses(summary).filter((s) => OVERRIDE_STAGES.includes(s) && s !== currentStage)
    : [];
  const stuckNeedsNote = pane === "override" && stage === "stuck" && !note.trim();

  async function confirm() {
    if (pane === "override") {
      if (!stage || stuckNeedsNote) return;
      await onOverride(stage, note.trim());
    } else if (pane === "close") {
      await onCloseTask();
    } else if (pane === "cancel") {
      await onCancelTask(note.trim());
    } else if (pane === "request_promote") {
      await onPromote();
    } else if (pane === "reassign") {
      if (!assignee || assignee === currentAssigneeKey) return;
      const [type, id] = assignee.split(":");
      await onReassign(type, id);
    }
    onBack();
  }

  const confirmLabel =
    pane === "override"
      ? "Confirm move"
      : pane === "close"
        ? "Close task"
        : pane === "cancel"
          ? "Cancel task"
          : pane === "request_promote"
            ? "Request promote"
            : "Reassign";
  const confirmDisabled =
    busy ||
    (pane === "override" && (!stage || stuckNeedsNote)) ||
    (pane === "reassign" && (!assignee || assignee === currentAssigneeKey));

  return (
    <div className="tda-pane" data-testid={`tda-action-${pane}`}>
      <div className="tda-apart tda-return">
        <button type="button" className="tda-link" onClick={onBack}>
          <Icon name="back" /> Back to actions
        </button>
        <span className="tda-label">Confirm</span>
      </div>
      <h2>{def?.title ?? pane}</h2>
      <p>{def?.hint}</p>

      {pane === "override" ? (
        <>
          <div className="tda-notice">Current stage: {STAGE_LABEL[currentStage] ?? currentStage}</div>
          {overrideStages.length === 0 ? (
            <p className="tda-hint">No other stage is permitted from here.</p>
          ) : (
            <div className="tda-line tda-stages" role="radiogroup" aria-label="Target stage">
              {overrideStages.map((s) => (
                <button
                  type="button"
                  key={s}
                  className="tda-btn"
                  role="radio"
                  aria-checked={stage === s}
                  onClick={() => setStage(s)}
                >
                  {STAGE_LABEL[s] ?? s}
                </button>
              ))}
            </div>
          )}
          {stage ? (
            <div className="tda-hint">
              Review move: {STAGE_LABEL[currentStage] ?? currentStage} → {STAGE_LABEL[stage] ?? stage}
            </div>
          ) : null}
          <div className="tda-draft">
            <textarea
              aria-label="Note"
              placeholder={stage === "stuck" ? "What is blocking it? (required)" : "Note (optional)"}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </>
      ) : null}

      {pane === "close" ? (
        <div className="tda-notice">
          {closeWarning ?? "Closing runs the normal close path."} Closing can merge linked changes.
          Required checks still apply.
        </div>
      ) : null}

      {pane === "cancel" ? (
        <>
          <div className="tda-notice">Cancel this task? This will stop the work.</div>
          <div className="tda-draft">
            <textarea
              aria-label="Reason"
              placeholder="Reason (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </>
      ) : null}

      {pane === "request_promote" ? (
        <div className="tda-notice">Promoting fires the desk&apos;s runtime (dispatch) once approved.</div>
      ) : null}

      {pane === "reassign" ? (
        <>
          <div className="tda-notice">Current assignee: {currentAssigneeLabel}</div>
          <select
            className="tda-select"
            aria-label="New assignee"
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
          >
            <option value={`user:${OWNER_USER_ID}`}>Me (the operator)</option>
            {runtimes
              .filter((r) => r.enabled !== false || `agent_runtime:${r.id}` === currentAssigneeKey)
              .map((r) => (
                <option key={r.id} value={`agent_runtime:${r.id}`}>
                  {r.name}
                </option>
              ))}
          </select>
          <p className="tda-hint">The server allows reassigning only while the task is in backlog or todo.</p>
        </>
      ) : null}

      <div className="tda-row-actions">
        <button
          type="button"
          className={`tda-btn${pane === "cancel" ? " is-danger" : ""}`}
          disabled={confirmDisabled}
          onClick={() => void confirm()}
          data-testid="tda-confirm"
        >
          {busy ? "Working…" : confirmLabel}
        </button>
        <button type="button" className="tda-btn" disabled={busy} onClick={onBack}>
          Go back
        </button>
      </div>
    </div>
  );
}
