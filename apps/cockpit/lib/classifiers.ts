/**
 * Cockpit wrappers for classifier flow / question-set RPCs (T#######).
 * Thin client over public.classifier_* — auth stays in the SQL permission-set
 * gate. No Supabase import here so node tests can pass a fake rpc client.
 */
import {
  assertDescription,
  assertFlowKey,
  normalizeQuestions,
  type QuestionIssue,
} from "./classifierQuestions";

export type { QuestionIssue };

export type ClassifierQuestionSet = {
  id: string;
  flow_key: string;
  version: number;
  questions: Record<string, unknown>;
  content_sha256: string;
  retrieval_spec: Record<string, unknown> | null;
  created_at: string;
};

export type ClassifierFlow = {
  flow_key: string;
  description: string;
  enabled: boolean;
  question_set_id: string;
  act_policy: Record<string, unknown> | null;
  act_allowlist: string[];
  owner_user_id: string | null;
  archived_at?: string | null;
  archived_by?: string | null;
  created_at: string;
  updated_at: string;
};

export type ClassifierFlowDetail = {
  can_edit: boolean;
  flow: ClassifierFlow;
  question_sets: ClassifierQuestionSet[];
};

export type ClassifierFlowList = {
  can_edit: boolean;
  flows: Array<{ flow: ClassifierFlow; question_sets: ClassifierQuestionSet[] }>;
};

export type RpcResult = { data: unknown; error: { message?: string } | null };

export type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<RpcResult>;
};

export class ClassifierRequestError extends Error {
  status: number;
  errors?: QuestionIssue[];
  constructor(message: string, status: number, errors?: QuestionIssue[]) {
    super(message);
    this.name = "ClassifierRequestError";
    this.status = status;
    this.errors = errors;
  }
}

export function classifierHttpStatus(message: string): number {
  if (/auth_required/i.test(message)) return 401;
  if (/not_authorized/i.test(message)) return 403;
  if (/not_found/i.test(message)) return 404;
  if (/already_exists/i.test(message)) return 409;
  if (/archived/i.test(message)) return 409;
  return 400;
}

export function classifierErrorBody(e: unknown): {
  status: number;
  body: { ok: false; error: string; errors?: QuestionIssue[] };
} {
  if (e instanceof ClassifierRequestError) {
    return {
      status: e.status,
      body: { ok: false, error: e.message, errors: e.errors },
    };
  }
  const message = e instanceof Error ? e.message : String(e);
  return { status: 500, body: { ok: false, error: message } };
}

function throwRpc(error: { message?: string } | null, fallback: string): never {
  const message = error?.message || fallback;
  throw new ClassifierRequestError(message, classifierHttpStatus(message));
}

function issuesError(issues: QuestionIssue[]): never {
  throw new ClassifierRequestError(
    issues.map((i) => `${i.path}: ${i.message}`).join("; "),
    400,
    issues,
  );
}

async function call<T>(
  sb: RpcClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throwRpc(error, `${fn} failed`);
  return data as T;
}

export async function listClassifierFlows(
  sb: RpcClient,
  opts: { includeArchived?: boolean } = {},
): Promise<ClassifierFlowList> {
  return call(sb, "classifier_flows_list", {
    p_include_archived: opts.includeArchived === true,
  });
}

/** Soft-delete (archived true) or restore (false). Owner or admin only, enforced in SQL. */
export async function archiveClassifierFlow(
  sb: RpcClient,
  flowKey: string,
  archived = true,
): Promise<ClassifierFlowDetail> {
  const keyIssue = assertFlowKey(flowKey);
  if (keyIssue) issuesError([keyIssue]);
  return call(sb, "classifier_flow_archive", {
    p_flow_key: flowKey.trim(),
    p_archived: archived,
    p_token_may_write: null,
  });
}

export async function getClassifierFlow(
  sb: RpcClient,
  flowKey: string,
): Promise<ClassifierFlowDetail> {
  const keyIssue = assertFlowKey(flowKey);
  if (keyIssue) issuesError([keyIssue]);
  return call(sb, "classifier_flow_get", { p_flow_key: flowKey.trim() });
}

