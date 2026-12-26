"use client";

/**
 * T####### — "Add to home" / "On home" toggle for one metric. Used on each
 * /goals tile, in the metric drawer and on each measure in the charter
 * drawer. Renders nothing when the New UI is off (the nav store is disabled),
 * and nothing for a not-yet-available metric unless it is already on Home.
 *
 * Always rendered as a SIBLING of any clickable tile, never nested in a
 * <button>.
 */

import { useNavItems } from "@/components/navItemsStore";
import { toggleHomeGoalSaved, useHomeGoals } from "@/components/homeGoalsStore";
import {
  HOME_GOALS_FULL_MESSAGE,
  MAX_HOME_GOALS,
  isOnHome,
  showHomeGoalToggle,
} from "@/lib/homeGoals";

export function HomeGoalToggle({
  metricKey,
  availability,
  label,
}: {
  metricKey: string;
  availability?: string | null;
  /** Metric name, for the accessible label. */
  label?: string;
}) {
  const nav = useNavItems();
  const home = useHomeGoals();
  if (!nav.enabled) return null;
  const on = isOnHome(home.goals, metricKey);
  if (!showHomeGoalToggle(availability, on)) return null;
  const full = !on && home.goals.length >= MAX_HOME_GOALS;
  const busy = home.saving === metricKey;
  const disabled = !home.loaded || full || (home.saving !== null && !busy) || busy;
  const name = label || metricKey;
  const error = home.error && home.errorKey === metricKey ? home.error : null;
  return (
    <span className="home-goal-toggle" data-testid="home-goal-toggle" data-metric-key={metricKey}>
      <button
        type="button"
        className={on ? "btn btn-good home-goal-toggle-btn" : "btn home-goal-toggle-btn"}
        aria-pressed={on}
        aria-label={on ? `Remove ${name} from Home` : `Add ${name} to Home`}
        disabled={disabled}
        title={full ? HOME_GOALS_FULL_MESSAGE : on ? "Shown on Home. Click to remove." : "Show this goal on Home"}
        onClick={(e) => {
          e.stopPropagation();
          void toggleHomeGoalSaved(metricKey);
        }}
      >
        {busy ? "Saving…" : on ? "✓ On home" : "Add to home"}
      </button>
      {full ? (
        <span className="home-goal-toggle-note muted" data-testid="home-goal-toggle-full">
          {HOME_GOALS_FULL_MESSAGE}
        </span>
      ) : null}
      {error ? (
        <span className="home-goal-toggle-note home-goal-toggle-err" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
