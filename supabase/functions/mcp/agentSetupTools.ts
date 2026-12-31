// Setting up the agents of a self-hosted install: see what is missing, ask a person to add an agent (T#######).
// deno-lint-ignore no-explicit-any
type Ctx = { args: Record<string, unknown>; serviceSb: any; actorRuntimeId?: string | null; patWorkspaceId?: string | null };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export const AGENT_SETUP_TOOLS = {
  agent_setup_status: {
    scopes: ["work:read"],
    description:
      "Shows how agent wake-ups are set up on this install: the master switch (wakes_on), each agent with its address, token (only whether one is saved), pickup routine, daily wake limit and last wake, the time zone and hours of the schedule, the chief of staff agent, and next_steps, a list of what is still missing and who does it. Start here when you help someone set up agents. Read-only.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx: Ctx) {
      const { data, error } = await ctx.serviceSb.rpc("agent_setup_status", {});
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
  agent_setup_propose: {
    scopes: ["approvals:write"],
    description:
      "Ask a person to add an agent that chytr can wake. Creates one approval card; nothing is added until an admin approves it, and an agent cannot approve it. Approving adds the agent and its pickup routine, so a task assigned to it and moved to Todo wakes it. Never send a token: the person adds it on the Agents screen. Wake-ups also need the master switch (background_job_propose for ops-heartbeat-tick). For a schedule, use task_scheduled_create afterwards.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Name of the agent, up to 60 characters" },
        kind: {
          type: "string",
          enum: ["claude_ccr", "cursor_cloud", "cursor_automation", "grok_bot"],
          description: "What runs it. claude_ccr is a Claude Code routine with an API trigger.",
        },
        reason: { type: "string", description: "Why this agent is needed, for the person who decides" },
        endpoint_url: { type: "string", description: "The routine's trigger address, https, without a token. Leave it out if the person will add it." },
        repo_url: { type: "string", description: "cursor_cloud only: the repository it starts in" },
        project_id: { type: "string", description: "Project of its pickup routine. Default: the install's default project." },
        daily_wake_limit: { type: "integer", description: "Most wakes a day. Default: the install's limit." },
      },
      required: ["name", "kind", "reason"],
    },
    async run(ctx: Ctx) {
      const a = ctx.args;
      const limit = a.daily_wake_limit === undefined || a.daily_wake_limit === null ? null : Number(a.daily_wake_limit);
      if (limit !== null && !Number.isInteger(limit)) {
        return { ok: false, error: "invalid_arguments", message: "daily_wake_limit is a whole number" };
      }
      const { data, error } = await ctx.serviceSb.rpc("agent_setup_propose", {
        p_name: str(a.name),
        p_kind: str(a.kind),
        p_reason: str(a.reason),
        p_endpoint_url: str(a.endpoint_url),
        p_repo_url: str(a.repo_url),
        p_project_id: str(a.project_id),
        p_daily_wake_limit: limit,
        p_workspace_id: ctx.patWorkspaceId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
