import type { SupabaseClient } from "@supabase/supabase-js";
import { OWNER_USER_ID } from "@/lib/types";

/** Typed activity filter on workflow_templates.metadata.filter. */
export type WorkflowActivityFilter = {
  on?: string;
  match?: {
    type?: string;
    source?: string;
    timed?: boolean;
    not_status?: string[];
    attendee_count_gte?: number;
    occurred_at_within_days?: number;
  };
  exclude?: {
    title_patterns?: string[];
  };
};

export type WorkflowTemplateStep = {
  id?: string;
  position: number;
  title: string;
  description: string | null;
  project_ref: string;
  step_project_id: string | null;
  assignee_type: string | null;
  assignee_id: string | null;
  human_gate: boolean;
  require_predecessor_done: boolean;
  require_predecessor_merged: boolean;
  approver_project_ref: string;
  approver_step_project_id: string | null;
  metadata: Record<string, unknown>;
  kind?: "create_task";
  priority?: number;
  domain?: string | null;
  due_offset_days?: number | null;
  human_approval_to_close?: boolean;
  tag_slugs?: string[];
  account_id?: string | null;
  deal_id?: string | null;
  campaign_id?: string | null;
};

export type TaskTagOption = { slug: string; label: string };

export function defaultCreateTaskStep(position: number): WorkflowTemplateStep {
  return {
    position,
    title: `Task ${position}`,
    description: null,
    project_ref: "self",
    step_project_id: null,
    assignee_type: "user",
    assignee_id: OWNER_USER_ID,
    human_gate: false,
    require_predecessor_done: true,
    require_predecessor_merged: false,
    approver_project_ref: "none",
    approver_step_project_id: null,
    metadata: {},
    kind: "create_task",
    priority: 3,
    domain: null,
    due_offset_days: null,
    human_approval_to_close: false,
    tag_slugs: [],
    account_id: null,
    deal_id: null,
    campaign_id: null,
  };
}

export function normalizeWorkflowStep(
  step: Partial<WorkflowTemplateStep> | null | undefined,
  position: number,
): WorkflowTemplateStep {
  const base = defaultCreateTaskStep(position);
  if (!step) return base;
  return {
    ...base,
    ...step,
    position,
    title: String(step.title ?? "").trim() || base.title,
    kind: "create_task",
    human_gate: false,
    priority: Number(step.priority) >= 1 && Number(step.priority) <= 5
      ? Number(step.priority)
      : 3,
    tag_slugs: Array.isArray(step.tag_slugs) ? step.tag_slugs : [],
  };
}

/** RPC step shape — create_task only, full task fields. */
export function stepsToRpc(steps: WorkflowTemplateStep[]): unknown[] {
  return steps.map((s, i) => {
    const n = normalizeWorkflowStep(s, Number(s.position) > 0 ? Number(s.position) : i + 1);
    return {
      position: n.position,
      title: n.title,
      description: n.description ?? null,
      project_ref: n.project_ref || "self",
      step_project_id: n.step_project_id ?? null,
      // null = nobody chosen yet (the calendar starter); it stays that way until someone chooses.
      assignee_type: n.assignee_type === undefined ? "user" : n.assignee_type,
      assignee_id: n.assignee_id ?? (n.assignee_type === null ? null : OWNER_USER_ID),
      human_gate: false,
      require_predecessor_done: n.require_predecessor_done !== false,
      require_predecessor_merged: Boolean(n.require_predecessor_merged),
      approver_project_ref: n.approver_project_ref || "none",
      approver_step_project_id: n.approver_step_project_id ?? null,
      metadata: n.metadata ?? {},
      kind: "create_task",
      priority: n.priority,
      domain: n.domain || null,
      due_offset_days: n.due_offset_days ?? null,
      human_approval_to_close: Boolean(n.human_approval_to_close),
      tag_slugs: n.tag_slugs ?? [],
      account_id: n.account_id ?? null,
      deal_id: n.deal_id ?? null,
      campaign_id: n.campaign_id ?? null,
    };
  });
}

export type WorkflowTemplate = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  project_id: string;
  enabled: boolean;
  status: string;
  metadata: Record<string, unknown>;
  owner_user_id: string | null;
  updated_at: string | null;
  /** Declarative trigger columns (T####### Phase A) — absent on pre-migration DBs. */
  trigger?: Record<string, unknown> | null;
  input_schema?: Record<string, unknown> | null;
  engine?: string | null;
  flow_slug?: string | null;
  trigger_mode?: string | null;
  workspace_id?: string | null;
};

export type WorkflowTemplateDetail = {
  template: WorkflowTemplate;
  steps: WorkflowTemplateStep[];
  filter: WorkflowActivityFilter | null;
  available_tags?: TaskTagOption[];
};

export async function listTaskTags(
  sb: SupabaseClient,
): Promise<TaskTagOption[]> {
  const { data, error } = await sb
    .from("task_tags")
    .select("slug,label")
    .order("label");
  if (error) return [];
  return (data ?? []) as TaskTagOption[];
}

