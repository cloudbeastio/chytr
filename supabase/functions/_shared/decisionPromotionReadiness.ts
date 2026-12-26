/**
 * Promotion-readiness evidence + model prompt for task.promotion_readiness (T####### D).
 * `scorePromotionReadinessReplayOnly` is for scripts/decision-pilot-replay.mjs only — not the worker.
 */
import { sha256Hex } from "./hash.ts";

export const FLOW_KEY = "task.promotion_readiness";
export const QUESTION_KEY = "readiness";
export const READINESS_CHOICES = ["ready", "needs_work", "insufficient_evidence"] as const;
export type ReadinessChoice = (typeof READINESS_CHOICES)[number];

export type PromotionEvidence = {
  approval_id: string;
  task_id: string;
  title: string | null;
  scope: string | null;
  acceptance_criteria: unknown[];
  priority: string | null;
  due_date: string | null;
  assignee: { type: string | null; id: string | null; label: string | null };
  origin: { kind: string; verified: boolean };
  start_authority: { authorized: boolean; basis?: string };
  blockers: Array<{ kind: string }>;
  route_state: string | null;
  dependencies_unmet: number;
  gates_open: number;
  reconstruction: "ok" | "partial" | "missing";
};

export type ReadinessScore = {
  answer_choice: ReadinessChoice;
  confidence: number;
  reasons: string[];
};

const READINESS_SET = new Set<string>(READINESS_CHOICES);

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function acceptanceFilled(criteria: unknown[]): boolean {
  if (!Array.isArray(criteria) || criteria.length === 0) return false;
  return criteria.some((row) => {
    if (row && typeof row === "object" && "text" in row) {
      return isNonEmptyString((row as { text?: string }).text);
    }
    return false;
  });
}

/** Canonical evidence object for hashing (stable key order). */
export function canonicalEvidencePayload(evidence: PromotionEvidence): string {
  return JSON.stringify({
    acceptance_criteria: evidence.acceptance_criteria,
    approval_id: evidence.approval_id,
    assignee: evidence.assignee,
    blockers: evidence.blockers,
    dependencies_unmet: evidence.dependencies_unmet,
    due_date: evidence.due_date,
    gates_open: evidence.gates_open,
    origin: evidence.origin,
    priority: evidence.priority,
    reconstruction: evidence.reconstruction,
    route_state: evidence.route_state,
    scope: evidence.scope,
    start_authority: evidence.start_authority,
    task_id: evidence.task_id,
    title: evidence.title,
  });
}

export async function evidenceStateSha256(evidence: PromotionEvidence): Promise<string> {
  return await sha256Hex(canonicalEvidencePayload(evidence));
}

/** Replay script offline labeller only — never call from decision-worker. */
export function scorePromotionReadinessReplayOnly(evidence: PromotionEvidence): ReadinessScore {
  const reasons: string[] = [];

  if (evidence.reconstruction === "missing") {
    return {
      answer_choice: "insufficient_evidence",
      confidence: 0.9,
      reasons: ["evidence_missing"],
    };
  }

  if (evidence.origin.kind !== "ad_hoc" || !evidence.origin.verified) {
    reasons.push("origin_not_verified_ad_hoc");
    return {
      answer_choice: "insufficient_evidence",
      confidence: 0.85,
      reasons,
    };
  }

  const missingCore: string[] = [];
  if (!isNonEmptyString(evidence.title)) missingCore.push("title");
  if (!isNonEmptyString(evidence.scope)) missingCore.push("scope");
  if (!isNonEmptyString(evidence.assignee?.id)) missingCore.push("assignee");
  if (!isNonEmptyString(evidence.priority)) missingCore.push("priority");
  if (!isNonEmptyString(evidence.due_date)) missingCore.push("due_date");
  if (!acceptanceFilled(evidence.acceptance_criteria)) missingCore.push("acceptance_criteria");

  if (missingCore.length > 0) {
    reasons.push(`missing:${missingCore.join(",")}`);
    return {
      answer_choice: "insufficient_evidence",
      confidence: Math.max(0.5, 0.95 - missingCore.length * 0.08),
      reasons,
    };
  }

  const blockers = evidence.blockers?.length ?? 0;
  const routeBad = evidence.route_state != null &&
    ["no_eligible_route", "disabled_default", "unavailable"].includes(evidence.route_state);
  const deps = evidence.dependencies_unmet ?? 0;
  const gates = evidence.gates_open ?? 0;
  const notAuthorized = evidence.start_authority?.authorized === false;

  if (blockers > 0 || routeBad || deps > 0 || gates > 0 || notAuthorized) {
    if (blockers > 0) reasons.push("blockers_present");
    if (routeBad) reasons.push(`route:${evidence.route_state}`);
    if (deps > 0) reasons.push("dependencies_unmet");
    if (gates > 0) reasons.push("gates_open");
    if (notAuthorized) reasons.push("start_not_authorized");
    return {
      answer_choice: "needs_work",
      confidence: 0.75,
      reasons,
    };
  }

  if (evidence.reconstruction === "partial") {
    reasons.push("evidence_partial");
    return {
      answer_choice: "needs_work",
      confidence: 0.6,
      reasons,
    };
  }

  return {
    answer_choice: "ready",
    confidence: 0.8,
    reasons: ["core_fields_present"],
  };
}

export function assertReadinessChoice(choice: string): ReadinessChoice {
  const c = choice.toLowerCase();
  if (!READINESS_SET.has(c)) {
    return "insufficient_evidence";
  }
  return c as ReadinessChoice;
}

export function gateForReadiness(confidence: number): {
  threshold_at_decision: number;
  verdict: "hold";
  acted: boolean;
} {
  void confidence;
  return {
    threshold_at_decision: 1.0,
    verdict: "hold",
    acted: false,
  };
}

const PROMOTION_JSON_ONLY =
  "\nRespond with a single JSON object. No markdown fences or commentary.\n";

export function buildPromotionReadinessSystemPrompt(shadow: boolean): string {
  return (
    `You assess ad hoc task promotion readiness (shadow=${shadow}). ` +
    `Return ONLY JSON: {"answer_choice":"ready|needs_work|insufficient_evidence","confidence":0-1}. ` +
    `Use insufficient_evidence when the bundle is too thin to judge; needs_work when blockers, ` +
    `route, gates, or missing promotion fields block promote; ready when verified ad hoc and clear to promote.\n` +
    PROMOTION_JSON_ONLY
  );
}

export function buildPromotionReadinessModelContext(evidence: PromotionEvidence): string {
  return JSON.stringify({
    flow_key: FLOW_KEY,
    question_key: QUESTION_KEY,
    evidence,
  });
}