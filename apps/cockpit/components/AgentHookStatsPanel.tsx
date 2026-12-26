"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BarChartCard } from "@/components/charts/BarChartCard";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { apiGet, ApiRequestError } from "@/lib/api/client";
import {
  emptyHookStats,
  lastEventLabel,
  linkedPct,
  type HookStatsHours,
  type HookStatsPayload,
} from "@/lib/cockpitAgentHookStats";

const WINDOWS: Array<{ key: HookStatsHours; label: string }> = [
  { key: 24, label: "24h" },
  { key: 168, label: "7d" },
  { key: 720, label: "30d" },
];

function Tile({
  n,
  label,
  kind,
}: {
  n: string | number;
  label: string;
  kind?: "good" | "warn" | "crit";
}) {
  return (
    <div className="tile">
      <div className={`n ${kind || ""}`}>{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}

/**
 * Dash band: hook ingest health + tool-use stats (T#######).
 * Sessions open the shared agent_sessions drawer; linked work items
 * hop to the work_item drawer. No second surface.
 */
export function AgentHookStatsPanel() {
  const drawer = useEntityDrawerOptional();
  const [hours, setHours] = useState<HookStatsHours>(168);
  const [data, setData] = useState<HookStatsPayload>(emptyHookStats(168));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (h: HookStatsHours) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ data: HookStatsPayload }>(
        `/cockpit/api/agent-hook-stats?hours=${h}`,
      );
      setData(res.data || emptyHookStats(h));
    } catch (e) {
      const status = e instanceof ApiRequestError ? e.status : 0;
      setError(e instanceof Error ? e.message : String(e));
      if (status === 503) setData(emptyHookStats(h));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(hours);
  }, [hours, load]);

  const t = data.totals;
  const linked = linkedPct(t.linked_events, t.events);
  const last = lastEventLabel(t.last_event_at);
  const lastKind =
    !t.last_event_at ? "crit" : last.endsWith("d ago") ? "warn" : "good";

  return (
    <section className="dash-band" aria-label="Agent hooks">
      <div className="dash-band-head">
        <h2>Agent hooks</h2>
        <Link className="muted" href="/logs">
          Logs →
        </Link>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Repo hook ingest → Cockpit activity logs. Events by hook type and by
        agent.
        {loading ? " · loading…" : null}
      </p>

      <div className="view-toggle" role="tablist" aria-label="Hook lookback">
        {WINDOWS.map((w) => (
          <button
            key={w.key}
            type="button"
            role="tab"
            aria-selected={hours === w.key}
            className={hours === w.key ? "active" : undefined}
            onClick={() => setHours(w.key)}
          >
            {w.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="error" style={{ margin: "0.75rem 0" }}>
          {error}
        </div>
      ) : null}

      <div className="tiles">
        <Tile n={t.events} label={`Events (${hours === 24 ? "24h" : hours === 720 ? "30d" : "7d"})`} />
        <Tile n={t.sessions} label="Sessions" />
        <Tile
          n={linked}
          label="Linked to work item"
          kind={t.events && t.linked_events / t.events < 0.5 ? "warn" : "good"}
        />
        <Tile n={last} label="Last hook event" kind={lastKind} />
      </div>

      <div className="dash-split">
        <BarChartCard
          title="By hook type"
          labelKey="hook_type"
          series={[{ key: "n", label: "Events", color: "var(--accent)" }]}
          data={data.by_event_type.slice(0, 8).map((r) => ({
            hook_type: r.event_type,
            n: r.n,
          }))}
          empty="No hook events in this window."
          hrefFor={(r) => `/logs?tab=hooks&q=${encodeURIComponent(String(r.hook_type))}`}
        />
        <BarChartCard
          title="By agent"
          labelKey="name"
          series={[{ key: "n", label: "Events", color: "var(--accent)" }]}
          data={data.by_agent.slice(0, 8).map((r) => ({
            name: r.name,
            n: r.n,
            runtime_id: r.runtime_id,
          }))}
          empty="No agent events in this window."
          onOpen={(row) => {
            const id = typeof row.runtime_id === "string" ? row.runtime_id : "";
            if (id && drawer) {
              drawer.openEntity("agent_runtimes", id);
              return true;
            }
            return false;
          }}
          hrefFor={(r) => `/logs?tab=hooks&q=${encodeURIComponent(String(r.name))}`}
        />
      </div>
      <p className="muted" style={{ marginTop: "0.5rem" }}>
        Recent sessions live on <Link href="/logs">Logs →</Link>
      </p>
    </section>
  );
}