export type WorkflowTemplateListRow = {
  id: string;
  slug: string | null;
  name: string | null;
  status: string | null;
  enabled: boolean;
  project_id: string | null;
  project_name: string | null;
  project_slug: string | null;
  has_filter: boolean;
  step_count: number;
  updated_at: string | null;
};

const STEP_COLS =
  "id,position,title,description,project_ref,step_project_id,assignee_type,assignee_id,human_gate,require_predecessor_done,require_predecessor_merged,approver_project_ref,approver_step_project_id,metadata,kind,priority,domain,due_offset_days,human_approval_to_close,tag_slugs,account_id,deal_id,campaign_id";

const STEP_COLS_PRE_FULL_TASK =
  "id,position,title,description,project_ref,step_project_id,assignee_type,assignee_id,human_gate,require_predecessor_done,require_predecessor_merged,approver_project_ref,approver_step_project_id,metadata";

const TPL_COLS =
  "id,slug,name,description,project_id,enabled,status,metadata,owner_user_id,updated_at";

const TPL_COLS_TRIGGER = `${TPL_COLS},trigger,input_schema,engine,flow_slug,trigger_mode,workspace_id`;

function errMsg(error: { message?: string }, fallback: string): string {
  return error?.message || fallback;
}

export function parseActivityFilter(
  metadata: Record<string, unknown> | null | undefined,
): WorkflowActivityFilter | null {
  const raw = metadata?.filter;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as WorkflowActivityFilter;
}

export function mergeFilterMetadata(
  metadata: Record<string, unknown> | null | undefined,
  filter: WorkflowActivityFilter | null,
): Record<string, unknown> {
  const next = { ...(metadata ?? {}) };
  if (filter == null) {
    delete next.filter;
    return next;
  }
  next.filter = filter;
  return next;
}

