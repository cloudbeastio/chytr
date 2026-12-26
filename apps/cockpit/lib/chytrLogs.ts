/**
 * Execution-log reads for Cockpit work-item drawer.
 * Prefer cb-main mirror (chytr_agent_logs_list). Fall back to live chytr MCP.
 * Credentials: Cockpit Integrations Vault first, then process.env fallback.
 * Join key = runtime run id (ops.work_items.chyt_id legacy column).
 */

import type { SupabaseClient } from "@supabase/supabase-js";

const CHYTR_FETCH_TIMEOUT_MS = 12_000;

export type ChytrLogRow = {
  id?: string;
  conversation_id?: string | null;
  event_type?: string | null;
  created_at?: string | null;
  model?: string | null;
  payload?: Record<string, unknown> | null;
  source_repo?: string | null;
  source_repo_name?: string | null;
};

function chytrEnvFallback(): { baseUrl: string; apiKey: string } | null {
  const baseUrl = (
    process.env.CHYTR_URL ||
    process.env.CHYTR_PUBLIC_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const apiKey = (process.env.CHYTR_API_KEY || "").trim();
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

export async function resolveChytrClient(
  sb?: SupabaseClient | null,
): Promise<{ baseUrl: string; apiKey: string } | null> {
  if (sb) {
    try {
      const { data, error } = await sb.rpc("chytr_integration_get_secrets");
      if (!error && data && typeof data === "object") {
        const row = data as {
          base_url?: string | null;
          api_key?: string | null;
        };
        const baseUrl = (row.base_url ?? "").trim().replace(/\/+$/, "");
        const apiKey = (row.api_key ?? "").trim();
        if (baseUrl && apiKey) return { baseUrl, apiKey };
      }
    } catch {
      /* fall through to env */
    }
  }
  return chytrEnvFallback();
}

export async function fetchLocalChytrLogs(
  sb: SupabaseClient,
  runtimeRunId: string,
  limit = 100,
): Promise<{ ok: boolean; logs: ChytrLogRow[]; error?: string }> {
  const id = runtimeRunId.trim();
  if (!id) return { ok: false, logs: [], error: "runtime_run_id required" };
  try {
    const { data, error } = await sb.rpc("chytr_agent_logs_list", {
      p_conversation_id: id,
      p_limit: Math.max(1, Math.min(limit, 500)),
    });
    if (error) return { ok: false, logs: [], error: error.message };
    const logs = (Array.isArray(data) ? data : []) as ChytrLogRow[];
    return { ok: true, logs };
  } catch (e) {
    return {
      ok: false,
      logs: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function fetchChytrLogsByRuntimeRunId(
  runtimeRunId: string,
  limit = 100,
  sb?: SupabaseClient | null,
): Promise<{
  ok: boolean;
  logs: ChytrLogRow[];
  error?: string;
  skipped?: "env_unset";
}> {
  const env = await resolveChytrClient(sb);
  if (!env) {
    return {
      ok: false,
      logs: [],
      skipped: "env_unset",
      error: "Chytr not configured (Integrations → Chytr log drain)",
    };
  }
  const id = runtimeRunId.trim();
  if (!id) return { ok: false, logs: [], error: "runtime_run_id required" };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHYTR_FETCH_TIMEOUT_MS);
    const res = await fetch(`${env.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "chytr_logs_list",
          arguments: {
            conversation_id: id,
            runtime_run_id: id,
            limit: Math.max(1, Math.min(limit, 500)),
          },
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { ok: false, logs: [], error: `chytr mcp HTTP ${res.status}` };
    }

    const body = (await res.json()) as {
      result?: {
        content?: Array<{ type?: string; text?: string }>;
        isError?: boolean;
        structuredContent?: { logs?: ChytrLogRow[]; data?: { logs?: ChytrLogRow[] } };
      };
      error?: { message?: string };
    };

    if (body.error?.message) {
      return { ok: false, logs: [], error: body.error.message };
    }

    const structured =
      body.result?.structuredContent?.logs ??
      body.result?.structuredContent?.data?.logs;
    if (Array.isArray(structured)) {
      return { ok: true, logs: structured };
    }

    const text = body.result?.content?.find((c) => c.type === "text")?.text;
    if (typeof text === "string" && text.trim()) {
      try {
        const parsed = JSON.parse(text) as {
          ok?: boolean;
          data?: { logs?: ChytrLogRow[] };
          logs?: ChytrLogRow[];
          error?: string;
        };
        if (parsed.error) return { ok: false, logs: [], error: parsed.error };
        const logs = parsed.data?.logs ?? parsed.logs ?? [];
        return { ok: true, logs: Array.isArray(logs) ? logs : [] };
      } catch {
        return { ok: false, logs: [], error: "chytr mcp response not JSON" };
      }
    }

    if (body.result?.isError) {
      return { ok: false, logs: [], error: "chytr_logs_list isError" };
    }

    return { ok: true, logs: [] };
  } catch (e) {
    return {
      ok: false,
      logs: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
