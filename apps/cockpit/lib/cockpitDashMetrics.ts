/**
 * Typed seam over public.cockpit_dash_metrics (T#######) — counts + series only.
 * Called from the browser with the session supabase-js client, so RLS applies.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type Kpi = { value: number; prev?: number | null; amount_cents?: number };
export type DeskRow = { project_id: string | null; name: string };

export type DashMetrics = {
  generated_at?: string;
  domain: string | null;
  days: number;
  kpis: Record<
    | "open_approvals" | "overdue" | "due_14d" | "no_due" | "stuck" | "in_qa" | "in_review"
    | "tasks_closed" | "stalled_deals" | "done_open_prs" | "prs_merged"
    | "active_internal" | "active_outbound" | "open_projects"
    | "accounts_new" | "accounts_updated" | "contacts_new" | "contacts_updated",
    Kpi
  >;
  pr_counts: { draft: number; open: number; closed: number; merged: number };
  approvals_by_desk: Array<
    DeskRow & { approved: number; backlog: number; rejected: number; open: number }
  >;
  overdue_by_desk: Array<DeskRow & { overdue: number; due_14d: number; no_due: number }>;
  tasks_by_desk_status: Array<
    DeskRow & { backlog: number; todo: number; doing: number; qa?: number; review: number; stuck: number }
  >;
  deal_funnel: Array<{ stage: string; deal_count: number; amount_cents: number }>;
  campaign_members: Array<{ id: string; name: string; members: number }>;
  work_items_by_desk: Array<DeskRow & { open: number; done: number }>;
  tasks_closed_daily: Array<{ day: string; count: number }>;
  prs_merged_weekly: Array<{ week: string; count: number }>;
  agent_leaderboard: Array<{ runtime_id: string; name: string; completed: number }>;
  crm_daily: Array<{
    day: string; accounts_new: number; accounts_updated: number;
    contacts_new: number; contacts_updated: number;
  }>;
};

export async function getDashMetrics(
  sb: SupabaseClient,
  domain: string | null,
  days = 14,
): Promise<DashMetrics> {
  const { data, error } = await sb.rpc("cockpit_dash_metrics", {
    p_domain: domain && domain !== "all" ? domain : null,
    p_days: days,
  });
  if (error) throw new Error(error.message || "cockpit_dash_metrics failed");
  return data as DashMetrics;
}

/** Desk id used in URLs; "none" for rows with no desk. */
export const deskParam = (id: string | null): string => id ?? "none";
