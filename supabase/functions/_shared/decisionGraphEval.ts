/**
 * Deterministic decision-graph path (T#######).
 *
 * Dry-run only: never calls a provider, never writes decisions.runs, never
 * fires an act. Cockpit routes and the MCP tools both use this module
 * (byte-identical copy at supabase/functions/_shared/decisionGraphEval.ts).
 *
 * Gate rule matches decisionEngine.gateForConfidence:
 * confidence >= threshold ? "auto" : "hold".
 * escalate / blocked_by_rule are kept only when a recorded run or a fixture
 * sets them (rule gates are not inferred from confidence). A live run keeps
 * its stored auto/hold verdict. Across questions the path takes the strictest
 * verdict: blocked_by_rule > escalate > hold > auto. The act node reads
 * act_policy.actions[verdict], and falls back to none when that type is not
 * on act_allowlist.
 */

export const GATE_BANDS = ["auto", "hold", "escalate", "blocked_by_rule"] as const;
export type GateBand = (typeof GATE_BANDS)[number];

export const ACT_TYPES = ["none", "mint_approval", "enqueue", "patch"] as const;
export type ActType = (typeof ACT_TYPES)[number];

export type ActPolicyAction = { type: ActType };

export type ActPolicy = {
  thresholds?: Record<string, number>;
  actions?: Partial<Record<GateBand, ActPolicyAction>>;
};

export const FLOW_KEY_RE = /^[a-z][a-z0-9_-]{0,48}(\.[a-z][a-z0-9_-]{0,48}){0,3}$/;

const QUESTION_KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;

const VERDICT_RANK: Record<GateBand, number> = {
  auto: 0,
  hold: 1,
  escalate: 2,
  blocked_by_rule: 3,
};

export type FixtureAnswer = {
  question_key: string;
  confidence?: number | null;
  answer_choice?: string | null;
  verdict?: string | null;
  acted?: boolean | null;
};

export type GraphEvalSource = {
  flow: {
    flow_key: string;
    enabled: boolean;
    description?: string | null;
    act_policy: ActPolicy | null;
    act_allowlist?: string[] | null;
  };
  question_set?: {
    version?: number | null;
    questions?: Record<string, { type?: string; choices?: string[] }> | null;
  } | null;
  model_bindings?: Array<{
    instance_name: string;
    model_id: string;
    enabled: boolean;
    role?: string;
  }>;
  worker?: { slug?: string | null; enabled?: boolean | null } | null;
  subject_kinds?: string[] | null;
  latest_run?: {
    run_id?: string | null;
    shadow?: boolean | null;
    answers?: FixtureAnswer[] | null;
  } | null;
};

export type PathNode = {
  id: "trigger" | "decide" | "gate" | "act";
  kind: "trigger" | "decide" | "gate" | "act";
  live: boolean;
  label: string;
  detail: string;
};

export type DecisionPath = {
  ok: true;
  dry_run: true;
  executed: false;
  source: "live" | "test" | "none";
  flow_key: string;
  enabled: boolean;
  shadow: boolean;
  run_id: string | null;
  verdict: GateBand | null;
  act_type: ActType | null;
  act_blocked: boolean;
  path: string[];
  nodes: PathNode[];
  answers: Array<{
    question_key: string;
    confidence: number;
    threshold: number;
    verdict: GateBand;
    answer_choice: string | null;
  }>;
};

export function validateFlowKey(key: string): string | null {
  const k = key.trim();
  if (!k) return "flow_key required";
  if (k === "new") return "flow_key new is reserved";
  if (k.length > 80 || !FLOW_KEY_RE.test(k)) {
    return "flow_key must be a lowercase slug (dots allowed)";
  }
  return null;
}

export function validateDescription(description: string): string | null {
  const d = description.trim();
  if (!d) return "description required";
  if (d.length > 500) return "description must be 500 characters or fewer";
  return null;
}

export function decisionRpcStatus(msg: string): number {
  if (/not_authorized/i.test(msg)) return 403;
  if (/already_exists/i.test(msg)) return 409;
  if (/not_found/i.test(msg)) return 404;
  if (/auth_required|no_actor/i.test(msg)) return 401;
  return 400;
}

