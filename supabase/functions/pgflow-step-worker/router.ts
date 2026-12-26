// pgflow-step-worker — step-kind router (T####### P2; design docs/designs/pgflow-workflows-first.md §3.2, §7).
//
// PURE module: no Deno globals, no remote imports — unit-tested from node (tests/pgflow-p0-p2.test.mjs).
// index.ts owns I/O (polling, complete/fail RPCs); this file owns "given a task, what happens".
//
// Contracts enforced here:
//  * Router keys off `step_kind` (from the public.cockpit_flow_steps registry, attached by
//    cockpit_flow_poll_tasks). Unknown / unimplemented kind => TERMINAL failure, never a retry loop.
//  * S1 — no raw SQL, no raw INSERT. A kind may only call a NAMED rpc from RPC_ALLOWLIST[kind]; the flow
//    definition selects which allowlisted rpc, never an arbitrary function name.
//  * G6 — a handler returns { ok:false, retryable:false } for terminal failure; { ok:false } retries up to the
//    step's max_retries. A thrown error is a retryable failure (transient by default).

/** MUST equal public.cockpit_flow_step_kinds() (SQL) — tests/pgflow-p0-p2.test.mjs asserts parity. */
export const STEP_KINDS = [
  "create_task",
  "update_entity",
  "link_entity",
  "create_approval",
  "graph_checkin",
  "dispatch_agent",
  "create_entity",
  "update_activity",
  "notify",
  // pilot orchestration kinds (extract_notion_meeting) — P3 handlers
  "claim",
  "await",
  "log",
] as const;

export type StepKind = (typeof STEP_KINDS)[number];

/** One task as returned by public.cockpit_flow_poll_tasks. */
export interface StepTask {
  flow_slug: string;
  flow_status?: "shadow" | "live" | string;
  run_id: string;
  step_slug: string;
  task_index: number;
  msg_id: number;
  step_kind: string | null;
  step_config: Record<string, unknown>;
  max_retries?: number | null;
  flow_input: Record<string, unknown>;
  /** { <dep step slug>: <its output> } as pgflow hands it over. */
  previous_outputs: Record<string, unknown>;
}

export type StepResult =
  | { ok: true; data?: Record<string, unknown>; park?: boolean }
  | { ok: false; error: string; retryable?: boolean };

export interface RpcResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
}

export interface HandlerCtx {
  /** Service-role PostgREST rpc call. */
  rpc(name: string, args: Record<string, unknown>): Promise<RpcResponse>;
}

export type StepHandler = (task: StepTask, ctx: HandlerCtx) => Promise<StepResult>;

/**
 * S1: each kind writes through a named, reviewed RPC. Kinds absent from this map
 * (link_entity, update_activity) fail terminally until a dedicated handler ships.
 * Every RPC listed MUST call public.cockpit_flow_mark_in_step() first (loop guard).
 */
export const RPC_ALLOWLIST: Partial<Record<StepKind, readonly string[]>> = {
  create_task: ["task_create"],
  dispatch_agent: ["routine_mint_event_task"],
  create_entity: ["entity_create"],
  create_approval: ["approval_create"],
  update_entity: ["entity_field_write"],
  graph_checkin: ["meeting_graph_checkin"],
  notify: ["cockpit_notification_create"],
  claim: ["cockpit_flow_claim_preview"],
  await: ["cockpit_flow_park_await"],
  log: ["cockpit_flow_log_run"],
};

// ---------------------------------------------------------------------------
// Template resolution: "{{flow_input.a.b}}" / "{{steps.<slug>.a.b}}" inside step_config.args
// ---------------------------------------------------------------------------
const WHOLE = /^\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}$/;
const PART = /\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}/g;

