/**
 * Cockpit Dash aggregate — typed seam over public.cockpit_dash RPC.
 * Design: (internal design doc)
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  loadDoneTasksOpenPrs,
  type DashDoneOpenPrRow,
} from "@/lib/cockpitDashDoneOpenPrs";
import {
  applyDeskApprovals,
  dashApprovalsFailed,
  listApprovalsByDesk,
  type DeskApprovalGroup,
} from "@/lib/approvalsByDesk";
import {
  loadOpenTasksByAssignee,
  type DashOpenTasksByAssignee,
} from "@/lib/cockpitDashOpenTasksByAssignee";

export type { DashDoneOpenPrRow, DashOpenTasksByAssignee };

export type DashCountItems<T> = {
  count: number;
  items: T[];
};

export type DashTaskRow = {
  id: string;
  title: string;
  status: string;
  due_date: string | null;
  domain?: string | null;
  project_id?: string | null;
  project_name?: string | null;
};

export type DashNamedCount = {
  id: string;
  name: string;
  slug?: string | null;
  open_due?: number;
  email?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type DashStalledDeal = {
  id: string;
  name: string;
  stage: string | null;
  status: string | null;
  amount_cents: number | null;
  account_id: string | null;
  account_name: string | null;
  account_slug: string | null;
  last_activity_at: string | null;
};

export type DashPrCounts = {
  draft: number;
  open: number;
  closed: number;
  merged: number;
};

export type DashCampaignRow = {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  campaign_type: string;
  member_count: number;
  client_account_id?: string | null;
  client_account_name?: string | null;
};

export type DashFunnelStage = {
  stage: string;
  deal_count: number;
  amount_cents: number;
};

export type DashProjectRow = {
  id: string;
  name: string;
  status: string;
  classification: string | null;
  updated_at: string | null;
  client_account_id: string | null;
  client_account_name: string | null;
};

export type DashTasksByProject = {
  project_id: string;
  project_name: string;
  open_count: number;
  done_7d: number;
  done_14d: number;
};

export type DashWiByProject = {
  project_id: string;
  project_name: string;
  open_count: number;
  done_count: number;
};

export type DashLeaderboardRow = {
  runtime_id: string;
  runtime_name: string;
  runtime_kind: string;
  completed_wi: number;
  runtime_hours: number;
};

export type CockpitDashPayload = {
  generated_at?: string;
  domain?: string | null;
  needs_attention: {
    overdue_tasks: DashCountItems<DashTaskRow>;
    due_14d_tasks: DashCountItems<DashTaskRow>;
    /** Open tasks with due_date IS NULL (not done/cancelled/archived). */
    no_due_date_tasks: DashCountItems<DashTaskRow>;
    accounts_task_pressure: DashCountItems<DashNamedCount>;
    contacts_task_pressure: DashCountItems<DashNamedCount>;
    stalled_deals: DashCountItems<DashStalledDeal>;
    /** Done tasks still bound to an open (not merged/closed) PR. */
    done_tasks_open_prs: DashCountItems<DashDoneOpenPrRow>;
    /** Session-visible pending rows. Same total as Approvals by desk. */
    pending_approvals: number;
    prs: DashPrCounts;
  };
  /** Same groups the Approvals by desk card renders. */
  approvals_by_desk: DeskApprovalGroup[];
  /** Set when the shared pending query failed. The tile must not show 0. */
  approvals_query_error: string | null;
  motions: {
    campaigns_internal: DashCampaignRow[];
    campaigns_outbound: DashCampaignRow[];
    deal_funnel: DashFunnelStage[];
    open_projects: DashCountItems<DashProjectRow>;
  };
  delivery: {
    tasks_by_project: DashTasksByProject[];
    work_items_by_project: DashWiByProject[];
    open_tasks_by_assignee: DashCountItems<DashOpenTasksByAssignee>;
    agent_leaderboard: DashLeaderboardRow[];
    prs: DashPrCounts;
  };
  crm: {
    accounts_new_7d: DashCountItems<DashNamedCount>;
    accounts_updated_7d: DashCountItems<DashNamedCount>;
    contacts_new_7d: DashCountItems<DashNamedCount>;
    contacts_updated_7d: DashCountItems<DashNamedCount>;
  };
};

function emptyCount<T>(): DashCountItems<T> {
  return { count: 0, items: [] };
}

