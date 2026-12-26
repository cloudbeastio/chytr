/**
 * Types + small pure helpers for the decision-graph config editor
 * (T####### — Shortcuts-shaped Trigger → Decide → Gate → Act view over a
 * decisions.flows declaration). Gate bands and act types live in
 * `decisionPath.ts` so the editor and the dry-run share one vocabulary.
 *
 * No Supabase calls here — mirrors the plain-types style of `lib/workflows.ts`.
 * RPCs: `decisions_graph_get` / `decisions_graph_update` /
 * `decisions_graph_list` / `decisions_graph_create`.
 */

import {
  ACT_TYPES,
  GATE_BANDS,
  type ActPolicy,
  type ActPolicyAction,
  type ActType,
  type FixtureAnswer,
  type GateBand,
} from "./decisionPath";

export { ACT_TYPES, GATE_BANDS };
export type { ActPolicy, ActPolicyAction, ActType, FixtureAnswer, GateBand };

/** Acts an admin may opt into. New flows start with none of these. */
export const ACT_ALLOWLIST_OPTIONS = ["mint_approval", "enqueue", "patch"] as const satisfies readonly ActType[];

/**
 * Allowlist for the editor checkboxes. Missing, non-array, or unknown entries
 * become []. Never fills mint_approval / enqueue / patch on its own.
 */
export function actAllowlistFromServer(value: unknown): ActType[] {
  if (!Array.isArray(value)) return [];
  const allowed = new Set<string>(ACT_ALLOWLIST_OPTIONS);
  const out: ActType[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && allowed.has(entry) && !out.includes(entry as ActType)) {
      out.push(entry as ActType);
    }
  }
  return out;
}

export type DecisionFlow = {
  flow_key: string;
  description: string | null;
  enabled: boolean;
  act_policy: ActPolicy | null;
  act_allowlist: string[];
  owner_user_id: string | null;
  question_set_id: string | null;
  created_at: string;
  updated_at: string;
};

export type QuestionSpec = {
  type: string;
  instructions?: string;
  choices?: string[];
};

export type QuestionSet = {
  id: string;
  flow_key: string;
  version: number;
  questions: Record<string, QuestionSpec>;
  content_sha256: string | null;
  retrieval_spec: Record<string, unknown> | null;
  created_at: string;
};

export type ModelBinding = {
  id: string;
  instance_name: string;
  flow_key: string;
  role: string;
  provider_key: string;
  model_id: string;
  params: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
  updated_at: string;
};

export type ProviderInfo = {
  provider_key: string;
  endpoint_url: string | null;
  enabled: boolean;
};

export type WorkerInfo = {
  slug: string;
  enabled: boolean;
  schedule: string | null;
  max_work_units: number | null;
  notes: string | null;
};

export type DecisionLatestRun = {
  run_id: string;
  shadow: boolean;
  created_at: string;
  error?: string | null;
  answers: FixtureAnswer[];
};

export type DecisionFlowListRow = {
  flow_key: string;
  description: string | null;
  enabled: boolean;
  updated_at: string;
  question_set_version: number | null;
  binding_count: number;
};

export type DecisionGraphDetail = {
  flow: DecisionFlow;
  question_set: QuestionSet | null;
  model_bindings: ModelBinding[];
  providers: ProviderInfo[];
  worker: WorkerInfo | null;
  subject_kinds: string[];
  can_edit: boolean;
  latest_run?: DecisionLatestRun | null;
};

/**
 * Fill in `{type:"none"}` for any gate band missing from `act_policy.actions`
 * and `{}` for missing thresholds, so the editor component never has to
 * special-case "actions might be undefined" (a flow read before this feature
 * shipped may carry only `thresholds`).
 */
export function normalizeActPolicy(
  actPolicy: ActPolicy | null | undefined,
): { thresholds: Record<string, number>; actions: Record<GateBand, ActPolicyAction> } {
  const thresholds = { ...(actPolicy?.thresholds ?? {}) };
  const actions = {} as Record<GateBand, ActPolicyAction>;
  for (const band of GATE_BANDS) {
    const existing = actPolicy?.actions?.[band];
    actions[band] =
      existing && ACT_TYPES.includes(existing.type) ? { type: existing.type } : { type: "none" };
  }
  return { thresholds, actions };
}
