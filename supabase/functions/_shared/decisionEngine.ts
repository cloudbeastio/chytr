/**
 * Classification engine: decide(flow, state) — typed answers, shadow-safe (Rank-1).
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  anthropicMessages,
  JSON_ONLY_INSTRUCTION,
  parseModelJson,
} from "./anthropicMessages.ts";
import { loadPinnedSkill } from "./decisionPromptPin.ts";
import { sha256Hex } from "./hash.ts";
import { readSkillContent } from "./skillLoader.ts";
import { getAnthropicApiKey } from "./anthropicKey.ts";
import { errorMessage } from "./errorSerialize.ts";
import {
  DecisionClassError,
  type GenericJobMsg,
  type GenericJobResult,
  processGenericFlowJob,
} from "./decisionGenericFlow.ts";
import {
  assertReadinessChoice,
  buildPromotionReadinessModelContext,
  buildPromotionReadinessSystemPrompt,
  evidenceStateSha256,
  FLOW_KEY as PROMOTION_FLOW_KEY,
  gateForReadiness,
  QUESTION_KEY,
  type PromotionEvidence,
} from "./decisionPromotionReadiness.ts";

export type ActivityQualityState = {
  activity_id: string;
  type: string;
  summary: string;
  content_snippet: string;
  live_quality_class?: string | null;
};

export type DecisionAnswer = {
  question_key: string;
  answer_type: "choice" | "score" | "noul";
  answer_choice?: string | null;
  answer_score?: number | null;
  answer_noul?: number | null;
  confidence: number;
  gate: {
    threshold_at_decision: number;
    verdict: "auto" | "hold" | "escalate" | "blocked_by_rule";
    rule_gate_reason?: string | null;
    acted: boolean;
  };
};

export type DecisionResult = {
  run_id: string;
  flow_key: string;
  shadow: boolean;
  answers: DecisionAnswer[];
  prompt_pin?: { gitRef: string; contentSha256: string };
};

type FlowRow = {
  flow_key: string;
  question_set_id: string;
  act_policy: { thresholds?: Record<string, number> };
};

type BindingRow = {
  provider_key: string;
  model_id: string;
};

// decisions.* is NOT exposed through PostgREST on the hosted project, so every
// read/write goes through a public SECURITY DEFINER wrapper (T#######).
export async function resolveBinding(sb: SupabaseClient, flowKey: string): Promise<BindingRow> {
  const { data, error } = await sb.rpc("decisions_binding_get", {
    p_flow_key: flowKey,
    p_role: "primary",
  });
  if (error) throw new Error(`decision_binding_lookup_failed:${flowKey}: ${errorMessage(error)}`);
  if (!data) throw new Error(`decision_binding_missing:${flowKey}`);
  return data as BindingRow;
}

async function resolveFlow(sb: SupabaseClient, flowKey: string): Promise<FlowRow> {
  const { data, error } = await sb.rpc("decisions_flow_get", { p_flow_key: flowKey });
  if (error) throw new Error(`decision_flow_lookup_failed:${flowKey}: ${errorMessage(error)}`);
  if (!data) throw new Error(`decision_flow_disabled:${flowKey}`);
  return data as FlowRow;
}

export async function providerApiKey(sb: SupabaseClient, providerKey: string): Promise<string | null> {
  // T#######: the Anthropic key has one home — Settings > Integrations — read only
  // through the shared resolver. The LLMs-page provider token is never read for
  // anthropic (decisions_provider_api_key also returns NULL for it).
  if (providerKey === "anthropic") return await getAnthropicApiKey(sb);
  const { data, error } = await sb.rpc("decisions_provider_api_key", {
    p_provider_key: providerKey,
  });
  if (error) {
    console.warn(JSON.stringify({ evt: "decisions_provider_api_key", providerKey, err: error.message }));
  }
  if (typeof data === "string" && data.trim()) return data.trim();
  return null;
}

function gateForConfidence(
  questionKey: string,
  confidence: number,
  actPolicy: FlowRow["act_policy"],
): DecisionAnswer["gate"] {
  const threshold = actPolicy?.thresholds?.[questionKey] ?? 1.0;
  return {
    threshold_at_decision: threshold,
    verdict: confidence >= threshold ? "auto" : "hold",
    acted: false,
  };
}

// Ref passed explicitly: Deno.env.set is not supported on the Supabase Edge
// runtime (T#######).
async function readSkillAtRef(slug: string, gitRef: string): Promise<string> {
  return await readSkillContent(slug, { ref: gitRef });
}

/** Rank-1: activity.quality shadow decide via Claude structured JSON. */
export async function decideActivityQuality(
  sb: SupabaseClient,
  state: ActivityQualityState,
  opts: { shadow?: boolean; routineRunId?: number | null } = {},
): Promise<DecisionResult> {
  const flowKey = "activity.quality";
  const shadow = opts.shadow !== false;
  const flow = await resolveFlow(sb, flowKey);
  const binding = await resolveBinding(sb, flowKey);
  const pin = await loadPinnedSkill(sb, "cb-activity-classifier");
  const skillText = await readSkillAtRef("cb-activity-classifier", pin.gitRef);

  const stateSha = await sha256Hex(JSON.stringify(state));
  const apiKey = await providerApiKey(sb, binding.provider_key);
  if (!apiKey) throw new Error(`decision_provider_key_missing:${binding.provider_key}`);

  const fullSystem =
    `You are the activity quality classifier (shadow=${shadow}). ` +
    `Return ONLY JSON: {"quality_class":"substantive|transactional|digest|noise","confidence":0-1}\n\n` +
    skillText +
    JSON_ONLY_INSTRUCTION;

  const t0 = Date.now();
  const { text, usage, model } = await anthropicMessages({
    model: binding.model_id,
    system: fullSystem,
    userText: JSON.stringify({
      activity_id: state.activity_id,
      type: state.type,
      subject: state.summary,
      snippet: state.content_snippet.slice(0, 4000),
    }),
    maxTokens: 1024,
    apiKey,
    source: "decision-worker",
  });
  const latencyMs = Date.now() - t0;

  const parsed = parseModelJson(text) as { quality_class?: string; confidence?: number };
  let qc = String(parsed.quality_class ?? "").toLowerCase();
  if (!["substantive", "transactional", "digest", "noise"].includes(qc)) qc = "transactional";
  const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));

  const answer: DecisionAnswer = {
    question_key: "quality_class",
    answer_type: "choice",
    answer_choice: qc,
    confidence,
    gate: gateForConfidence("quality_class", confidence, flow.act_policy),
  };

  const { data: rec, error: re } = await sb.rpc("decisions_record_run", {
    p_payload: {
      flow_key: flowKey,
      question_set_id: flow.question_set_id,
      subject_kind: "activity",
      subject_ref: state.activity_id,
      state_sha256: stateSha,
      state_ref: {
        activity_id: state.activity_id,
        live_quality_class: state.live_quality_class ?? null,
      },
      upstream_answer_ids: [],
      provider: binding.provider_key,
      model,
      shadow,
      latency_ms: latencyMs,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      routine_run_id: opts.routineRunId ?? null,
      answers: [
        {
          question_key: answer.question_key,
          answer_type: answer.answer_type,
          answer_choice: answer.answer_choice,
          confidence: answer.confidence,
          gate: answer.gate,
        },
      ],
    },
  });
  if (re) throw new Error(`decisions_record_run_failed: ${errorMessage(re)}`);
  const runId = (rec as { run_id?: string })?.run_id;
  if (!runId) throw new Error("decision_record_run_missing_run_id");

  return {
    run_id: runId,
    flow_key: flowKey,
    shadow,
    answers: [answer],
    prompt_pin: { gitRef: pin.gitRef, contentSha256: pin.contentSha256 },
  };
}