function emptyPr(): DashPrCounts {
  return { draft: 0, open: 0, closed: 0, merged: 0 };
}

/** Safe empty shell when RPC missing / errors mid-rollout. */
export function emptyDash(domain: string | null = null): CockpitDashPayload {
  return {
    domain,
    needs_attention: {
      overdue_tasks: emptyCount(),
      due_14d_tasks: emptyCount(),
      no_due_date_tasks: emptyCount(),
      accounts_task_pressure: emptyCount(),
      contacts_task_pressure: emptyCount(),
      stalled_deals: emptyCount(),
      done_tasks_open_prs: emptyCount(),
      pending_approvals: 0,
      prs: emptyPr(),
    },
    approvals_by_desk: [],
    approvals_query_error: null,
    motions: {
      campaigns_internal: [],
      campaigns_outbound: [],
      deal_funnel: [],
      open_projects: emptyCount(),
    },
    delivery: {
      tasks_by_project: [],
      work_items_by_project: [],
      open_tasks_by_assignee: emptyCount(),
      agent_leaderboard: [],
      prs: emptyPr(),
    },
    crm: {
      accounts_new_7d: emptyCount(),
      accounts_updated_7d: emptyCount(),
      contacts_new_7d: emptyCount(),
      contacts_updated_7d: emptyCount(),
    },
  };
}

async function loadVisiblePendingApprovals(
  sb: SupabaseClient,
  domain: string | null,
): Promise<number | null> {
  let q = sb
    .from("approvals")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending");
  if (domain && domain !== "all" && /^[A-Za-z0-9_-]+$/.test(domain)) {
    q = q.or(
      `metadata->>domain.is.null,metadata->>domain.eq.,metadata->>domain.eq.${domain}`,
    );
  }
  const { count, error } = await q;
  if (error) return null; // keep the RPC figure rather than break the dash
  return count ?? 0;
}

export async function getCockpitDash(
  sb: SupabaseClient,
  domain: string | null = null,
  ownerUserId?: string | null,
): Promise<CockpitDashPayload> {
  const { data, error } = await sb.rpc("cockpit_dash", {
    p_domain: domain && domain !== "all" ? domain : null,
    p_owner_user_id: null,
  });
  if (error) throw new Error(error.message || "cockpit_dash failed");

  const base = emptyDash(domain);
  const raw = (data ?? {}) as Partial<CockpitDashPayload>;
  const payload: CockpitDashPayload = {
    ...base,
    ...raw,
    needs_attention: {
      ...base.needs_attention,
      ...(raw.needs_attention ?? {}),
      done_tasks_open_prs:
        raw.needs_attention?.done_tasks_open_prs ?? emptyCount(),
    },
    motions: { ...base.motions, ...(raw.motions ?? {}) },
    delivery: {
      ...base.delivery,
      ...(raw.delivery ?? {}),
      open_tasks_by_assignee:
        raw.delivery?.open_tasks_by_assignee ?? emptyCount(),
    },
    crm: { ...base.crm, ...(raw.crm ?? {}) },
    approvals_by_desk: [],
    approvals_query_error: null,
  };

  const extras: Promise<void>[] = [
    // cockpit_dash is SECURITY DEFINER, so its pending_approvals counts rows
    // the member can't see. Re-count through the session client (RLS) so the
    // tile matches /approvals (T#######).
    loadVisiblePendingApprovals(sb, domain).then((n) => {
      if (n != null) payload.needs_attention.pending_approvals = n;
    }),
    loadOpenTasksByAssignee(sb, { domain }).then((rows) => {
      payload.delivery.open_tasks_by_assignee = rows;
    }),
  ];
  if (ownerUserId) {
    extras.push(
      loadDoneTasksOpenPrs(sb, { ownerUserId, domain }).then((rows) => {
        payload.needs_attention.done_tasks_open_prs = rows;
      }),
    );
  }
  await Promise.all(extras);

  try {
    const groups = await listApprovalsByDesk(sb);
    return { ...applyDeskApprovals(payload, groups), approvals_query_error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[cockpitDash] shared pending approvals query failed", message);
    return dashApprovalsFailed(payload, message);
  }
}

export function formatCents(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const dollars = cents / 100;
  if (dollars >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(1)}M`;
  if (dollars >= 1_000) return `$${(dollars / 1_000).toFixed(0)}K`;
  return `$${dollars.toFixed(0)}`;
}
