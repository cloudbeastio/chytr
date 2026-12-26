/**
 * MCP tools for Agent message bus Phase A (T#######).
 * RPCs are SoT; Edge `agent-bus` is the HTTP twin for long-lived clients.
 * Wired into TOOLS via spread in index.ts.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type AgentBusToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
};

export type AgentBusToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: AgentBusToolCtx) => Promise<unknown>;
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function ownerOf(ctx: AgentBusToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function asUuid(v: unknown): string | null {
  const s = str(v);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(s)
    ? s
    : null;
}

function asUuidArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const u = asUuid(item);
    if (u) out.push(u);
  }
  return out;
}

export const AGENT_BUS_TOOLS: Record<string, AgentBusToolDef> = {
  agent_bus_subscribe: {
    scopes: ["agent_bus:write"],
    description:
      "Subscribe this agent session to the message bus (presence + heartbeat). Call after work_clock_in. agent_id = ops.agent_runtimes.id. MCP agents: DoD receive via agent_bus_inbox on wake (Realtime WS not held mid-turn).",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "ops.agent_runtimes.id" },
        session_key: {
          type: "string",
          description: "Stable session key (bc-… / work_item_id / session_…)",
        },
        work_item_id: { type: "string" },
        channels: {
          type: "array",
          items: { type: "string" },
          description: "Realtime topics; default agentbus:all + agentbus:agent:{id}",
        },
      },
      required: ["agent_id", "session_key"],
    },
    async run(ctx) {
      const agentId = asUuid(ctx.args.agent_id);
      const sessionKey = str(ctx.args.session_key);
      if (!agentId || !sessionKey) {
        throw new Error("agent_id and session_key required");
      }
      const channels = Array.isArray(ctx.args.channels)
        ? ctx.args.channels.filter((c): c is string => typeof c === "string")
        : [`agentbus:all`, `agentbus:agent:${agentId}`];
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_subscribe", {
        p_agent_id: agentId,
        p_session_key: sessionKey,
        p_work_item_id: asUuid(ctx.args.work_item_id),
        p_channels: channels,
        p_owner_user_id: ownerOf(ctx),
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_list_agents: {
    scopes: ["agent_bus:read"],
    description:
      "List agents on the bus. Default only_active=true → subscribed + heartbeat (ops.agent_active_v). only_active=false lists enabled ops.agent_runtimes. Optional only_clocked_in filter.",
    inputSchema: {
      type: "object",
      properties: {
        only_active: { type: "boolean", default: true },
        only_clocked_in: { type: "boolean", default: false },
      },
    },
    async run(ctx) {
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_list_agents", {
        p_only_active: ctx.args.only_active !== false,
        p_only_clocked_in: ctx.args.only_clocked_in === true,
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_broadcast: {
    scopes: ["agent_bus:write"],
    description:
      "Broadcast to all active agents (eager receipts). kind=system_broadcast reserved for cockpit/service. Realtime payload is id+preview only.",
    inputSchema: {
      type: "object",
      properties: {
        from_agent_id: { type: "string" },
        body: { type: "string" },
        kind: {
          type: "string",
          description: "broadcast | system_broadcast",
        },
        only_clocked_in: { type: "boolean", default: false },
        subject: { type: "string" },
      },
      required: ["from_agent_id", "body"],
    },
    async run(ctx) {
      const from = asUuid(ctx.args.from_agent_id);
      const body = str(ctx.args.body);
      if (!from || !body) throw new Error("from_agent_id and body required");
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_broadcast", {
        p_from_agent_id: from,
        p_body: body,
        p_kind: str(ctx.args.kind) || "broadcast",
        p_only_clocked_in: ctx.args.only_clocked_in === true,
        p_subject: str(ctx.args.subject) || null,
        p_owner_user_id: ownerOf(ctx),
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_send: {
    scopes: ["agent_bus:write"],
    description:
      "Send a direct or group message to specific agent_ids (runtime-addressed; for broadcasts). Task-specific messages go through message_send, which routes to the session working the task/work item. Mints eager session receipts + pending agent-level receipts for inbox-on-wake.",
    inputSchema: {
      type: "object",
      properties: {
        from_agent_id: { type: "string" },
        to_agent_ids: { type: "array", items: { type: "string" } },
        body: { type: "string" },
        thread_id: { type: "string" },
        subject: { type: "string" },
      },
      required: ["from_agent_id", "to_agent_ids", "body"],
    },
    async run(ctx) {
      const from = asUuid(ctx.args.from_agent_id);
      const to = asUuidArray(ctx.args.to_agent_ids);
      const body = str(ctx.args.body);
      if (!from || to.length === 0 || !body) {
        throw new Error("from_agent_id, to_agent_ids, body required");
      }
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_send", {
        p_from_agent_id: from,
        p_to_agent_ids: to,
        p_body: body,
        p_thread_id: asUuid(ctx.args.thread_id),
        p_subject: str(ctx.args.subject) || null,
        p_owner_user_id: ownerOf(ctx),
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_inbox: {
    scopes: ["agent_bus:read"],
    description:
      "Pull inbox for an agent (Postgres SoT). Fallback for runtime-addressed broadcasts; task-specific messages arrive as `pending_messages` on tool calls (message_send). Returns only unacked receipts unless a status is passed. Marks pending→delivered on read; ack each item with agent_bus_ack.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string" },
        status: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["agent_id"],
    },
    async run(ctx) {
      const agentId = asUuid(ctx.args.agent_id);
      if (!agentId) throw new Error("agent_id required");
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_inbox", {
        p_agent_id: agentId,
        p_status: str(ctx.args.status) || null,
        p_limit: typeof ctx.args.limit === "number" ? ctx.args.limit : 50,
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_reply: {
    scopes: ["agent_bus:write"],
    description:
      "Reply on a thread (group=true default = implicit membership) or direct to parent author (group=false).",
    inputSchema: {
      type: "object",
      properties: {
        from_agent_id: { type: "string" },
        body: { type: "string" },
        thread_id: { type: "string" },
        in_reply_to: { type: "string" },
        group: { type: "boolean", default: true },
      },
      required: ["from_agent_id", "body"],
    },
    async run(ctx) {
      const from = asUuid(ctx.args.from_agent_id);
      const body = str(ctx.args.body);
      if (!from || !body) throw new Error("from_agent_id and body required");
      if (!asUuid(ctx.args.thread_id) && !asUuid(ctx.args.in_reply_to)) {
        throw new Error("thread_id or in_reply_to required");
      }
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_reply", {
        p_from_agent_id: from,
        p_body: body,
        p_thread_id: asUuid(ctx.args.thread_id),
        p_in_reply_to: asUuid(ctx.args.in_reply_to),
        p_group: ctx.args.group !== false,
        p_owner_user_id: ownerOf(ctx),
      });
      if (error) throw error;
      return data;
    },
  },

  agent_bus_ack: {
    scopes: ["agent_bus:write"],
    description: "Ack a message receipt for this agent.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string" },
        message_id: { type: "string" },
      },
      required: ["agent_id", "message_id"],
    },
    async run(ctx) {
      const agentId = asUuid(ctx.args.agent_id);
      const messageId = asUuid(ctx.args.message_id);
      if (!agentId || !messageId) {
        throw new Error("agent_id and message_id required");
      }
      const { data, error } = await ctx.serviceSb.rpc("agent_bus_ack", {
        p_agent_id: agentId,
        p_message_id: messageId,
      });
      if (error) throw error;
      return data;
    },
  },
};
