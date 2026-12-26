/**
 * LLM registry MCP tools. Thin wrappers over the same RPCs the Cockpit
 * HTTP routes call. Provider API tokens go to Vault and are never returned.
 * Agent MCP PATs are a different credential — do not paste one here.
 *
 * Scope: decisions:read (list) / decisions:write (mutate).
 * The RPC also requires the token user to be a workspace owner or admin.
 * p_actor is taken from the token, never from tool arguments.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

export type LlmToolCtx = {
  args: Record<string, unknown>;
  patOwnerUserId: string | null;
  authUserId: string | null;
  sb: SupabaseClient;
};

export type LlmToolDef = {
  scopes: string[];
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ctx: LlmToolCtx) => Promise<unknown>;
};

const ROLES = ["primary", "shadow", "escalation"] as const;

function actorOf(ctx: LlmToolCtx): string | null {
  return ctx.patOwnerUserId ?? ctx.authUserId;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function redact(message: string, secret: string): string {
  if (secret.length < 8 || !message.includes(secret)) return message;
  return message.split(secret).join("[redacted]");
}

async function callRpc(
  ctx: LlmToolCtx,
  fn: string,
  args: Record<string, unknown>,
  secret = "",
): Promise<{ ok: true; data: unknown } | { ok: false; error: string; message: string }> {
  const actor = actorOf(ctx);
  if (!actor) return { ok: false, error: "auth", message: "no owner for token" };
  const { data, error } = await ctx.sb.rpc(fn, { ...args, p_actor: actor });
  if (error) {
    const msg = redact(error.message || fn, secret);
    return { ok: false, error: "rpc_failed", message: msg };
  }
  return { ok: true, data };
}

/**
 * T#######: the Anthropic key's one home is Cockpit Settings > Integrations
 * (tested on save). An anthropic token sent here is refused, never stored where
 * nothing reads it. decisions.llm_put_provider_secret refuses it in the DB too.
 */
export const ANTHROPIC_TOKEN_REFUSED =
  "The Anthropic key is not stored in the LLM registry. Save it in Cockpit Settings > Integrations, which tests it before storing it. llm_provider_* manages only the anthropic provider's endpoint, enabled state, bindings and models.";

function anthropicTokenRefusal(providerKey: string, token: string) {
  return providerKey.toLowerCase() === "anthropic" && token
    ? { ok: false as const, error: "anthropic_token_refused", message: ANTHROPIC_TOKEN_REFUSED }
    : null;
}

