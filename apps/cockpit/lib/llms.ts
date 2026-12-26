/**
 * LLM registry (decisions.providers + decisions.model_bindings).
 * Session client calls SECURITY DEFINER RPCs. Never reads Vault.
 * A returned row is projected — vault_secret_id and token fields are dropped.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

type Sb = SupabaseClient;

export class LlmAdminError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "LlmAdminError";
    this.code = code;
  }
}

export const PROVIDER_KEY_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const BINDING_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Pinned ids only. Floating aliases are rejected in the RPC too. */
export const FLOATING_MODEL_RE = /(^latest$|-latest$|^alias$|\/latest$)/i;

export const LLM_ROLES = ["primary", "shadow", "escalation"] as const;
export type LlmRole = (typeof LLM_ROLES)[number];

export type LlmProvider = {
  provider_key: string;
  endpoint_url: string;
  enabled: boolean;
  has_vault: boolean;
  created_at?: string;
  updated_at?: string;
};

export type LlmBinding = {
  id: string;
  instance_name: string;
  flow_key: string;
  role: LlmRole;
  provider_key: string;
  model_id: string;
  params: Record<string, unknown>;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
};

export type LlmFlow = {
  flow_key: string;
  description: string;
  enabled: boolean;
};

const LEAK_KEYS = new Set([
  "vault_secret_id",
  "token",
  "api_key",
  "decrypted_secret",
  "secret",
]);

export function redactSecret(message: string, secret: string | null | undefined): string {
  const s = secret?.trim() ?? "";
  if (s.length < 8 || !message.includes(s)) return message;
  return message.split(s).join("[redacted]");
}

export function llmStatusFor(e: unknown): number {
  const code = e instanceof LlmAdminError ? e.code : undefined;
  const msg = e instanceof Error ? e.message : String(e);
  if (code === "28000" || /^unauthorized$/i.test(msg.trim())) return 401;
  if (
    code === "42501" ||
    /owner or admin required|permission denied|insufficient_privilege/i.test(msg)
  ) {
    return 403;
  }
  if (
    code === "P0001" ||
    code === "23505" ||
    code === "23514" ||
    code === "23503" ||
    code === "22P02" ||
    code === "22023"
  ) {
    return 400;
  }
  return 500;
}

function throwRpc(error: { message?: string; code?: string } | null, fallback: string): never {
  throw new LlmAdminError(error?.message || fallback, error?.code);
}

function asRecord(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== "object" || Array.isArray(row)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    if (!LEAK_KEYS.has(k)) out[k] = v;
  }
  return out;
}

export function asProvider(row: unknown): LlmProvider {
  const r = asRecord(row);
  return {
    provider_key: String(r.provider_key ?? ""),
    endpoint_url: String(r.endpoint_url ?? ""),
    enabled: Boolean(r.enabled),
    has_vault: Boolean(r.has_vault),
    created_at: r.created_at != null ? String(r.created_at) : undefined,
    updated_at: r.updated_at != null ? String(r.updated_at) : undefined,
  };
}

export function asBinding(row: unknown): LlmBinding {
  const r = asRecord(row);
  const role = String(r.role ?? "primary");
  const params =
    r.params && typeof r.params === "object" && !Array.isArray(r.params)
      ? (r.params as Record<string, unknown>)
      : {};
  return {
    id: String(r.id ?? ""),
    instance_name: String(r.instance_name ?? ""),
    flow_key: String(r.flow_key ?? ""),
    role: (LLM_ROLES as readonly string[]).includes(role) ? (role as LlmRole) : "primary",
    provider_key: String(r.provider_key ?? ""),
    model_id: String(r.model_id ?? ""),
    params,
    enabled: Boolean(r.enabled),
    created_at: r.created_at != null ? String(r.created_at) : undefined,
    updated_at: r.updated_at != null ? String(r.updated_at) : undefined,
  };
}

function asFlow(row: unknown): LlmFlow {
  const r = asRecord(row);
  return {
    flow_key: String(r.flow_key ?? ""),
    description: String(r.description ?? ""),
    enabled: Boolean(r.enabled),
  };
}

export function blankToken(token: string | null | undefined): string | null {
  const t = token?.trim() ?? "";
  return t.length > 0 ? t : null;
}

/**
 * T#######: the Anthropic key's one home is Settings > Integrations (tested on
 * save). An anthropic token sent to the LLMs registry is refused, never stored
 * where nothing reads it. The DB (decisions.llm_put_provider_secret) refuses it too.
 */
export const ANTHROPIC_TOKEN_REFUSED =
  "The Anthropic key is not stored on the LLMs page. Save it in Settings > Integrations, which tests it before storing it. This page manages only the anthropic provider's enabled state, bindings and models.";

export function isAnthropicProvider(providerKey: string | null | undefined): boolean {
  return (providerKey ?? "").trim().toLowerCase() === "anthropic";
}

