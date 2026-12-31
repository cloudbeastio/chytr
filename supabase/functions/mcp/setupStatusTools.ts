// Setup status and schedule proposals for a self-hosted install: see what is missing, ask a person to start a schedule (T#######).
// deno-lint-ignore no-explicit-any
type Ctx = { args: Record<string, unknown>; serviceSb: any; actorRuntimeId?: string | null; patWorkspaceId?: string | null; appOrigin?: string | null; scopes?: string[] | null; patOwnerUserId?: string | null; authUserId?: string | null };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/;
/** What an agent needs to follow the setup guide to the end. */
export const SETUP_SCOPES = ["work:read", "work:write", "tasks:read", "tasks:write", "approvals:read", "approvals:write", "routines:write", "rag:read"];

/** The address the person opens: from the app's own MCP proxy, else the function secret. Never guessed. */
export function setupOrigin(headerValue: string | null | undefined, envValue: string | null | undefined): string {
  for (const v of [headerValue, envValue]) {
    const o = (v ?? "").trim().replace(/\/+$/, "");
    if (ORIGIN_RE.test(o)) return o;
  }
  return "";
}

/** Adds the links and what the caller's own key lacks. The database does not know either. */
// deno-lint-ignore no-explicit-any
export function withLinks(status: any, origin: string, scopes: string[]) {
  if (!Array.isArray(status?.features)) return status;
  const link = (path: unknown) => (origin && path ? origin + String(path) : null);
  const features = status.features.map((f: Record<string, unknown>) => ({
    ...f,
    url: link(f.screen),
    guide_url: f.guide ? link("/docs/cockpit/self-host/setup-guide" + String(f.guide)) : null,
  }));
  const missing_scopes = SETUP_SCOPES.filter((s) => !scopes.includes(s));
  return { ...status, features, your_access: { missing_scopes } };
}

export const SETUP_STATUS_TOOLS = {
  setup_status: {
    scopes: ["work:read"],
    description:
      "What this install still needs, feature by feature. Each feature has a state (not_set_up, waiting_on_you, ready_to_test, on, failing), next_step, who does it (agent or person) and url, the screen for it. ready is true when the required features are on, and next is the one to work on. Start here when you help someone set up chytr, and call it again after every step. It never returns a key or a token. Read-only.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx: Ctx) {
      const { data, error } = await ctx.serviceSb.rpc("setup_status", {});
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return withLinks(data, ctx.appOrigin ?? "", ctx.scopes ?? []);
    },
  },
  task_schedule_propose: {
    scopes: ["approvals:write"],
    description:
      "Ask a person to start a schedule made with task_scheduled_create. Creates one approval card; the schedule stays off until an admin approves it, and an agent cannot approve it. Asking twice returns the same card.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "The id of the schedule created with task_scheduled_create" },
        reason: { type: "string", description: "Why this schedule should start, for the person who decides" },
      },
      required: ["task_id", "reason"],
    },
    async run(ctx: Ctx) {
      const a = ctx.args;
      const taskId = str(a.task_id);
      if (!taskId || !UUID_RE.test(taskId)) {
        return { ok: false, error: "invalid_arguments", message: "task_id is the id of a schedule" };
      }
      const { data, error } = await ctx.serviceSb.rpc("task_schedule_propose", {
        p_task_id: taskId,
        p_reason: str(a.reason),
        p_actor_user_id: ctx.patOwnerUserId ?? ctx.authUserId ?? null,
        p_workspace_id: ctx.patWorkspaceId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
