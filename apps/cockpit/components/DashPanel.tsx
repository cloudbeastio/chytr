"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AgentHookStatsPanel } from "@/components/AgentHookStatsPanel";
import { CsuiteTalliesPanel } from "@/components/CsuiteTalliesPanel";
import { RuntimeHeatmapPanel } from "@/components/RuntimeHeatmapPanel";
import { DomainFilter } from "@/components/DomainFilter";
import { BarChartCard, StackedBarCard } from "@/components/charts/BarChartCard";
import { KpiTile } from "@/components/charts/KpiTile";
import { formatCents } from "@/lib/cockpitDash";
import { deskParam, getDashMetrics, type DashMetrics } from "@/lib/cockpitDashMetrics";
import type { Domain } from "@/lib/domain";
import { createClient } from "@/lib/supabase/client";

const DOMAIN_KEY = "cockpit.dash.domain";
const C = {
  accent: "var(--accent)",
  warn: "var(--warn)",
  crit: "var(--crit)",
  muted: "var(--muted)",
  blue: "#3987e5",
  violet: "#9085e9",
  /** Backlog fill: cool slate, distinct from the green accent and the muted axis gray. */
  slate: "#a9b8d0",
};

/** In-segment label ink (#0e1412). Contrast vs fills: accent 7.93, slate 9.27, crit 5.96, warn 8.48 (WCAG AA >= 4.5). */
const LABEL_ON_FILL = "#0e1412";

function readDomain(): "all" | Domain {
  try {
    const raw = localStorage.getItem(DOMAIN_KEY);
    if (raw) return raw;
  } catch {
    /* private mode */
  }
  return "all";
}