function lookup(task: StepTask, path: string): { found: boolean; value: unknown } {
  const parts = path.split(".");
  let cur: unknown;
  if (parts[0] === "flow_input") {
    cur = task.flow_input;
    parts.shift();
  } else if (parts[0] === "steps") {
    cur = task.previous_outputs;
    parts.shift();
  } else {
    return { found: false, value: undefined };
  }
  for (const p of parts) {
    if (cur && typeof cur === "object" && p in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

export class TemplateError extends Error {}

export function resolveTemplates(value: unknown, task: StepTask): unknown {
  if (typeof value === "string") {
    const whole = value.match(WHOLE);
    if (whole) {
      const r = lookup(task, whole[1]);
      if (!r.found) throw new TemplateError(`template_unresolved: ${whole[1]}`);
      return r.value;
    }
    return value.replace(PART, (_m, path: string) => {
      const r = lookup(task, path);
      if (!r.found) throw new TemplateError(`template_unresolved: ${path}`);
      return typeof r.value === "string" ? r.value : JSON.stringify(r.value);
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolveTemplates(v, task));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = resolveTemplates(v, task);
    return out;
  }
  return value;
}

/** PostgREST / Postgres errors that will never succeed on retry (bad input, missing fn, authz). */
export function isTerminalRpcError(err: { message: string; code?: string }): boolean {
  const code = err.code ?? "";
  return /^(22|23|42|P0002|55|PGRST)/.test(code);
}

/** The generic named-RPC handler used by every kind that has an RPC_ALLOWLIST entry. */
export function rpcHandlerFor(kind: StepKind): StepHandler {
  return async (task, ctx) => {
    const allowed = RPC_ALLOWLIST[kind] ?? [];
    const cfg = task.step_config ?? {};
    const rpc = typeof cfg.rpc === "string" ? cfg.rpc : allowed.length === 1 ? allowed[0] : "";
    if (!rpc || !allowed.includes(rpc)) {
      return { ok: false, retryable: false, error: `rpc_not_allowed: ${kind} -> ${rpc || "(none)"}` };
    }
    // Shadow mode (design §6.2): claim/record what WOULD happen, write nothing.
    if (task.flow_status === "shadow" && cfg.shadow_skip === true) {
      return { ok: true, data: { skipped: "shadow", would_call: rpc } };
    }
    let args: Record<string, unknown>;
    try {
      const raw = (cfg.args ?? {}) as Record<string, unknown>;
      args = resolveTemplates(raw, task) as Record<string, unknown>;
    } catch (e) {
      return { ok: false, retryable: false, error: (e as Error).message };
    }
    const { data, error } = await ctx.rpc(rpc, args);
    if (error) {
      return { ok: false, retryable: !isTerminalRpcError(error), error: `${rpc}: ${error.message}` };
    }
    // pgflow step output must be a JSON object so successor steps can address it by key.
    const result = data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { result: data ?? null };
    return { ok: true, data: result };
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return UUID_RE.test(s) ? s : null;
}

function workItemIdFrom(task: StepTask): string | null {
  const fromInput = asUuid(task.flow_input?.work_item_id);
  const prev = task.previous_outputs ?? {};
  for (const v of Object.values(prev)) {
    if (v && typeof v === "object") {
      const id = asUuid((v as Record<string, unknown>).work_item_id);
      if (id) return id;
    }
  }
  return fromInput;
}

async function callNamed(
  ctx: HandlerCtx,
  rpc: string,
  args: Record<string, unknown>,
): Promise<StepResult> {
  const { data, error } = await ctx.rpc(rpc, args);
  if (error) {
    return { ok: false, retryable: !isTerminalRpcError(error), error: `${rpc}: ${error.message}` };
  }
  const result = data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : { result: data ?? null };
  return { ok: true, data: result };
}

export const claimHandler: StepHandler = async (task, ctx) => {
  return callNamed(ctx, "cockpit_flow_claim_preview", {
    p_run_id: task.run_id,
    p_activity_id: asUuid(task.flow_input?.activity_id),
    p_notion_page_id: typeof task.flow_input?.notion_page_id === "string"
      ? task.flow_input.notion_page_id
      : null,
    p_work_item_id: asUuid(task.flow_input?.work_item_id),
  });
};

export const awaitHandler: StepHandler = async (task, ctx) => {
  const workItemId = workItemIdFrom(task);
  if (!workItemId) {
    return { ok: true, data: { parked: false, reason: "no_work_item" } };
  }
  const parked = await callNamed(ctx, "cockpit_flow_park_await", {
    p_run_id: task.run_id,
    p_step_slug: task.step_slug,
    p_task_index: task.task_index,
    p_work_item_id: workItemId,
    p_output: { work_item_id: workItemId, parked: true },
  });
  if (!parked.ok) return parked;
  return { ok: true, park: true, data: parked.data };
};

export const logHandler: StepHandler = async (task, ctx) => {
  return callNamed(ctx, "cockpit_flow_log_run", {
    p_run_id: task.run_id,
    p_result: {
      flow_status: task.flow_status ?? null,
      flow_slug: task.flow_slug,
      previous_outputs: task.previous_outputs ?? {},
    },
  });
};

export function defaultHandlers(): Partial<Record<StepKind, StepHandler>> {
  const h: Partial<Record<StepKind, StepHandler>> = {};
  for (const kind of Object.keys(RPC_ALLOWLIST) as StepKind[]) h[kind] = rpcHandlerFor(kind);
  h.claim = claimHandler;
  h.await = awaitHandler;
  h.log = logHandler;
  return h;
}

export function isStepKind(k: unknown): k is StepKind {
  return typeof k === "string" && (STEP_KINDS as readonly string[]).includes(k);
}

/** Build the router: task in => normalized StepResult out. Never throws. */
export function createRouter(handlers: Partial<Record<StepKind, StepHandler>> = defaultHandlers()) {
  return async function route(task: StepTask, ctx: HandlerCtx): Promise<StepResult> {
    if (!isStepKind(task.step_kind)) {
      return { ok: false, retryable: false, error: `unknown_step_kind: ${String(task.step_kind)}` };
    }
    const handler = handlers[task.step_kind];
    if (!handler) {
      return { ok: false, retryable: false, error: `step_kind_not_implemented: ${task.step_kind}` };
    }
    try {
      const res = await handler(task, ctx);
      if (res && typeof res === "object" && "ok" in res) return res;
      return { ok: false, retryable: false, error: "handler_returned_invalid_result" };
    } catch (e) {
      return { ok: false, retryable: true, error: `handler_threw: ${(e as Error)?.message ?? String(e)}` };
    }
  };
}
