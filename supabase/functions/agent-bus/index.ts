/**
 * Agent message bus Edge HTTP facade (T####### Phase A).
 * SoT = public.agent_bus_* SECURITY DEFINER RPCs. MCP also calls those RPCs;
 * this Edge surface is for long-lived / non-MCP clients (Realtime companions).
 *
 * verify_jwt = false — EVERY action is authenticated here (2026-11-18; `agents`,
 * `inbox` and `ack` used to skip the check entirely):
 *   - writes (register/subscribe/heartbeat/broadcast/send/reply): service-role
 *     bearer (or the DB cron secret);
 *   - reads + ack (agents/inbox/ack): the same, or a signed-in admin user JWT.
 */
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import { requireCronServiceOrAdmin } from "../_shared/cronAuth.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-agent-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function svc(): SupabaseClient {
  const url = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

type Action =
  | "register"
  | "subscribe"
  | "heartbeat"
  | "agents"
  | "broadcast"
  | "send"
  | "inbox"
  | "reply"
  | "ack";

function asUuid(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(s)
    ? s
    : null;
}

function asUuidArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    const u = asUuid(item);
    if (!u) return null;
    out.push(u);
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const action = String(body.action ?? "").trim() as Action;
  // Nothing below runs unauthenticated. An admin user may read / ack; only a
  // machine credential (service bearer or cron secret) may write.
  const auth = await requireCronServiceOrAdmin(req);
  if (!auth.ok) return json({ ok: false, error: "unauthorized" }, 401);
  const writeOk = auth.via !== "admin";
  const sb = svc();

  try {
    switch (action) {
      case "register":
      case "subscribe": {
        if (!writeOk) return json({ ok: false, error: "forbidden" }, 403);
        const agentId = asUuid(body.agent_id);
        const sessionKey = typeof body.session_key === "string"
          ? body.session_key.trim()
          : "";
        if (!agentId || !sessionKey) {
          return json({ ok: false, error: "agent_id_and_session_key_required" }, 400);
        }
        const channels = Array.isArray(body.channels)
          ? body.channels.filter((c): c is string => typeof c === "string")
          : ["agentbus:all", `agentbus:agent:${agentId}`];
        const { data, error } = await sb.rpc("agent_bus_subscribe", {
          p_agent_id: agentId,
          p_session_key: sessionKey,
          p_work_item_id: asUuid(body.work_item_id),
          p_channels: channels,
          p_owner_user_id: asUuid(body.owner_user_id),
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      case "heartbeat": {
        if (!writeOk) return json({ ok: false, error: "forbidden" }, 403);
        const agentId = asUuid(body.agent_id);
        const sessionKey = typeof body.session_key === "string"
          ? body.session_key.trim()
          : "";
        if (!agentId || !sessionKey) {
          return json({ ok: false, error: "agent_id_and_session_key_required" }, 400);
        }
        const { data, error } = await sb.rpc("agent_bus_heartbeat", {
          p_agent_id: agentId,
          p_session_key: sessionKey,
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      case "agents": {
        const { data, error } = await sb.rpc("agent_bus_list_agents", {
          p_only_active: body.only_active !== false,
          p_only_clocked_in: body.only_clocked_in === true,
        });
        if (error) throw error;
        return json(data ?? { ok: true, agents: [] });
      }
      case "broadcast": {
        if (!writeOk) return json({ ok: false, error: "forbidden" }, 403);
        const bodyText = typeof body.body === "string" ? body.body : "";
        if (!bodyText.trim()) return json({ ok: false, error: "body_required" }, 400);
        const { data, error } = await sb.rpc("agent_bus_broadcast", {
          p_from_agent_id: asUuid(body.from_agent_id),
          p_body: bodyText,
          p_kind: typeof body.kind === "string" ? body.kind : "broadcast",
          p_only_clocked_in: body.only_clocked_in === true,
          p_subject: typeof body.subject === "string" ? body.subject : null,
          p_owner_user_id: asUuid(body.owner_user_id),
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      case "send": {
        if (!writeOk) return json({ ok: false, error: "forbidden" }, 403);
        const from = asUuid(body.from_agent_id);
        const to = asUuidArray(body.to_agent_ids);
        const bodyText = typeof body.body === "string" ? body.body : "";
        if (!from || !to || !bodyText.trim()) {
          return json({ ok: false, error: "from_to_body_required" }, 400);
        }
        const { data, error } = await sb.rpc("agent_bus_send", {
          p_from_agent_id: from,
          p_to_agent_ids: to,
          p_body: bodyText,
          p_thread_id: asUuid(body.thread_id),
          p_subject: typeof body.subject === "string" ? body.subject : null,
          p_owner_user_id: asUuid(body.owner_user_id),
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      case "inbox": {
        const agentId = asUuid(body.agent_id);
        if (!agentId) return json({ ok: false, error: "agent_id_required" }, 400);
        const { data, error } = await sb.rpc("agent_bus_inbox", {
          p_agent_id: agentId,
          p_status: typeof body.status === "string" ? body.status : null,
          p_limit: typeof body.limit === "number" ? body.limit : 50,
        });
        if (error) throw error;
        return json(data ?? { ok: true, items: [] });
      }
      case "reply": {
        if (!writeOk) return json({ ok: false, error: "forbidden" }, 403);
        const from = asUuid(body.from_agent_id);
        const bodyText = typeof body.body === "string" ? body.body : "";
        if (!from || !bodyText.trim()) {
          return json({ ok: false, error: "from_body_required" }, 400);
        }
        const { data, error } = await sb.rpc("agent_bus_reply", {
          p_from_agent_id: from,
          p_body: bodyText,
          p_thread_id: asUuid(body.thread_id),
          p_in_reply_to: asUuid(body.in_reply_to),
          p_group: body.group !== false,
          p_owner_user_id: asUuid(body.owner_user_id),
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      case "ack": {
        const agentId = asUuid(body.agent_id);
        const messageId = asUuid(body.message_id);
        if (!agentId || !messageId) {
          return json({ ok: false, error: "agent_id_and_message_id_required" }, 400);
        }
        const { data, error } = await sb.rpc("agent_bus_ack", {
          p_agent_id: agentId,
          p_message_id: messageId,
        });
        if (error) throw error;
        return json(data ?? { ok: true });
      }
      default:
        return json({
          ok: false,
          error: "unknown_action",
          allowed: [
            "register",
            "subscribe",
            "heartbeat",
            "agents",
            "broadcast",
            "send",
            "inbox",
            "reply",
            "ack",
          ],
        }, 400);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[agent-bus]", action, msg);
    return json({ ok: false, error: msg }, 500);
  }
});
