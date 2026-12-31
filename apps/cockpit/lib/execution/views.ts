/** /tasks view filters over ExecSummary[] (§4.1). Pure — no React. */

import type { ExecSummary, TaskViewId } from "./types.ts";
import { isTaskViewId, TASK_VIEW_IDS } from "./types.ts";

export type ViewerIdentity = {
  userId: string;
};

function viewerOwnsActor(
  actor: { type?: string; kind?: string; id: string | null } | null,
  viewerId: string,
): boolean {
  if (!actor?.id) return false;
  const t = actor.type ?? actor.kind ?? "";
  if (t === "user" || t === "human") return actor.id === viewerId;
  return actor.id === viewerId;
}

export function filterSummariesForView(
  summaries: ExecSummary[],
  view: TaskViewId,
  viewer: ViewerIdentity,
): ExecSummary[] {
  switch (view) {
    case "all":
    // T#######: Upcoming is a list grouped by due day (lib/execution/upcoming.ts),
    // not a summary filter — every row it loaded stays in.
    case "upcoming":
      return summaries;
    case "mine":
      return summaries.filter(
        (s) =>
          viewerOwnsActor(s.next_actor, viewer.userId) ||
          viewerOwnsActor(s.assignee, viewer.userId),
      );
    case "blocked":
      return summaries.filter(
        (s) => s.blockers.length > 0 || s.stage === "stuck",
      );
    case "needs_me": {
      const acts = new Set(["open_decision", "request_promote", "close"]);
      return summaries.filter((s) => {
        if (s.next_actor?.kind !== "human") return false;
        if (!viewerOwnsActor(s.next_actor, viewer.userId)) return false;
        return s.permitted_actions.some((a) => acts.has(a));
      });
    }
    default: {
      const _exhaustive: never = view;
      void _exhaustive;
      return summaries;
    }
  }
}

export function parseTaskView(searchParam: string | null | undefined): TaskViewId {
  const v = (searchParam ?? "").trim().toLowerCase();
  if (isTaskViewId(v)) return v;
  return "all";
}

/** Build a tasks URL, preserving unrelated query params (e.g. `open=` deep links). */
export function tasksViewSearchParams(
  current: URLSearchParams,
  view: TaskViewId,
): URLSearchParams {
  const next = new URLSearchParams(current);
  if (view === "all") {
    next.delete("view");
  } else {
    next.set("view", view);
  }
  return next;
}

export function tasksPathWithView(pathname: string, view: TaskViewId): string {
  const params = new URLSearchParams();
  if (view !== "all") params.set("view", view);
  const q = params.toString();
  return q ? `${pathname}?${q}` : pathname;
}

export const TASK_VIEW_OPTIONS: readonly TaskViewId[] = TASK_VIEW_IDS;