function refuseAnthropicToken(providerKey: string, token: string | null | undefined): void {
  if (isAnthropicProvider(providerKey) && blankToken(token)) {
    throw new LlmAdminError(ANTHROPIC_TOKEN_REFUSED, "22023");
  }
}

export async function listLlmProviders(sb: Sb): Promise<LlmProvider[]> {
  const { data, error } = await sb.rpc("decisions_provider_list", {});
  if (error) throwRpc(error, "decisions_provider_list failed");
  const rows = Array.isArray(data) ? data : [];
  return rows.map(asProvider);
}

export async function createLlmProvider(
  sb: Sb,
  input: {
    providerKey: string;
    endpointUrl: string;
    enabled?: boolean;
    token?: string | null;
  },
): Promise<LlmProvider> {
  refuseAnthropicToken(input.providerKey, input.token);
  const { data, error } = await sb.rpc("decisions_provider_create", {
    p_provider_key: input.providerKey,
    p_endpoint_url: input.endpointUrl,
    p_enabled: input.enabled ?? false,
    p_token: blankToken(input.token),
  });
  if (error) throwRpc(error, "decisions_provider_create failed");
  return asProvider(data);
}

export async function updateLlmProvider(
  sb: Sb,
  providerKey: string,
  patch: {
    endpointUrl?: string;
    enabled?: boolean;
    token?: string | null;
  },
): Promise<LlmProvider> {
  refuseAnthropicToken(providerKey, patch.token);
  const { data, error } = await sb.rpc("decisions_provider_update", {
    p_provider_key: providerKey,
    p_endpoint_url: patch.endpointUrl ?? null,
    p_enabled: patch.enabled ?? null,
    p_token: blankToken(patch.token),
  });
  if (error) throwRpc(error, "decisions_provider_update failed");
  return asProvider(data);
}

export async function setLlmProviderEnabled(
  sb: Sb,
  providerKey: string,
  enabled: boolean,
): Promise<LlmProvider> {
  const { data, error } = await sb.rpc("decisions_provider_set_enabled", {
    p_provider_key: providerKey,
    p_enabled: enabled,
  });
  if (error) throwRpc(error, "decisions_provider_set_enabled failed");
  return asProvider(data);
}

export async function listLlmBindings(
  sb: Sb,
): Promise<{ bindings: LlmBinding[]; flows: LlmFlow[] }> {
  const { data, error } = await sb.rpc("decisions_model_binding_list", {});
  if (error) throwRpc(error, "decisions_model_binding_list failed");
  const body = asRecord(data);
  const bindings = Array.isArray(body.bindings) ? body.bindings.map(asBinding) : [];
  const flows = Array.isArray(body.flows) ? body.flows.map(asFlow) : [];
  return { bindings, flows };
}

export async function createLlmBinding(
  sb: Sb,
  input: {
    instanceName: string;
    flowKey: string;
    role: LlmRole;
    providerKey: string;
    modelId: string;
    params?: Record<string, unknown> | null;
    enabled?: boolean;
  },
): Promise<LlmBinding> {
  const { data, error } = await sb.rpc("decisions_model_binding_create", {
    p_instance_name: input.instanceName,
    p_flow_key: input.flowKey,
    p_role: input.role,
    p_provider_key: input.providerKey,
    p_model_id: input.modelId,
    p_params: input.params ?? {},
    p_enabled: input.enabled ?? false,
  });
  if (error) throwRpc(error, "decisions_model_binding_create failed");
  return asBinding(data);
}

export async function updateLlmBinding(
  sb: Sb,
  id: string,
  patch: {
    instanceName?: string;
    flowKey?: string;
    role?: LlmRole;
    providerKey?: string;
    modelId?: string;
    params?: Record<string, unknown> | null;
    enabled?: boolean;
  },
): Promise<LlmBinding> {
  const { data, error } = await sb.rpc("decisions_model_binding_update", {
    p_id: id,
    p_instance_name: patch.instanceName ?? null,
    p_flow_key: patch.flowKey ?? null,
    p_role: patch.role ?? null,
    p_provider_key: patch.providerKey ?? null,
    p_model_id: patch.modelId ?? null,
    p_params: patch.params === undefined ? null : patch.params,
    p_enabled: patch.enabled ?? null,
  });
  if (error) throwRpc(error, "decisions_model_binding_update failed");
  return asBinding(data);
}

export async function setLlmBindingEnabled(
  sb: Sb,
  id: string,
  enabled: boolean,
): Promise<LlmBinding> {
  const { data, error } = await sb.rpc("decisions_model_binding_set_enabled", {
    p_id: id,
    p_enabled: enabled,
  });
  if (error) throwRpc(error, "decisions_model_binding_set_enabled failed");
  return asBinding(data);
}
