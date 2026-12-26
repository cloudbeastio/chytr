// Goose model binding (T#######, design §3.3, §5.1). SERVER-ONLY.
// One of the two engine files allowed to hold the service-role client (the other is actor.ts).
// It reads the `goose/primary` model binding; the Anthropic key comes from the shared
// resolver (lib/anthropicKey.ts, Settings > Integrations). It reads no business data and
// takes no actor.
import { createAnthropic } from "@ai-sdk/anthropic";
import type { LanguageModel } from "ai";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import { ANTHROPIC_KEY_MISSING_MESSAGE, anthropicFetch, readAnthropicKey } from "@/lib/anthropicKey";

export const GOOSE_FLOW_KEY = "goose";
export const GOOSE_DEFAULT_MODEL_ID = "claude-sonnet-5-5";
export const GOOSE_DEFAULT_MAX_TOKENS = 2048;

export interface GooseModel {
  model: LanguageModel;
  modelId: string;
  maxTokens: number;
}

export class GooseModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GooseModelConfigError";
  }
}

/**
 * QA-only forced model error (design §9.2, golden case G20). Honoured only when the app's
 * Supabase URL is the QA project; on production the variable does nothing.
 */
export const GOOSE_QA_SUPABASE_HOST = "your-project-ref.supabase.co";

export class GooseForcedModelError extends Error {
  constructor() {
    super("forced model error (GOOSE_TEST_FORCE_MODEL_ERROR, QA only)");
    this.name = "GooseForcedModelError";
  }
}

export function forcedModelError(env: Record<string, string | undefined> = process.env): boolean {
  if (env.GOOSE_TEST_FORCE_MODEL_ERROR !== "1") return false;
  const raw = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return false;
  try {
    return new URL(raw).hostname === GOOSE_QA_SUPABASE_HOST;
  } catch {
    return false;
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

type Sb = ReturnType<typeof createServiceRoleClient>;

/** `decisions_binding_get` returns only provider + model, so max_tokens needs its own read. Never throws. */
async function readMaxTokens(sb: Sb): Promise<number> {
  try {
    const { data, error } = await sb.rpc("decisions_model_binding_list", {});
    if (error) return GOOSE_DEFAULT_MAX_TOKENS;
    const bindings = asRecord(data).bindings;
    if (!Array.isArray(bindings)) return GOOSE_DEFAULT_MAX_TOKENS;
    for (const raw of bindings) {
      const b = asRecord(raw);
      if (b.flow_key !== GOOSE_FLOW_KEY || b.role !== "primary") continue;
      const n = asRecord(b.params).max_tokens;
      if (typeof n === "number" && Number.isFinite(n) && n >= 256 && n <= 16000) return Math.floor(n);
    }
  } catch {
    // fall through to the default
  }
  return GOOSE_DEFAULT_MAX_TOKENS;
}

export async function resolveGooseModel(): Promise<GooseModel> {
  if (forcedModelError()) throw new GooseForcedModelError();
  let sb: Sb | null = null;
  try {
    sb = createServiceRoleClient();
  } catch {
    sb = null;
  }

  let providerKey = "anthropic";
  let modelId = GOOSE_DEFAULT_MODEL_ID;
  if (sb) {
    const { data, error } = await sb.rpc("decisions_binding_get", { p_flow_key: GOOSE_FLOW_KEY, p_role: "primary" });
    if (!error && data) {
      const b = asRecord(data);
      if (typeof b.provider_key === "string" && b.provider_key) providerKey = b.provider_key;
      if (typeof b.model_id === "string" && b.model_id) modelId = b.model_id;
    }
  }
  if (providerKey !== "anthropic") {
    throw new GooseModelConfigError(`Goose model provider "${providerKey}" is not supported (anthropic only)`);
  }

  // T#######: the key's one home is Settings > Integrations, via the shared resolver.
  // No LLMs-page provider token, no env fallback.
  const apiKey = await readAnthropicKey();
  if (!apiKey) throw new GooseModelConfigError(`Goose model key is not configured (${ANTHROPIC_KEY_MISSING_MESSAGE})`);

  const maxTokens = sb ? await readMaxTokens(sb) : GOOSE_DEFAULT_MAX_TOKENS;
  return { model: createAnthropic({ apiKey, fetch: anthropicFetch("goose") })(modelId), modelId, maxTokens };
}
