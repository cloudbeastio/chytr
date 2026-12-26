/** Presentation helpers for server-computed permitted_actions (T####### A-ui). */

import type { ExecSummary, PermittedAction, TaskStage } from "./types.ts";
import { PERMITTED_ACTIONS } from "./types.ts";

const PRIMARY_ACTION_ORDER: PermittedAction[] = [
  "open_decision",
  "request_promote",
  "message",
];

/**
 * Board drag targets vs permitted_actions (§3.1.2 + TasksBoard/TaskDrawer move rules):
 * - `override` (task_human_move / task_reopen): backlog, todo, doing, review, stuck — not qa
 * - `close`: done
 * - `cancel`: cancelled
 */
const OVERRIDE_DROP_STATUSES: TaskStage[] = [
  "backlog",
  "todo",
  "doing",
  "review",
  "stuck",
];

export function hasPermittedAction(
  summary: ExecSummary,
  action: PermittedAction,
): boolean {
  return summary.permitted_actions.includes(action);
}

export function canCancel(summary: ExecSummary): boolean {
  return hasPermittedAction(summary, "cancel");
}

export function canOverride(summary: ExecSummary): boolean {
  return hasPermittedAction(summary, "override");
}

export function canClose(summary: ExecSummary): boolean {
  return hasPermittedAction(summary, "close");
}

export function pickPrimaryAction(
  summary: ExecSummary,
): PermittedAction | null {
  for (const action of PRIMARY_ACTION_ORDER) {
    if (hasPermittedAction(summary, action)) return action;
  }
  return null;
}

export function allowedDropStatuses(summary: ExecSummary): TaskStage[] {
  const out = new Set<TaskStage>();
  if (hasPermittedAction(summary, "override")) {
    for (const s of OVERRIDE_DROP_STATUSES) out.add(s);
  }
  if (hasPermittedAction(summary, "close")) {
    out.add("done");
  }
  if (hasPermittedAction(summary, "cancel")) {
    out.add("cancelled");
  }
  return [...out];
}

export function primaryActionLabel(action: PermittedAction): string {
  switch (action) {
    case "open_decision":
      return "Open decision";
    case "request_promote":
      return "Request promote";
    case "message":
      return "Message";
    case "reassign":
      return "Reassign";
    case "cancel":
      return "Cancel";
    case "override":
      return "Override";
    case "close":
      return "Close";
    case "view_pr":
      return "View PR";
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return action;
    }
  }
}

export function assertPermittedActionUnion(action: PermittedAction): void {
  switch (action) {
    case "message":
    case "request_promote":
    case "reassign":
    case "cancel":
    case "override":
    case "close":
    case "open_decision":
    case "view_pr":
      return;
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
    }
  }
}

export function allPermittedActions(): readonly PermittedAction[] {
  return PERMITTED_ACTIONS;
}