import { getIntegrationSecretSvc } from "./integrationSecret.ts";
const XAI_BASE = "https://api.x.ai/v1";
const GROK_MODEL = "grok-4-1-fast-reasoning";
export const GROK_MODEL_FAST = "grok-4-1-fast-non-reasoning";
const CHAT_TIMEOUT_MS = 120_000;

export type GrokMessage = { role: "system" | "user" | "assistant"; content: string };

export type GrokOptions = { temperature?: number; max_tokens?: number; model?: string };

/**
 * xAI OpenAI-compatible chat. Requires XAI_API_KEY in edge secrets.
 * Reasoning is automatic; do not set reasoning_effort (unsupported on 4-1 fast).
 */
export async function grokChatJson(
  system: string,
  user: string,
  options: GrokOptions = {}
): Promise<string> {
  const key = await getIntegrationSecretSvc("xai", "api_key");
  if (!key) throw new Error("XAI_API_KEY not configured");

  const body = {
    model: options.model ?? GROK_MODEL,
    messages: [
      { role: "system" as const, content: system },
      { role: "user" as const, content: user },
    ],
    response_format: { type: "json_object" as const },
    temperature: options.temperature ?? 0.2,
    max_tokens: options.max_tokens ?? 2_000,
  };

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), CHAT_TIMEOUT_MS);
  try {
    const res = await fetch(`${XAI_BASE}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`grok_http_${res.status}: ${t.slice(0, 500)}`);
    }
    // deno-lint-ignore no-explicit-any
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const out = j.choices?.[0]?.message?.content;
    if (!out) throw new Error("grok_empty_content");
    return out;
  } finally {
    clearTimeout(t);
  }
}

export const GROK_MODEL_NAME = GROK_MODEL;
