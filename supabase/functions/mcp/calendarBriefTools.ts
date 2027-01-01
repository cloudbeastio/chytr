// Briefs before meetings on a self-hosted install: see what the workflow would do, ask a person to turn it on (T#######).
import { rpcWorkspaceForCaller } from "../_shared/patWorkspaceGuard.ts";

// deno-lint-ignore no-explicit-any
type Ctx = { args: Record<string, unknown>; serviceSb: any; actorRuntimeId?: string | null; patWorkspaceId?: string | null; patId?: string | null; patOwnerUserId?: string | null; authUserId?: string | null };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CALENDAR_BRIEF_TOOLS = {
  calendar_brief_preview: {
    scopes: ["workflows:read"],
    description:
      "Test a workflow that starts from calendar events without creating anything. Lists the upcoming events already in chytr and says for each whether it would get a brief task now (would_get_brief) and, if not, the reason. Works on a draft. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "The id of the workflow, from workflow_template_create" },
      },
      required: ["template_id"],
    },
    async run(ctx: Ctx) {
      const a = ctx.args;
      const templateId = str(a.template_id);
      if (!templateId || !UUID_RE.test(templateId)) {
        return { ok: false, error: "invalid_arguments", message: "template_id is the id of a workflow" };
      }
      const ws = rpcWorkspaceForCaller(ctx.patId ?? null, ctx.patWorkspaceId ?? null);
      if (!ws.ok) return ws;
      const { data, error } = await ctx.serviceSb.rpc("calendar_brief_preview", {
        p_template_id: templateId,
        p_workspace_id: ws.workspaceId,
        p_actor_user_id: ctx.patOwnerUserId ?? ctx.authUserId ?? null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
  workflow_start_propose: {
    scopes: ["approvals:write"],
    description:
      "Ask a person to turn on a workflow that starts from calendar events. Creates one approval card; the workflow stays off until an admin approves it, and an agent cannot approve it. Every task of the workflow must go to an enabled agent. Test it with calendar_brief_preview first. Asking twice returns the same card.",
    inputSchema: {
      type: "object",
      properties: {
        template_id: { type: "string", description: "The id of the workflow, from workflow_template_create" },
        reason: { type: "string", description: "Why this workflow should start, for the person who decides" },
      },
      required: ["template_id", "reason"],
    },
    async run(ctx: Ctx) {
      const a = ctx.args;
      const templateId = str(a.template_id);
      if (!templateId || !UUID_RE.test(templateId)) {
        return { ok: false, error: "invalid_arguments", message: "template_id is the id of a workflow" };
      }
      const ws = rpcWorkspaceForCaller(ctx.patId ?? null, ctx.patWorkspaceId ?? null);
      if (!ws.ok) return ws;
      const { data, error } = await ctx.serviceSb.rpc("workflow_start_propose", {
        p_template_id: templateId,
        p_reason: str(a.reason),
        p_workspace_id: ws.workspaceId,
        p_actor_user_id: ctx.patOwnerUserId ?? ctx.authUserId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
