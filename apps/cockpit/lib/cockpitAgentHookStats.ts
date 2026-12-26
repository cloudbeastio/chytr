/**
 * Agent-hook tool-use stats — typed seam over
 * public.chytr_agent_logs_tool_stats / chytr_agent_session_get (T#######).
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export type HookStatsHours = 24 | 168 | 720;

export type HookToolRow = {
  tool: string;
  n: number;
  failures: number;
  repos: number;
  last_at: string | null;
};

export type HookRepoRow = {
  repo: string;
  n: number;
  sessions: number;
  tools: number;
  last_at: string | null;
};

export type HookSessionRow = {
  conversation_id: string;
  repo: string;
  n: number;
  last_at: string | null;
  work_item_id: string | null;
  work_item_short_id: string | null;
  joined_work_item_id: string | null;
  joined_work_item_short_id: string | null;
};

export type HookEventTypeRow = {
  event_type: string;
  n: number;
};

export type HookAgentRow = {
  runtime_id: string | null;
  name: string;
  n: number;
};

export type HookStatsTotals = {
  events: number;
  sessions: number;
  linked_events: number;
  linked_sessions: number;
  last_event_at: string | null;
};

export type HookStatsPayload = {
  ok: boolean;
  hours: number;
  generated_at: string | null;
  totals: HookStatsTotals;
  by_event_type: HookEventTypeRow[];
  by_agent: HookAgentRow[];
  by_tool: HookToolRow[];
  by_repo: HookRepoRow[];
  by_session: HookSessionRow[];
};

export function emptyHookStats(hours: HookStatsHours = 168): HookStatsPayload {
  return {
    ok: true,
    hours,
    generated_at: null,
    totals: {
      events: 0,
      sessions: 0,
      linked_events: 0,
      linked_sessions: 0,
      last_event_at: null,
    },
    by_event_type: [],
    by_agent: [],
    by_tool: [],
    by_repo: [],
    by_session: [],
  };
}

function asInt(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function asText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

export function sessionWorkItemId(row: HookSessionRow): string | null {
  return asText(row.work_item_id) ?? asText(row.joined_work_item_id);
}

export function sessionWorkItemShortId(row: HookSessionRow): string | null {
  return asText(row.work_item_short_id) ?? asText(row.joined_work_item_short_id);
}

export async function getAgentHookStats(
  sb: SupabaseClient,
  hours: HookStatsHours,
): Promise<HookStatsPayload> {
  const { data, error } = await sb.rpc("chytr_agent_logs_tool_stats", {
    p_hours: hours,
    p_owner_user_id: null,
  });
  if (error) throw new Error(error.message || "chytr_agent_logs_tool_stats failed");

  const raw = (data ?? {}) as Record<string, unknown>;
  const totals = (raw.totals ?? {}) as Record<string, unknown>;
  return {
    ok: raw.ok !== false,
    hours: asInt(raw.hours) || hours,
    generated_at: asText(raw.generated_at),
    totals: {
      events: asInt(totals.events),
      sessions: asInt(totals.sessions),
      linked_events: asInt(totals.linked_events),
      linked_sessions: asInt(totals.linked_sessions),
      last_event_at: asText(totals.last_event_at),
    },
    by_event_type: Array.isArray(raw.by_event_type)
      ? (raw.by_event_type as HookEventTypeRow[]).map((r) => ({
          event_type: String(r.event_type || "unknown"),
          n: asInt(r.n),
        }))
      : [],
    by_agent: Array.isArray(raw.by_agent)
      ? (raw.by_agent as HookAgentRow[]).map((r) => ({
          runtime_id: asText(r.runtime_id),
          name: String(r.name || "Unattributed"),
          n: asInt(r.n),
        }))
      : [],
    by_tool: Array.isArray(raw.by_tool)
      ? (raw.by_tool as HookToolRow[]).map((r) => ({
          tool: String(r.tool || "unknown"),
          n: asInt(r.n),
          failures: asInt(r.failures),
          repos: asInt(r.repos),
          last_at: asText(r.last_at),
        }))
      : [],
    by_repo: Array.isArray(raw.by_repo)
      ? (raw.by_repo as HookRepoRow[]).map((r) => ({
          repo: String(r.repo || "(unknown)"),
          n: asInt(r.n),
          sessions: asInt(r.sessions),
          tools: asInt(r.tools),
          last_at: asText(r.last_at),
        }))
      : [],
    by_session: Array.isArray(raw.by_session)
      ? (raw.by_session as HookSessionRow[]).map((r) => ({
          conversation_id: String(r.conversation_id || ""),
          repo: String(r.repo || "(unknown)"),
          n: asInt(r.n),
          last_at: asText(r.last_at),
          work_item_id: asText(r.work_item_id),
          work_item_short_id: asText(r.work_item_short_id),
          joined_work_item_id: asText(r.joined_work_item_id),
          joined_work_item_short_id: asText(r.joined_work_item_short_id),
        }))
      : [],
  };
}

export type HookSessionLog = {
  id: string;
  event_type: string | null;
  tool: string | null;
  model: string | null;
  source_repo_name: string | null;
  created_at: string | null;
};

export type HookSessionPayload = {
  ok: boolean;
  conversation_id: string;
  repo: string | null;
  event_count: number;
  first_at: string | null;
  last_at: string | null;
  work_item: {
    id: string;
    short_id: string | null;
    kind: string | null;
    ref: string | null;
    status: string | null;
  } | null;
  logs: HookSessionLog[];
};

export async function getAgentHookSession(
  sb: SupabaseClient,
  conversationId: string,
): Promise<HookSessionPayload> {
  const { data, error } = await sb.rpc("chytr_agent_session_get", {
    p_conversation_id: conversationId,
    p_owner_user_id: null,
    p_limit: 80,
  });
  if (error) throw new Error(error.message || "chytr_agent_session_get failed");

  const raw = (data ?? {}) as Record<string, unknown>;
  const wi = raw.work_item && typeof raw.work_item === "object"
    ? (raw.work_item as Record<string, unknown>)
    : null;
  return {
    ok: raw.ok !== false,
    conversation_id: asText(raw.conversation_id) || conversationId,
    repo: asText(raw.repo),
    event_count: asInt(raw.event_count),
    first_at: asText(raw.first_at),
    last_at: asText(raw.last_at),
    work_item: wi && asText(wi.id)
      ? {
          id: String(wi.id),
          short_id: asText(wi.short_id),
          kind: asText(wi.kind),
          ref: asText(wi.ref),
          status: asText(wi.status),
        }
      : null,
    logs: Array.isArray(raw.logs)
      ? (raw.logs as HookSessionLog[]).map((r) => ({
          id: String(r.id || ""),
          event_type: asText(r.event_type),
          tool: asText(r.tool),
          model: asText(r.model),
          source_repo_name: asText(r.source_repo_name),
          created_at: asText(r.created_at),
        }))
      : [],
  };
}

export function linkedPct(linked: number, total: number): string {
  if (!total) return "—";
  return `${Math.round((linked / total) * 100)}%`;
}

export function lastEventLabel(iso: string | null): string {
  if (!iso) return "none";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "none";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function shortSessionId(id: string): string {
  const t = id.trim();
  if (t.length <= 18) return t;
  return `${t.slice(0, 10)}…${t.slice(-4)}`;
}