export type CreateFlowInput = {
  flow_key: string;
  description: string;
  questions: unknown;
  retrieval_spec?: unknown;
  enabled?: boolean;
  act_policy?: unknown;
  act_allowlist?: string[];
};

export async function createClassifierFlow(
  sb: RpcClient,
  input: CreateFlowInput,
): Promise<ClassifierFlowDetail> {
  const issues: QuestionIssue[] = [];
  const keyIssue = assertFlowKey(input.flow_key ?? "");
  if (keyIssue) issues.push(keyIssue);
  const descIssue = assertDescription(input.description ?? "");
  if (descIssue) issues.push(descIssue);
  const normalized = normalizeQuestions(input.questions);
  if (!normalized.ok) issues.push(...normalized.errors);
  if (issues.length) issuesError(issues);
  if (!normalized.ok) issuesError([{ path: "questions", message: "invalid" }]);

  return call(sb, "classifier_flow_create", {
    p_flow_key: input.flow_key.trim(),
    p_description: input.description.trim(),
    p_questions: normalized.questions,
    p_retrieval_spec: input.retrieval_spec ?? null,
    p_enabled: input.enabled ?? false,
    p_act_policy: input.act_policy ?? null,
    p_act_allowlist: input.act_allowlist ?? null,
    p_token_may_write: null,
  });
}

export type UpdateFlowInput = {
  description?: string;
  enabled?: boolean;
  act_policy?: unknown;
  act_allowlist?: string[];
};

export async function updateClassifierFlow(
  sb: RpcClient,
  flowKey: string,
  input: UpdateFlowInput,
): Promise<ClassifierFlowDetail> {
  const keyIssue = assertFlowKey(flowKey);
  if (keyIssue) issuesError([keyIssue]);
  if (
    input.description == null &&
    input.enabled == null &&
    input.act_policy == null &&
    input.act_allowlist == null
  ) {
    issuesError([{ path: "body", message: "no fields" }]);
  }
  if (input.description != null) {
    const descIssue = assertDescription(input.description);
    if (descIssue) issuesError([descIssue]);
  }
  return call(sb, "classifier_flow_update", {
    p_flow_key: flowKey.trim(),
    p_description: input.description == null ? null : input.description.trim(),
    p_enabled: input.enabled ?? null,
    p_act_policy: input.act_policy ?? null,
    p_act_allowlist: input.act_allowlist ?? null,
    p_token_may_write: null,
  });
}

export async function createClassifierQuestionSet(
  sb: RpcClient,
  flowKey: string,
  input: { questions: unknown; retrieval_spec?: unknown; pin?: boolean },
): Promise<ClassifierFlowDetail> {
  const issues: QuestionIssue[] = [];
  const keyIssue = assertFlowKey(flowKey);
  if (keyIssue) issues.push(keyIssue);
  const normalized = normalizeQuestions(input.questions);
  if (!normalized.ok) issues.push(...normalized.errors);
  if (issues.length) issuesError(issues);
  if (!normalized.ok) issuesError([{ path: "questions", message: "invalid" }]);
  return call(sb, "classifier_question_set_create", {
    p_flow_key: flowKey.trim(),
    p_questions: normalized.questions,
    p_retrieval_spec: input.retrieval_spec ?? null,
    p_pin: input.pin ?? false,
    p_token_may_write: null,
  });
}

export async function pinClassifierQuestionSet(
  sb: RpcClient,
  flowKey: string,
  questionSetId: string,
): Promise<ClassifierFlowDetail> {
  const keyIssue = assertFlowKey(flowKey);
  if (keyIssue) issuesError([keyIssue]);
  if (!/^[0-9a-f-]{36}$/i.test(questionSetId)) {
    issuesError([{ path: "question_set_id", message: "must be a uuid" }]);
  }
  return call(sb, "classifier_question_set_pin", {
    p_flow_key: flowKey.trim(),
    p_question_set_id: questionSetId,
    p_token_may_write: null,
  });
}
