/**
 * MCP tools for work-item-routed messaging (T#######).
 * RPCs are SoT (migration 20261130*_work_item_messaging). Wired into TOOLS via spread in index.ts.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type MessageToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  serviceSb: SupabaseClient;
  sb: SupabaseClient;
  actorRuntimeId?: string | null;
};

export type MessageToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: MessageToolCtx) => Promise<unknown>;
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function ownerOf(ctx: MessageToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asUuid(v: unknown): string | null {
  const s = str(v);
  return UUID_RE.test(s) ? s : null;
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

const TARGET_TYPES = ["work_item", "task"];

export const MESSAGE_TOOLS: Record<string, MessageToolDef> = {
  message_send: {
    scopes: ["agent_bus:write"],
    description:
      "THE way to message the session working a task or work item. Routed by work item (a task resolves to its active work item): delivered on the target's next tool call (piggyback), else posted into its live session, else a fresh run is woken; unacked messages escalate to the CoS, then the operator. target = uuid or short_id (T####### / W#######). Use agent_bus_send only for broadcasts to runtimes, never for task-specific messages.",
    inputSchema: {
      type: "object",
      properties: {
        target_type: { type: "string", enum: TARGET_TYPES },
        target: { type: "string", description: "Task or work item uuid or short_id (T…/W…)" },
        body: { type: "string" },
        urgency: { type: "string", enum: ["normal", "urgent"], default: "normal" },
        dedupe_key: { type: "string", description: "Optional idempotency key; a repeat returns the original message." },
      },
      required: ["target_type", "target", "body"],
    },
    async run(ctx) {
      const targetType = str(ctx.args.target_type);
      const target = str(ctx.args.target);
      const body = str(ctx.args.body);
      if (!TARGET_TYPES.includes(targetType) || !target || !body) {
        throw new Error("target_type (work_item|task), target, body required");
      }
      const urgency = str(ctx.args.urgency) || "normal";
      if (urgency !== "normal" && urgency !== "urgent") {
        throw new Error("urgency must be normal|urgent");
      }
      const { data, error } = await ctx.serviceSb.rpc("message_send", {
        p_target_type: targetType,
        p_target: target,
        p_body: body,
        p_urgency: urgency,
        p_from_runtime_id: ctx.actorRuntimeId ?? null,
        p_from_label: null,
        p_source: {},
        p_dedupe_key: str(ctx.args.dedupe_key) || null,
        p_owner_user_id: ownerOf(ctx),
      });
      if (error) throw error;
      return data;
    },
  },

  message_ack: {
    scopes: ["agent_bus:write"],
    description:
      "Acknowledge messages for your work item after reading and acting on them. Pass the message ids from `pending_messages` (returned on a tool call) or the wake brief, plus your work_item_id. Unacked messages escalate.",
    inputSchema: {
      type: "object",
      properties: {
        message_ids: { type: "array", items: { type: "string" } },
        work_item_id: { type: "string" },
        session_id: { type: "string", description: "Optional; defaults to the work item's session_id" },
      },
      required: ["message_ids", "work_item_id"],
    },
    async run(ctx) {
      const ids = asUuidArray(ctx.args.message_ids);
      const workItemId = asUuid(ctx.args.work_item_id);
      if (ids.length === 0 || !workItemId) {
        throw new Error("message_ids (uuids) and work_item_id (uuid) required");
      }
      const { data, error } = await ctx.serviceSb.rpc("message_ack", {
        p_message_ids: ids,
        p_work_item_id: workItemId,
        p_session_id: str(ctx.args.session_id) || null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) throw error;
      return data;
    },
  },

  message_list: {
    scopes: ["agent_bus:read"],
    description:
      "List messages routed to a task or work item (state, channel, delivery/ack times, escalation level). target = uuid or short_id.",
    inputSchema: {
      type: "object",
      properties: {
        target_type: { type: "string", enum: TARGET_TYPES },
        target: { type: "string" },
        include_acked: { type: "boolean", default: true },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["target_type", "target"],
    },
    async run(ctx) {
      const targetType = str(ctx.args.target_type);
      const target = str(ctx.args.target);
      if (!TARGET_TYPES.includes(targetType) || !target) {
        throw new Error("target_type (work_item|task) and target required");
      }
      const { data, error } = await ctx.serviceSb.rpc("message_list", {
        p_target_type: targetType,
        p_target: target,
        p_include_acked: ctx.args.include_acked !== false,
        p_limit: typeof ctx.args.limit === "number" ? ctx.args.limit : 50,
      });
      if (error) throw error;
      return data;
    },
  },

  messenger_claim: {
    scopes: ["agent_bus:write"],
    description:
      "Messenger host only: claim coalesced message deliveries to post into live Claude Code sessions (`claude -p <text> --cloud <session_url>`). Returns deliveries with ready-to-send text. Report each with messenger_report.",
    inputSchema: {
      type: "object",
      properties: {
        messenger_id: { type: "string", description: "Stable id of the messenger host/process" },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
      required: ["messenger_id"],
    },
    async run(ctx) {
      const messengerId = str(ctx.args.messenger_id);
      if (!messengerId) throw new Error("messenger_id required");
      const { data, error } = await ctx.serviceSb.rpc("messenger_claim", {
        p_messenger_id: messengerId,
        p_limit: typeof ctx.args.limit === "number" ? ctx.args.limit : 5,
      });
      if (error) throw error;
      return data;
    },
  },

  messenger_report: {
    scopes: ["agent_bus:write"],
    description:
      "Messenger host only: report the result of a claimed delivery. ok=true marks its messages delivered; ok=false leaves them queued (piggyback or a fresh run picks them up).",
    inputSchema: {
      type: "object",
      properties: {
        delivery_id: { type: "string" },
        ok: { type: "boolean" },
        error: { type: "string" },
        messenger_id: { type: "string" },
      },
      required: ["delivery_id", "ok"],
    },
    async run(ctx) {
      const deliveryId = asUuid(ctx.args.delivery_id);
      if (!deliveryId || typeof ctx.args.ok !== "boolean") {
        throw new Error("delivery_id (uuid) and ok (boolean) required");
      }
      const { data, error } = await ctx.serviceSb.rpc("messenger_report", {
        p_delivery_id: deliveryId,
        p_ok: ctx.args.ok,
        p_error: str(ctx.args.error) || null,
        p_messenger_id: str(ctx.args.messenger_id) || null,
      });
      if (error) throw error;
      return data;
    },
  },

  messenger_health_report: {
    scopes: ["agent_bus:write"],
    description:
      "Messenger host only: report login/wrapper health. An unhealthy report opens an incident (Cockpit notification, CoS task, the operator card naming the re-login step).",
    inputSchema: {
      type: "object",
      properties: {
        host: { type: "string" },
        logged_in: { type: "boolean" },
        wrapper_ok: { type: "boolean" },
        detail: { type: "object" },
      },
      required: ["host", "logged_in", "wrapper_ok"],
    },
    async run(ctx) {
      const host = str(ctx.args.host);
      if (!host || typeof ctx.args.logged_in !== "boolean" || typeof ctx.args.wrapper_ok !== "boolean") {
        throw new Error("host, logged_in (boolean), wrapper_ok (boolean) required");
      }
      const detail = ctx.args.detail && typeof ctx.args.detail === "object" && !Array.isArray(ctx.args.detail)
        ? ctx.args.detail
        : {};
      const { data, error } = await ctx.serviceSb.rpc("messenger_health_report", {
        p_host: host,
        p_logged_in: ctx.args.logged_in,
        p_wrapper_ok: ctx.args.wrapper_ok,
        p_detail: detail,
      });
      if (error) throw error;
      return data;
    },
  },
};