export async function listWorkflowTemplates(
  sb: SupabaseClient,
): Promise<WorkflowTemplateListRow[]> {
  const { data, error } = await sb
    .from("workflow_templates")
    .select(TPL_COLS)
    .order("name");
  if (error) throw new Error(errMsg(error, "workflow_templates list failed"));
  const rows = (data ?? []) as WorkflowTemplate[];

  const projectIds = [
    ...new Set(rows.map((r) => r.project_id).filter(Boolean)),
  ];
  const templateIds = rows.map((r) => r.id);

  const [{ data: projects }, { data: steps, error: sErr }] = await Promise.all([
    projectIds.length
      ? sb.from("projects").select("id,name,slug").in("id", projectIds)
      : Promise.resolve({ data: [], error: null }),
    templateIds.length
      ? sb
          .from("workflow_template_steps")
          .select("id,template_id")
          .in("template_id", templateIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (sErr) throw new Error(errMsg(sErr, "workflow_template_steps count failed"));

  const projectById = new Map(
    ((projects ?? []) as Array<{ id: string; name: string | null; slug: string | null }>).map(
      (p) => [p.id, p],
    ),
  );
  const stepCount = new Map<string, number>();
  for (const s of (steps ?? []) as Array<{ template_id: string }>) {
    stepCount.set(s.template_id, (stepCount.get(s.template_id) ?? 0) + 1);
  }

  return rows.map((row) => {
    const project = row.project_id ? projectById.get(row.project_id) : undefined;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      status: row.status,
      enabled: row.enabled,
      project_id: row.project_id,
      project_name: project?.name ?? null,
      project_slug: project?.slug ?? null,
      has_filter: Boolean(
        row.metadata &&
          typeof row.metadata === "object" &&
          "filter" in row.metadata &&
          row.metadata.filter,
      ),
      step_count: stepCount.get(row.id) ?? 0,
      updated_at: row.updated_at,
    };
  });
}

export async function getWorkflowTemplate(
  sb: SupabaseClient,
  id: string,
): Promise<WorkflowTemplateDetail> {
  // Prefer the trigger-aware column set; fall back when the Phase A migration
  // has not reached this DB yet (same pattern as the steps read below).
  let { data: template, error: tErr } = await sb
    .from("workflow_templates")
    .select(TPL_COLS_TRIGGER)
    .eq("id", id)
    .limit(1)
    .maybeSingle();
  if (tErr) {
    ({ data: template, error: tErr } = await sb
      .from("workflow_templates")
      .select(TPL_COLS)
      .eq("id", id)
      .limit(1)
      .maybeSingle());
  }
  if (tErr) throw new Error(errMsg(tErr, "workflow_templates read failed"));
  if (!template) throw new Error("workflow template not found");

  const primary = await sb
    .from("workflow_template_steps")
    .select(STEP_COLS)
    .eq("template_id", id)
    .order("position", { ascending: true });
  const used = primary.error
    ? await sb
        .from("workflow_template_steps")
        .select(STEP_COLS_PRE_FULL_TASK)
        .eq("template_id", id)
        .order("position", { ascending: true })
    : primary;
  if (used.error) {
    throw new Error(errMsg(used.error, "workflow_template_steps read failed"));
  }

  const row = template as unknown as WorkflowTemplate;
  return {
    template: row,
    steps: ((used.data ?? []) as Array<Partial<WorkflowTemplateStep>>).map(
      (s, i) => normalizeWorkflowStep(s, s.position || i + 1),
    ),
    filter: parseActivityFilter(row.metadata),
    available_tags: await listTaskTags(sb),
  };
}

export async function upsertWorkflowTemplate(
  sb: SupabaseClient,
  input: {
    slug: string;
    name: string;
    project_id: string;
    id?: string;
    description?: string | null;
    enabled?: boolean;
    status?: string;
    metadata?: Record<string, unknown>;
    steps?: unknown;
    actor_user_id: string;
  },
): Promise<Record<string, unknown>> {
  const { data, error } = await sb.rpc("workflow_template_upsert", {
    p_slug: input.slug,
    p_name: input.name,
    p_project_id: input.project_id,
    p_id: input.id ?? null,
    p_description: input.description ?? null,
    p_enabled: input.enabled ?? true,
    p_status: input.status ?? "draft",
    p_metadata: input.metadata ?? {},
    p_steps: input.steps ?? null,
    p_actor_user_id: input.actor_user_id,
  });
  if (error) throw new Error(errMsg(error, "workflow_template_upsert failed"));
  return (data ?? {}) as Record<string, unknown>;
}

/** Trigger columns written alongside the upsert RPC (T####### Phase A). */
export type WorkflowTriggerColumns = {
  trigger?: Record<string, unknown> | null;
  input_schema?: Record<string, unknown> | null;
  engine?: string;
  flow_slug?: string | null;
};

export async function writeTriggerColumns(
  sb: SupabaseClient,
  templateId: string,
  cols: WorkflowTriggerColumns,
): Promise<void> {
  if (
    cols.trigger === undefined &&
    cols.input_schema === undefined &&
    cols.engine === undefined &&
    cols.flow_slug === undefined
  ) {
    return;
  }
  // `authenticated` has SELECT-only on workflow_templates; the DEFINER RPC is the write path.
  const { data: row, error: readErr } = await sb
    .from("workflow_templates")
    .select("workspace_id, trigger, input_schema, engine, flow_slug")
    .eq("id", templateId)
    .maybeSingle();
  if (readErr || !row) {
    throw new Error(readErr ? errMsg(readErr, "workflow template read failed") : "workflow template not found for trigger write");
  }
  const cur = row as {
    workspace_id: string;
    trigger: unknown;
    input_schema: unknown;
    engine: string | null;
    flow_slug: string | null;
  };
  const { data, error } = await sb.rpc("workflow_template_set_trigger", {
    p_template_id: templateId,
    p_workspace_id: cur.workspace_id,
    p_trigger: cols.trigger !== undefined ? cols.trigger : cur.trigger,
    p_input_schema: cols.input_schema !== undefined ? cols.input_schema : cur.input_schema,
    p_engine: cols.engine !== undefined ? cols.engine : (cur.engine ?? "classic"),
    p_flow_slug: cols.flow_slug !== undefined ? cols.flow_slug : cur.flow_slug,
  });
  if (error) throw new Error(errMsg(error, "workflow trigger columns update failed"));
  const res = data as { ok?: boolean; error?: string } | null;
  if (res && res.ok === false) {
    throw new Error(res.error ?? "trigger_invalid");
  }
}

export type TriggerValidation = {
  ok: boolean;
  errors: Array<{ path: string; message: string }>;
};

/** Resolve the tenant for a trigger RPC: template row > x-workspace > sole membership. */
export async function resolveWorkspaceId(
  sb: SupabaseClient,
  userId: string,
  opts: { templateId?: string | null; header?: string | null },
): Promise<string | null> {
  if (opts.templateId) {
    const { data } = await sb
      .from("workflow_templates")
      .select("workspace_id")
      .eq("id", opts.templateId)
      .maybeSingle();
    const ws = (data as { workspace_id?: string } | null)?.workspace_id;
    if (ws) return ws;
  }
  const { data } = await sb
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", userId);
  const ids = ((data ?? []) as Array<{ workspace_id: string }>).map((r) => r.workspace_id);
  const hdr = opts.header?.trim();
  if (hdr) return ids.includes(hdr) ? hdr : null; // non-member => null (caller 403/404)
  return ids.length === 1 ? ids[0] : (ids[0] ?? null);
}

export async function validateTrigger(
  sb: SupabaseClient,
  args: {
    trigger: unknown;
    input_schema: unknown;
    workspace_id: string;
    engine: string;
    flow_slug: string | null;
    /** The template being edited — excluded from the duplicate-claim check. */
    template_id?: string | null;
  },
): Promise<TriggerValidation> {
  const { data, error } = await sb.rpc("workflow_template_validate_trigger", {
    p_trigger: args.trigger ?? null,
    p_input_schema: args.input_schema ?? null,
    p_workspace_id: args.workspace_id,
    p_engine: args.engine,
    p_flow_slug: args.flow_slug,
    p_template_id: args.template_id ?? null,
  });
  if (error) throw new Error(errMsg(error, "workflow_template_validate_trigger failed"));
  const r = (data ?? {}) as Partial<TriggerValidation>;
  return { ok: r.ok !== false && !(r.errors && r.errors.length), errors: r.errors ?? [] };
}
