/**
 * T####### — "Bounced #n — see findings" marker for bounced tasks, pure helpers.
 *
 * A QA fail / reviewer reject sends the task to `todo` and stamps
 * `tasks.metadata.bounce`. No path-alias imports on purpose: tests import this
 * file directly under node's type stripping (same convention as kicksOff.ts).
 */

export type TaskBounce = {
  count: number;
  stage?: "qa" | "review" | string | null;
  outcome?: "fail" | "reject" | string | null;
  at?: string | null;
  by?: string | null;
  findings?: string | null;
  pr_url?: string | null;
  branch?: string | null;
  to?: "todo" | "stuck" | string | null;
};

export type BounceMarkerTask = {
  status?: string | null;
  metadata?: Record<string, unknown> | null;
};

const TOOLTIP_MAX = 200;

/** metadata.bounce when it carries a positive numeric count, else null. */
export function taskBounce(task: BounceMarkerTask | null | undefined): TaskBounce | null {
  const b = (task?.metadata as Record<string, unknown> | null | undefined)?.bounce;
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const count = Number((b as { count?: unknown }).count);
  if (!Number.isFinite(count) || count <= 0) return null;
  return { ...(b as TaskBounce), count };
}

/** Marker label for a bounced task sitting in todo or doing, else null. */
export function bounceLabel(task: BounceMarkerTask | null | undefined): string | null {
  if (!task || (task.status !== "todo" && task.status !== "doing")) return null;
  const b = taskBounce(task);
  return b ? `Bounced #${b.count} — see findings` : null;
}

/** First ~200 chars of the findings for the marker's title attribute. */
export function bounceTooltip(task: BounceMarkerTask | null | undefined): string | undefined {
  const f = taskBounce(task)?.findings;
  if (typeof f !== "string" || !f.trim()) return undefined;
  const s = f.trim();
  return s.length > TOOLTIP_MAX ? `${s.slice(0, TOOLTIP_MAX)}…` : s;
}

/** "QA" / "review" for the drawer heading. */
export function bounceStageLabel(stage: string | null | undefined): string {
  return stage === "qa" ? "QA" : stage === "review" ? "review" : "a gate";
}