async function resolvePilotFlow(sb: SupabaseClient, flowKey: string): Promise<FlowRow> {
  const { data, error } = await sb.rpc("decisions_pilot_flow_get", { p_flow_key: flowKey });
  if (error) throw new Error(`decision_pilot_flow_lookup_failed:${flowKey}: ${errorMessage(error)}`);
  if (!data) throw new Error(`decision_pilot_flow_unavailable:${flowKey}`);
  return data as FlowRow;
}

/** Shadow pilot: promotion readiness via bound model (same binding path as activity.quality). */
export async function decidePromotionReadiness(
  sb: SupabaseClient,
  evidence: PromotionEvidence,
  opts: { shadow?: boolean; routineRunId?: number | null } = {},
): Promise<DecisionResult> {
  const flowKey = PROMOTION_FLOW_KEY;
  const shadow = opts.shadow !== false;
  const binding = await resolveBinding(sb, flowKey);
  const flow = await resolvePilotFlow(sb, flowKey);
  const stateSha = await evidenceStateSha256(evidence);
  const apiKey = await providerApiKey(sb, binding.provider_key);
  if (!apiKey) throw new Error(`decision_provider_key_missing:${binding.provider_key}`);

  const fullSystem = buildPromotionReadinessSystemPrompt(shadow);
  const t0 = Date.now();
  const { text, usage, model } = await anthropicMessages({
    model: binding.model_id,
    system: fullSystem,
    userText: buildPromotionReadinessModelContext(evidence),
    maxTokens: 1024,
    apiKey,
    source: "decision-worker",
  });
  const latencyMs = Date.now() - t0;

  const parsed = parseModelJson(text) as { answer_choice?: string; confidence?: number };
  const answerChoice = assertReadinessChoice(String(parsed.answer_choice ?? ""));
  const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5)));

  const answer: DecisionAnswer = {
    question_key: QUESTION_KEY,
    answer_type: "choice",
    answer_choice: answerChoice,
    confidence,
    gate: gateForReadiness(confidence),
  };

  const { data: rec, error: re } = await sb.rpc("decisions_record_run", {
    p_payload: {
      flow_key: flowKey,
      question_set_id: flow.question_set_id,
      subject_kind: "approval",
      subject_ref: evidence.approval_id,
      state_sha256: stateSha,
      state_ref: { approval_id: evidence.approval_id, task_id: evidence.task_id },
      upstream_answer_ids: [],
      provider: binding.provider_key,
      model,
      shadow,
      latency_ms: latencyMs,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      routine_run_id: opts.routineRunId ?? null,
      answers: [
        {
          question_key: answer.question_key,
          answer_type: answer.answer_type,
          answer_choice: answer.answer_choice,
          confidence: answer.confidence,
          gate: answer.gate,
        },
      ],
    },
  });
  if (re) throw new Error(`decisions_record_run_failed: ${errorMessage(re)}`);
  const runId = (rec as { run_id?: string })?.run_id;
  if (!runId) throw new Error("decision_record_run_missing_run_id");

  return {
    run_id: runId,
    flow_key: flowKey,
    shadow,
    answers: [answer],
  };
}

/**
 * T#######: wiring for the generic flow path (see decisionGenericFlow.ts, which holds the
 * logic and is pure). Any enabled flow with a closed choice question and a registered hook.
 */
export async function runGenericFlowJob(
  sb: SupabaseClient,
  msg: GenericJobMsg,
  routineRunId: number | null,
): Promise<GenericJobResult> {
  return await processGenericFlowJob(
    {
      rpc: async (fn, args) => {
        const { data, error } = await sb.rpc(fn, args);
        // Class only: a PostgREST message could quote row content.
        if (error) throw new DecisionClassError(`decision_rpc_failed:${fn}`);
        return data;
      },
      modelFor: async (binding) => {
        const apiKey = await providerApiKey(sb, binding.provider_key);
        if (!apiKey) throw new DecisionClassError(`decision_provider_key_missing:${binding.provider_key}`);
        return async ({ model, system, userText, maxTokens }) => {
          const out = await anthropicMessages({ model, system, userText, maxTokens, apiKey, source: "decision-worker" });
          return { text: out.text, model: out.model, usage: out.usage };
        };
      },
      sha256Hex,
    },
    msg,
    routineRunId,
  );
}