export const LLM_TOOLS: Record<string, LlmToolDef> = {
  llm_provider_list: {
    scopes: ["decisions:read"],
    description:
      "List LLM providers (key, https endpoint, enabled, has_vault). Never returns a Vault id or API token. Workspace owner or admin only.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_provider_list", {});
      if (!res.ok) return res;
      return { ok: true, providers: res.data ?? [] };
    },
  },

  llm_provider_create: {
    scopes: ["decisions:write"],
    description:
      "Create an LLM provider. Optional token is stored in Vault and is not returned. Blank token means no secret yet. enabled defaults false (kill switch). Provider API tokens are not agent MCP PATs. Workspace owner or admin only. An anthropic token is refused: the Anthropic key lives in Cockpit Settings > Integrations.",
    inputSchema: {
      type: "object",
      properties: {
        provider_key: { type: "string", description: "Lowercase key, e.g. anthropic" },
        endpoint_url: { type: "string", description: "https URL. Cockpit does not call it." },
        enabled: { type: "boolean", default: false },
        token: {
          type: "string",
          description: "Provider API token. Write-only. Omit to skip Vault. Refused for anthropic: its key lives in Cockpit Settings > Integrations.",
        },
      },
      required: ["provider_key", "endpoint_url"],
    },
    async run(ctx) {
      const token = str(ctx.args.token);
      const refused = anthropicTokenRefusal(str(ctx.args.provider_key), token);
      if (refused) return refused;
      const res = await callRpc(
        ctx,
        "decisions_provider_create",
        {
          p_provider_key: str(ctx.args.provider_key),
          p_endpoint_url: str(ctx.args.endpoint_url),
          p_enabled: ctx.args.enabled == null ? false : Boolean(ctx.args.enabled),
          p_token: token || null,
        },
        token,
      );
      if (!res.ok) return res;
      return { ok: true, provider: res.data };
    },
  },

  llm_provider_update: {
    scopes: ["decisions:write"],
    description:
      "Update an LLM provider by provider_key. Omit a field to leave it unchanged. A blank or omitted token keeps the Vault secret. Does not return the secret. Workspace owner or admin only. An anthropic token is refused: the Anthropic key lives in Cockpit Settings > Integrations.",
    inputSchema: {
      type: "object",
      properties: {
        provider_key: { type: "string" },
        endpoint_url: { type: "string" },
        enabled: { type: "boolean" },
        token: { type: "string", description: "Omit or blank to keep the stored token. Refused for anthropic: its key lives in Cockpit Settings > Integrations." },
      },
      required: ["provider_key"],
    },
    async run(ctx) {
      const token = str(ctx.args.token);
      const refused = anthropicTokenRefusal(str(ctx.args.provider_key), token);
      if (refused) return refused;
      const args: Record<string, unknown> = {
        p_provider_key: str(ctx.args.provider_key),
        p_endpoint_url: ctx.args.endpoint_url == null ? null : str(ctx.args.endpoint_url),
        p_enabled: ctx.args.enabled == null ? null : Boolean(ctx.args.enabled),
        p_token: token || null,
      };
      const res = await callRpc(ctx, "decisions_provider_update", args, token);
      if (!res.ok) return res;
      return { ok: true, provider: res.data };
    },
  },

  llm_provider_disable: {
    scopes: ["decisions:write"],
    description:
      "Disable an LLM provider (kill switch). The Vault secret is kept. Workspace owner or admin only.",
    inputSchema: {
      type: "object",
      properties: { provider_key: { type: "string" } },
      required: ["provider_key"],
    },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_provider_set_enabled", {
        p_provider_key: str(ctx.args.provider_key),
        p_enabled: false,
      });
      if (!res.ok) return res;
      return { ok: true, provider: res.data };
    },
  },

  llm_binding_list: {
    scopes: ["decisions:read"],
    description:
      "List named model bindings (instance, flow, role, provider, pinned model_id, params, enabled) and the flow options. No secrets. Workspace owner or admin only.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_model_binding_list", {});
      if (!res.ok) return res;
      const body = (res.data ?? {}) as { bindings?: unknown; flows?: unknown };
      return {
        ok: true,
        bindings: body.bindings ?? [],
        flows: body.flows ?? [],
      };
    },
  },

  llm_binding_create: {
    scopes: ["decisions:write"],
    description:
      "Create a named model binding. model_id must be a pinned id (not a floating alias such as latest). One binding per flow_key + role. enabled defaults false. Workspace owner or admin only.",
    inputSchema: {
      type: "object",
      properties: {
        instance_name: { type: "string" },
        flow_key: { type: "string" },
        role: { type: "string", enum: [...ROLES] },
        provider_key: { type: "string" },
        model_id: { type: "string", description: "Pinned model id, e.g. claude-sonnet-5" },
        params: { type: "object" },
        enabled: { type: "boolean", default: false },
      },
      required: ["instance_name", "flow_key", "role", "provider_key", "model_id"],
    },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_model_binding_create", {
        p_instance_name: str(ctx.args.instance_name),
        p_flow_key: str(ctx.args.flow_key),
        p_role: str(ctx.args.role),
        p_provider_key: str(ctx.args.provider_key),
        p_model_id: str(ctx.args.model_id),
        p_params: ctx.args.params ?? {},
        p_enabled: ctx.args.enabled == null ? false : Boolean(ctx.args.enabled),
      });
      if (!res.ok) return res;
      return { ok: true, binding: res.data };
    },
  },

  llm_binding_update: {
    scopes: ["decisions:write"],
    description:
      "Update a model binding by id. Omit a field to leave it unchanged. model_id, when set, must be a pinned id. Workspace owner or admin only.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Binding id" },
        instance_name: { type: "string" },
        flow_key: { type: "string" },
        role: { type: "string", enum: [...ROLES] },
        provider_key: { type: "string" },
        model_id: { type: "string" },
        params: { type: "object" },
        enabled: { type: "boolean" },
      },
      required: ["id"],
    },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_model_binding_update", {
        p_id: str(ctx.args.id),
        p_instance_name: ctx.args.instance_name == null ? null : str(ctx.args.instance_name),
        p_flow_key: ctx.args.flow_key == null ? null : str(ctx.args.flow_key),
        p_role: ctx.args.role == null ? null : str(ctx.args.role),
        p_provider_key: ctx.args.provider_key == null ? null : str(ctx.args.provider_key),
        p_model_id: ctx.args.model_id == null ? null : str(ctx.args.model_id),
        p_params: ctx.args.params === undefined ? null : ctx.args.params,
        p_enabled: ctx.args.enabled == null ? null : Boolean(ctx.args.enabled),
      });
      if (!res.ok) return res;
      return { ok: true, binding: res.data };
    },
  },

  llm_binding_disable: {
    scopes: ["decisions:write"],
    description:
      "Disable a model binding (kill switch). The row stays. Re-enable with llm_binding_update enabled true. Workspace owner or admin only.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    async run(ctx) {
      const res = await callRpc(ctx, "decisions_model_binding_set_enabled", {
        p_id: str(ctx.args.id),
        p_enabled: false,
      });
      if (!res.ok) return res;
      return { ok: true, binding: res.data };
    },
  },
};