export function isGateBand(v: unknown): v is GateBand {
  return typeof v === "string" && (GATE_BANDS as readonly string[]).includes(v);
}

export function clamp01(n: unknown): number {
  const x = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

export function thresholdFor(policy: ActPolicy | null | undefined, questionKey: string): number {
  const raw = policy?.thresholds?.[questionKey];
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
  if (raw < 0) return 0;
  if (raw > 1) return 1;
  return raw;
}

export function normalizeFixtureAnswers(
  raw: unknown,
): { ok: true; answers: FixtureAnswer[] } | { ok: false; error: string } {
  if (raw == null) return { ok: true, answers: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "answers must be an array" };
  if (raw.length > 12) return { ok: false, error: "answers exceeds 12" };
  const answers: FixtureAnswer[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "answer must be an object" };
    }
    const rec = item as Record<string, unknown>;
    const questionKey = typeof rec.question_key === "string" ? rec.question_key.trim() : "";
    if (!QUESTION_KEY_RE.test(questionKey)) {
      return { ok: false, error: "bad question_key" };
    }
    let confidence: number | null = null;
    if (rec.confidence != null && rec.confidence !== "") {
      const n = typeof rec.confidence === "number" ? rec.confidence : Number(rec.confidence);
      if (!Number.isFinite(n) || n < 0 || n > 1) {
        return { ok: false, error: `confidence for ${questionKey} must be in [0,1]` };
      }
      confidence = n;
    }
    if (rec.verdict != null && rec.verdict !== "" && !isGateBand(rec.verdict)) {
      return { ok: false, error: "bad verdict" };
    }
    const choice =
      rec.answer_choice == null || rec.answer_choice === ""
        ? null
        : String(rec.answer_choice).slice(0, 80);
    answers.push({
      question_key: questionKey,
      confidence,
      answer_choice: choice,
      verdict: isGateBand(rec.verdict) ? rec.verdict : null,
      acted: rec.acted === true,
    });
  }
  return { ok: true, answers };
}

function strictest(verdicts: GateBand[]): GateBand {
  return verdicts.reduce((best, next) =>
    VERDICT_RANK[next] > VERDICT_RANK[best] ? next : best,
  );
}

function actFor(
  policy: ActPolicy | null | undefined,
  allowlist: readonly string[],
  verdict: GateBand,
): { type: ActType; blocked: boolean } {
  const raw = policy?.actions?.[verdict]?.type;
  const type: ActType =
    raw && (ACT_TYPES as readonly string[]).includes(raw) ? (raw as ActType) : "none";
  if (type === "none") return { type: "none", blocked: false };
  if (!allowlist.includes(type)) return { type: "none", blocked: true };
  return { type, blocked: false };
}

function verdictFor(
  source: "live" | "test",
  confidence: number,
  threshold: number,
  explicit: string | null | undefined,
): GateBand {
  if (explicit === "escalate" || explicit === "blocked_by_rule") return explicit;
  if (source === "live" && (explicit === "auto" || explicit === "hold")) return explicit;
  return confidence >= threshold ? "auto" : "hold";
}

type Scored = DecisionPath["answers"][number];

function scoreAnswers(
  source: "live" | "test",
  policy: ActPolicy | null | undefined,
  questions: Record<string, { choices?: string[] }>,
  provided: FixtureAnswer[],
): Scored[] {
  const byKey = new Map<string, FixtureAnswer>();
  for (const row of provided) byKey.set(row.question_key, row);

  const keys =
    source === "test"
      ? [...new Set([...Object.keys(questions), ...byKey.keys()])]
      : [...byKey.keys()];

  const useKeys = keys.length > 0 ? keys : source === "test" ? ["outcome"] : [];
  return useKeys.map((questionKey) => {
    const row = byKey.get(questionKey);
    const confidence = clamp01(row?.confidence ?? 0);
    const threshold = thresholdFor(policy, questionKey);
    return {
      question_key: questionKey,
      confidence,
      threshold,
      verdict: verdictFor(source, confidence, threshold, row?.verdict),
      answer_choice: row?.answer_choice ?? null,
    };
  });
}

