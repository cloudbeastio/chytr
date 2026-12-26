/** Browser ping so the Decision Flows list reloads after a create. */
export const DECISION_FLOWS_CHANGED_EVENT = "cb:decision-flows-changed";

export function notifyDecisionFlowsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(DECISION_FLOWS_CHANGED_EVENT));
}