/** Build a list-page href with filters in the query string. */
function href(path: string, params: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

function shortDay(d: string): string {
  return d.slice(5);
}

/**
 * Glanceable business dashboard: KPI tiles + bar charts only. Every list lives on its
 * own filtered page and each tile/bar click-throughs there. All figures come from the
 * one aggregate RPC public.cockpit_dash_metrics, called with the session client (RLS).
 */
export function DashPanel() {
  const [domain, setDomain] = useState<"all" | Domain>("all");
  const [m, setM] = useState<DashMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setDomain(readDomain());
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(DOMAIN_KEY, domain);
    } catch {
      /* ignore */
    }
  }, [domain]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setM(await getDashMetrics(createClient(), domain === "all" ? null : domain, 14));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [domain]);

  useEffect(() => {
    void load();
  }, [load]);

  const k = m?.kpis;
  const pr = m?.pr_counts;

  return (
    <div className="dash-panel">
      <div className="dash-header">
        <div>
          <h1 style={{ margin: 0 }}>Dash</h1>
          <p className="muted" style={{ margin: "0.35rem 0 0" }}>
            How much, where, and trend{loading ? " · loading…" : null}
          </p>
        </div>
        <DomainFilter value={domain} onChange={setDomain} />
      </div>

      {error ? (
        <div className="error" style={{ marginBottom: "1rem" }}>
          {error}
        </div>
      ) : null}

      {m && k && pr ? (
        <>
          <section className="dash-band" aria-label="Approvals">
            <div className="dash-band-head">
              <h2>Approvals</h2>
              <Link className="muted" href="/approvals">
                Approvals →
              </Link>
            </div>
            <StackedBarCard
              title="Approvals by desk"
              labelKey="name"
              series={[
                { key: "approved", label: "Approved", color: C.accent, labelColor: LABEL_ON_FILL },
                { key: "backlog", label: "Backlog", color: C.slate, labelColor: LABEL_ON_FILL },
                { key: "rejected", label: "Rejected", color: C.crit, labelColor: LABEL_ON_FILL },
                { key: "open", label: "Open", color: C.warn, labelColor: LABEL_ON_FILL },
              ]}
              data={m.approvals_by_desk.map((r) => ({ ...r }))}
              empty="No approvals."
              hrefFor={(r, key) =>
                href("/approvals", {
                  desk: deskParam((r.project_id as string | null) ?? null),
                  status: key,
                })
              }
            />
          </section>

          <section className="dash-band" aria-label="Needs attention">
            <div className="dash-band-head">
              <h2>Needs attention</h2>
            </div>
            <div className="tiles">
              <KpiTile
                label="Overdue tasks"
                value={k.overdue.value}
                prev={k.overdue.prev}
                href={href("/tasks", { due: "overdue" })}
                kind={k.overdue.value ? "crit" : "good"}
                lowerIsBetter
              />
              <KpiTile
                label="Due next 14d"
                value={k.due_14d.value}
                prev={k.due_14d.prev}
                href={href("/tasks", { due: "due14" })}
                kind={k.due_14d.value ? "warn" : undefined}
                lowerIsBetter
              />
              <KpiTile
                label="No due date"
                value={k.no_due.value}
                prev={k.no_due.prev}
                href={href("/tasks", { due: "none" })}
                kind={k.no_due.value ? "warn" : "good"}
                lowerIsBetter
              />
              <KpiTile
                label="Stuck tasks"
                value={k.stuck.value}
                href={href("/tasks", { status: "stuck" })}
                kind={k.stuck.value ? "crit" : "good"}
              />
              <KpiTile
                label="In QA"
                value={k.in_qa?.value ?? 0}
                href={href("/tasks", { status: "qa" })}
              />
              <KpiTile
                label="In review"
                value={k.in_review.value}
                href={href("/tasks", { status: "review" })}
              />
              <KpiTile
                label="Stalled deals (14d)"
                value={k.stalled_deals.value}
                sub={formatCents(k.stalled_deals.amount_cents)}
                href={href("/sales", { stalled: "14d" })}
                kind={k.stalled_deals.value ? "warn" : "good"}
              />
              <KpiTile
                label="Done · open PRs"
                value={k.done_open_prs.value}
                href={href("/pull-requests", { task_status: "done", state: "open" })}
                kind={k.done_open_prs.value ? "warn" : "good"}
              />
            </div>
            <div style={{ marginTop: "1rem" }}>
              <StackedBarCard
                title="Overdue / due ≤14d / no due, by desk"
                labelKey="name"
                series={[
                  { key: "overdue", label: "Overdue", color: C.crit },
                  { key: "due_14d", label: "Due ≤14d", color: C.warn },
                  { key: "no_due", label: "No due", color: C.muted },
                ]}
                data={m.overdue_by_desk.map((r) => ({ ...r }))}
                empty="No open tasks overdue, due soon, or missing a due date."
                hrefFor={(r, key) =>
                  href("/tasks", {
                    project: (r.project_id as string | null) ?? null,
                    due: key === "overdue" ? "overdue" : key === "due_14d" ? "due14" : "none",
                  })
                }
              />
            </div>
          </section>

          <CsuiteTalliesPanel />
          <RuntimeHeatmapPanel />

          <section className="dash-band" aria-label="Delivery">
            <div className="dash-band-head">
              <h2>Delivery</h2>
              <Link className="muted" href="/work-items">
                Work items →
              </Link>
            </div>
            <div className="tiles">
              <KpiTile
                label="Tasks closed (14d)"
                value={k.tasks_closed.value}
                prev={k.tasks_closed.prev}
                href={href("/tasks", { status: "done" })}
              />
              <KpiTile
                label="PRs merged (14d)"
                value={k.prs_merged.value}
                prev={k.prs_merged.prev}
                href={href("/pull-requests", { state: "merged" })}
              />
              <KpiTile label="PR draft" value={pr.draft} href={href("/pull-requests", { state: "draft" })} />
              <KpiTile
                label="PR open"
                value={pr.open}
                href={href("/pull-requests", { state: "open" })}
                kind={pr.open ? "warn" : undefined}
              />
              <KpiTile label="PR closed" value={pr.closed} href={href("/pull-requests", { state: "closed" })} />
              <KpiTile label="PR merged" value={pr.merged} href={href("/pull-requests", { state: "merged" })} />
            </div>
            <div className="dash-split" style={{ marginTop: "1rem" }}>
              <BarChartCard
                title="Tasks closed per day (14d)"
                layout="vertical"
                labelKey="day"
                series={[{ key: "count", label: "Closed", color: C.accent }]}
                data={m.tasks_closed_daily.map((r) => ({ day: shortDay(r.day), count: r.count, iso: r.day }))}
                hrefFor={(r) => href("/tasks", { status: "done", closed_on: String(r.iso) })}
              />
              <BarChartCard
                title="PRs merged per week (8w)"
                layout="vertical"
                labelKey="week"
                series={[{ key: "count", label: "Merged", color: C.blue }]}
                data={m.prs_merged_weekly.map((r) => ({ week: shortDay(r.week), count: r.count, iso: r.week }))}
                hrefFor={(r) => href("/pull-requests", { state: "merged", week: String(r.iso) })}
              />
            </div>
            <div className="dash-split" style={{ marginTop: "1rem" }}>
              <StackedBarCard
                title="Open tasks by status, per desk"
                labelKey="name"
                series={[
                  { key: "backlog", label: "Backlog", color: C.muted },
                  { key: "todo", label: "Todo", color: C.blue },
                  { key: "doing", label: "Doing", color: C.accent },
                  { key: "qa", label: "QA", color: C.blue },
                  { key: "review", label: "Review", color: C.violet },
                  { key: "stuck", label: "Stuck", color: C.crit },
                ]}
                data={m.tasks_by_desk_status.map((r) => ({ ...r }))}
                empty="No open tasks."
                hrefFor={(r, key) =>
                  href("/tasks", { project: (r.project_id as string | null) ?? null, status: key })
                }
              />
              <StackedBarCard
                title="Work items per desk (open vs done)"
                labelKey="name"
                series={[
                  { key: "open", label: "Open", color: C.warn },
                  { key: "done", label: "Done", color: C.accent },
                ]}
                data={m.work_items_by_desk.map((r) => ({ ...r }))}
                empty="No work items."
                hrefFor={(r) => href("/work-items", { project: (r.project_id as string | null) ?? null })}
              />
            </div>
            <div style={{ marginTop: "1rem" }}>
              <BarChartCard
                title="Completed work items by agent (top 10)"
                labelKey="name"
                series={[{ key: "completed", label: "Completed", color: C.accent }]}
                data={m.agent_leaderboard.map((r) => ({ ...r }))}
                empty="No completed work items."
                hrefFor={(r) => `/settings/agents/${r.runtime_id}`}
              />
            </div>
          </section>

          <section className="dash-band" aria-label="Motions">
            <div className="dash-band-head">
              <h2>Motions & pipeline</h2>
              <Link className="muted" href="/campaigns">
                Campaigns →
              </Link>
            </div>
            <div className="tiles">
              <KpiTile label="Active internal campaigns" value={k.active_internal.value} href="/campaigns" />
              <KpiTile label="Active outbound campaigns" value={k.active_outbound.value} href="/campaigns" />
              <KpiTile label="Open projects" value={k.open_projects.value} href="/desks?view=list" />
            </div>
            <div className="dash-split" style={{ marginTop: "1rem" }}>
              <BarChartCard
                title="Deal funnel (count)"
                labelKey="stage"
                series={[{ key: "deal_count", label: "Deals", color: C.accent }]}
                data={m.deal_funnel.map((r) => ({ ...r }))}
                empty="No deals."
                hrefFor={() => "/sales"}
              />
              <BarChartCard
                title="Campaign members (top 8)"
                labelKey="name"
                series={[{ key: "members", label: "Members", color: C.blue }]}
                data={m.campaign_members.map((r) => ({ ...r }))}
                empty="No active campaigns."
                hrefFor={() => "/campaigns"}
              />
            </div>
          </section>

          <section className="dash-band" aria-label="CRM">
            <div className="dash-band-head">
              <h2>CRM (7d vs prior 7d)</h2>
            </div>
            <div className="tiles">
              <KpiTile label="New accounts" value={k.accounts_new.value} prev={k.accounts_new.prev} href="/accounts" />
              <KpiTile label="Updated accounts" value={k.accounts_updated.value} prev={k.accounts_updated.prev} href="/accounts" />
              <KpiTile label="New contacts" value={k.contacts_new.value} prev={k.contacts_new.prev} href="/contacts" />
              <KpiTile label="Updated contacts" value={k.contacts_updated.value} prev={k.contacts_updated.prev} href="/contacts" />
            </div>
            <div style={{ marginTop: "1rem" }}>
              <BarChartCard
                title="Accounts & contacts, new / updated per day (14d)"
                layout="vertical"
                labelKey="day"
                series={[
                  { key: "accounts_new", label: "Accounts new", color: C.accent },
                  { key: "accounts_updated", label: "Accounts updated", color: C.blue },
                  { key: "contacts_new", label: "Contacts new", color: C.warn },
                  { key: "contacts_updated", label: "Contacts updated", color: C.violet },
                ]}
                data={m.crm_daily.map((r) => ({ ...r, day: shortDay(r.day) }))}
                hrefFor={(_r, key) => (key.startsWith("accounts") ? "/accounts" : "/contacts")}
              />
            </div>
          </section>

          <AgentHookStatsPanel />
        </>
      ) : null}
    </div>
  );
}