function bindingDetail(detail: GraphEvalSource): string {
  const bindings = detail.model_bindings ?? [];
  if (bindings.length === 0) return "no model binding";
  return bindings
    .map((b) => `${b.instance_name} · ${b.model_id}${b.enabled ? "" : " · off"}`)
    .join("; ");
}

export function pathFromDetail(
  detail: GraphEvalSource,
  mode: { source: "live" } | { source: "test"; answers?: FixtureAnswer[] },
): DecisionPath {
  const flowKey = detail.flow.flow_key;
  const policy = detail.flow.act_policy ?? null;
  const allowlist = Array.isArray(detail.flow.act_allowlist) ? detail.flow.act_allowlist : [];
  const questions = detail.question_set?.questions ?? {};
  const version = detail.question_set?.version ?? null;
  const liveAnswers =
    mode.source === "live" ? (detail.latest_run?.answers ?? null) : (mode.answers ?? []);
  const hasLive = mode.source === "live" && Array.isArray(liveAnswers) && liveAnswers.length > 0;
  const source: DecisionPath["source"] =
    mode.source === "test" ? "test" : hasLive ? "live" : "none";

  const scored =
    source === "none"
      ? []
      : scoreAnswers(source, policy, questions, source === "live" ? liveAnswers ?? [] : liveAnswers ?? []);

  const verdict = scored.length ? strictest(scored.map((a) => a.verdict)) : null;
  const act = verdict ? actFor(policy, allowlist, verdict) : { type: "none" as ActType, blocked: false };
  const active = source !== "none" && verdict != null;
  const recordedActed =
    source === "live" && (detail.latest_run?.answers ?? []).some((a) => a.acted === true);

  const worker = detail.worker?.slug ? detail.worker.slug : "no worker bound";
  const subjects = (detail.subject_kinds ?? []).filter((s) => typeof s === "string" && s);
  const triggerDetail = [
    worker,
    subjects.length ? subjects.join(", ") : null,
    detail.flow.enabled ? null : "flow disabled",
  ]
    .filter(Boolean)
    .join(" · ");

  const answerDetail = scored
    .map((a) => {
      const choice = a.answer_choice ? `${a.answer_choice} ` : "";
      return `${a.question_key} ${choice}@ ${a.confidence} → ${a.verdict} (thr ${a.threshold})`;
    })
    .join("; ");

  const decideDetail = [
    version != null ? `question set v${version}` : "no question set",
    bindingDetail(detail),
    answerDetail || null,
  ]
    .filter(Boolean)
    .join(" · ");

  const gateDetail = active
    ? scored
        .map((a) => `${a.question_key} ${a.verdict} @ ${a.confidence} (thr ${a.threshold})`)
        .join("; ")
    : "no run yet";

  const actDetail = !active
    ? "no act"
    : [
        act.type,
        act.blocked ? "type not on act_allowlist" : null,
        recordedActed ? "recorded run acted" : "acted false",
      ]
        .filter(Boolean)
        .join(" · ");

  const nodes: PathNode[] = [
    { id: "trigger", kind: "trigger", live: active, label: "Trigger", detail: triggerDetail },
    { id: "decide", kind: "decide", live: active, label: "Decide", detail: decideDetail },
    {
      id: "gate",
      kind: "gate",
      live: active,
      label: active && verdict ? verdict : "Gate",
      detail: gateDetail,
    },
    {
      id: "act",
      kind: "act",
      live: active,
      label: active ? act.type : "Act",
      detail: actDetail,
    },
  ];

  return {
    ok: true,
    dry_run: true,
    executed: false,
    source,
    flow_key: flowKey,
    enabled: Boolean(detail.flow.enabled),
    shadow: source === "live" ? detail.latest_run?.shadow !== false : true,
    run_id: source === "live" ? (detail.latest_run?.run_id ?? null) : null,
    verdict: active ? verdict : null,
    act_type: active ? act.type : null,
    act_blocked: active ? act.blocked : false,
    path: active && verdict ? ["trigger", "decide", `gate:${verdict}`, `act:${act.type}`] : [],
    nodes,
    answers: scored,
  };
}
