/**
 * Capability route preview display (T####### C-routing). Pure read-model formatting.
 */

export const ROUTE_PREVIEW_STATES = [
  "routed",
  "held_wip",
  "disabled_default",
  "no_eligible_route",
] as const;

export type RoutePreviewState = (typeof ROUTE_PREVIEW_STATES)[number];

export type RoutePreviewCandidate = {
  route_kind: string;
  runtime_id?: string | null;
  workflow_template_id?: string | null;
  label: string;
  source: "binding" | "default";
  eligible: boolean;
  filtered_by?: string | null;
};

export type RoutePreviewChosen = {
  route_kind?: string;
  runtime_id?: string | null;
  workflow_template_id?: string | null;
  label?: string;
  source?: string;
};

export type RoutePreviewResult = {
  state: RoutePreviewState | string;
  capability_key: string;
  owning_desk: { id: string; name: string };
  binding_id?: string | null;
  chosen?: RoutePreviewChosen | null;
  candidates: RoutePreviewCandidate[];
  reason?: string | null;
};

export type RoutePreviewDescription = {
  stateLabel: string;
  message: string;
};

export const CAPABILITY_PREVIEW_API = "/cockpit/api/capabilities/preview";

export const PREVIEW_UNAVAILABLE_MESSAGE = "preview unavailable";

const STATE_LABEL: Record<RoutePreviewState, string> = {
  routed: "Routed",
  held_wip: "Held at WIP cap",
  disabled_default: "Default route disabled",
  no_eligible_route: "No eligible specialist",
};

const FILTER_WORDS: Record<string, string> = {
  binding_disabled: "binding disabled",
  runtime_disabled: "runtime disabled",
  workflow_inactive: "workflow inactive",
  no_grant: "no specialist grant",
  wip_cap: "WIP cap",
};

function filterWords(key: string): string {
  return FILTER_WORDS[key] ?? key.replace(/_/g, " ");
}

function disabledRouteTarget(result: RoutePreviewResult): string {
  const disabled = result.candidates.filter(
    (c) =>
      !c.eligible &&
      (c.filtered_by === "binding_disabled" ||
        c.filtered_by === "runtime_disabled"),
  );
  const preferred =
    disabled.find((c) => c.source === "default") ?? disabled[0];
  if (preferred?.label?.trim()) return preferred.label.trim();
  const chosenLabel = result.chosen?.label?.trim();
  if (chosenLabel) return chosenLabel;
  if (result.reason?.trim()) return result.reason.trim();
  return "route";
}

function isRoutePreviewState(s: string): s is RoutePreviewState {
  return (ROUTE_PREVIEW_STATES as readonly string[]).includes(s);
}

export function describeRoutePreview(
  result: RoutePreviewResult | null,
  options?: { unavailable?: boolean },
): RoutePreviewDescription {
  if (options?.unavailable || !result) {
    return {
      stateLabel: "Preview unavailable",
      message: PREVIEW_UNAVAILABLE_MESSAGE,
    };
  }

  const state = result.state;
  if (!isRoutePreviewState(state)) {
    return {
      stateLabel: "Preview unavailable",
      message: PREVIEW_UNAVAILABLE_MESSAGE,
    };
  }

  const stateLabel = STATE_LABEL[state];

  switch (state) {
    case "routed": {
      const who =
        result.chosen?.label?.trim() ||
        result.candidates.find((c) => c.eligible)?.label?.trim() ||
        "a route";
      return {
        stateLabel,
        message: `Would route to ${who}. Nothing was created.`,
      };
    }
    case "held_wip":
      return {
        stateLabel,
        message:
          "Eligible specialists are at WIP capacity. Waiting on a release. Nothing was created.",
      };
    case "disabled_default":
      return {
        stateLabel,
        message: `default route disabled: ${disabledRouteTarget(result)}`,
      };
    case "no_eligible_route": {
      const removals = result.candidates
        .filter((c) => !c.eligible && c.filtered_by)
        .map(
          (c) =>
            `${c.label} (${filterWords(String(c.filtered_by))})`,
        );
      const suffix = removals.length ? ` — ${removals.join("; ")}` : "";
      return {
        stateLabel,
        message: `no eligible specialist${suffix}`,
      };
    }
    default:
      return {
        stateLabel: "Preview unavailable",
        message: PREVIEW_UNAVAILABLE_MESSAGE,
      };
  }
}

export function capabilityPreviewSearchParams(
  projectId: string,
  capabilityKey: string,
  taskId?: string | null,
): string {
  const qs = new URLSearchParams({
    capability_key: capabilityKey,
    project_id: projectId,
  });
  if (taskId) qs.set("task_id", taskId);
  return `${CAPABILITY_PREVIEW_API}?${qs.toString()}`;
}