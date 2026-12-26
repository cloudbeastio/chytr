"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, ApiRequestError } from "@/lib/api/client";
import { tickSummary, type HeartbeatTick } from "@/lib/cbmainOps";
import {
  emptyHookStats,
  lastEventLabel,
  sessionWorkItemId,
  sessionWorkItemShortId,
  shortSessionId,
  type HookStatsPayload,
} from "@/lib/cockpitAgentHookStats";
import { shortIdLabel } from "@/lib/shortId";
import { statusChipClass, timeAgo, type WorkItem } from "@/lib/workItems";

const TICK_KINDS = ["all", "tick", "manual", "bootstrap", "dispatch"] as const;
const RUN_STATUSES = [
  "all",
  "running",
  "claimed",
  "pending",
  "done",
  "failed",
  "timed_out",
  "skipped",
] as const;

const HOOK_TOOL_COLS = [
  { key: "tool", label: "Tool" },
  { key: "n", label: "Calls" },
  { key: "fail", label: "Fails" },
  { key: "repos", label: "Repos" },
  { key: "last", label: "Last" },
];

const HOOK_REPO_COLS = [
  { key: "repo", label: "Repo" },
  { key: "n", label: "Events" },
  { key: "sessions", label: "Sessions" },
  { key: "tools", label: "Tools" },
  { key: "last", label: "Last" },
];

const HOOK_SESSION_COLS = [
  { key: "session", label: "Session" },
  { key: "repo", label: "Repo" },
  { key: "n", label: "Events" },
  { key: "wi", label: "Work item" },
  { key: "last", label: "Last" },
  { key: "actions", label: "" },
];

const TICK_COLS = [
  { key: "when", label: "When" },
  { key: "kind", label: "Kind" },
  { key: "summary", label: "Summary" },
  { key: "orch", label: "Orchestrator" },
  { key: "dispatch", label: "Dispatch" },
  { key: "actions", label: "" },
];

const INGEST_TOKEN_COLS = [
  { key: "name", label: "Ingest token" },
  { key: "n", label: "Events (7d)" },
  { key: "last", label: "Last" },
];

const INGEST_RECENT_COLS = [
  { key: "when", label: "When" },
  { key: "event", label: "Event" },
  { key: "tool", label: "Tool" },
  { key: "token", label: "Token" },
  { key: "repo", label: "Repo" },
];

type IngestOverview = {
  by_token: { token_id: string | null; name: string; n: number; last_at: string | null }[];
  recent: {
    created_at: string;
    event_type: string;
    tool: string | null;
    token_name: string | null;
    repo: string | null;
  }[];
};

const RUN_COLS = [
  { key: "status", label: "Status" },
  { key: "name", label: "Kind / Ref" },
  { key: "agent", label: "Agent" },
  { key: "updated", label: "Updated" },
  { key: "actions", label: "" },
];

type LogsPayload = {
  ticks?: HeartbeatTick[];
  runs?: WorkItem[];
};

export function LogsPanel() {
  const drawer = useEntityDrawerOptional();
  const [ticks, setTicks] = useState<HeartbeatTick[]>([]);
  const [runs, setRuns] = useState<WorkItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"ticks" | "runs" | "hooks">("ticks");
  const [hooks, setHooks] = useState<HookStatsPayload>(emptyHookStats(168));
  const [ingest, setIngest] = useState<IngestOverview>({ by_token: [], recent: [] });
  const [hookError, setHookError] = useState<string | null>(null);
  const [tickKind, setTickKind] = useState<(typeof TICK_KINDS)[number]>("all");
  const [runStatus, setRunStatus] = useState<(typeof RUN_STATUSES)[number]>("all");

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiGet<{ logs: LogsPayload }>("/cockpit/api/logs");
      setTicks(res.logs?.ticks || []);
      setRuns(res.logs?.runs || []);
      try {
        const hookRes = await apiGet<{ data: HookStatsPayload }>(
          "/cockpit/api/agent-hook-stats?hours=168",
        );
        setHooks(hookRes.data || emptyHookStats(168));
        setHookError(null);
        try {
          const ing = await apiGet<{ data: IngestOverview }>("/cockpit/api/agent-ingest-overview");
          setIngest(ing.data || { by_token: [], recent: [] });
        } catch {
          /* overview is additive; hook stats above remain authoritative */
        }
      } catch (he) {
        setHookError(he instanceof Error ? he.message : String(he));
        if (!(he instanceof ApiRequestError && he.status === 503)) {
          /* keep last payload */
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const tabParam = sp.get("tab");
    if (tabParam === "ticks" || tabParam === "runs" || tabParam === "hooks") {
      setTab(tabParam);
    }
    const qParam = sp.get("q");
    if (qParam) setQ(qParam);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const needle = q.trim().toLowerCase();

  const shownTicks = useMemo(() => {
    return ticks.filter((t) => {
      if (tickKind !== "all" && (t.kind || "") !== tickKind) return false;
      if (!needle) return true;
      const hay = [
        t.kind,
        t.orchestrator_runtime,
        tickSummary(t),
        JSON.stringify(t.payload || {}),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [ticks, tickKind, needle]);

  const shownRuns = useMemo(() => {
    return runs.filter((r) => {
      if (runStatus !== "all" && r.status !== runStatus) return false;
      if (!needle) return true;
      const hay = [r.kind, r.ref, r.status, r.claimed_by, r.error, r.short_id]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [runs, runStatus, needle]);

  const shownTools = useMemo(() => {
    return hooks.by_tool.filter((r) =>
      !needle ? true : r.tool.toLowerCase().includes(needle),
    );
  }, [hooks.by_tool, needle]);

  const shownHookRepos = useMemo(() => {
    return hooks.by_repo.filter((r) =>
      !needle ? true : r.repo.toLowerCase().includes(needle),
    );
  }, [hooks.by_repo, needle]);

  const shownHookSessions = useMemo(() => {
    return hooks.by_session.filter((r) => {
      if (!needle) return true;
      const hay = [
        r.conversation_id,
        r.repo,
        r.work_item_short_id,
        r.joined_work_item_short_id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [hooks.by_session, needle]);

  function openSession(id: string) {
    drawer?.openEntity("agent_sessions", id);
  }

  function openTick(t: HeartbeatTick) {
    drawer?.openEntity("heartbeat_ticks", String(t.id || t.tick_at || ""));
  }

  function openRun(r: WorkItem) {
    drawer?.openEntity("work_items", r.id);
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Logs</h1>
          <p>
            Heartbeat ticks, recent agent runs, and hook tool-use. Live system
            queues stay on <Link href="/queue">Queues</Link>. Full work-item
            ledger: <Link href="/work-items">Work Items</Link>.
          </p>
        </div>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}>
          {busy ? "Loading…" : "Refresh"}
        </button>
      </div>

      {error ? <div className="error">{error}</div> : null}

      <section className="settings-card jobs-filters">
        <div className="jobs-filter-row">
          <div className="form-field jobs-search">
            <label htmlFor="lg-q">Search</label>
            <input
              id="lg-q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={
                tab === "ticks"
                  ? "tick kind, skip reason, orchestrator…"
                  : tab === "hooks"
                    ? "tool, repo, session…"
                    : "job ref, agent, status…"
              }
            />
          </div>
        </div>
        <div className="view-toggle" role="tablist" aria-label="Log type">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ticks"}
            className={tab === "ticks" ? "active" : undefined}
            onClick={() => setTab("ticks")}
          >
            Heartbeat ticks
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "runs"}
            className={tab === "runs" ? "active" : undefined}
            onClick={() => setTab("runs")}
          >
            Recent runs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "hooks"}
            className={tab === "hooks" ? "active" : undefined}
            onClick={() => setTab("hooks")}
          >
            Hook tools
          </button>
        </div>
      </section>

      {tab === "ticks" && (
      <section className="settings-card">
        <p className="settings-hint">
          Last {ticks.length} rows from <code className="mono">ops.heartbeat_runs</code>.
        </p>
        <div className="jobs-chips" role="list" style={{ marginBottom: 12 }}>
          {TICK_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="listitem"
              className={`chip knowledge-chip ${tickKind === k ? "chip-ok" : ""}`}
              onClick={() => setTickKind(k)}
            >
              {k}
              {k === "all" ? ` (${ticks.length})` : ""}
            </button>
          ))}
        </div>
        <DataTable columns={TICK_COLS} empty={busy ? "Loading…" : "No ticks match."}>
          {shownTicks.length === 0
            ? null
            : shownTicks.map((t) => {
                const p = (t.payload || {}) as Record<string, unknown>;
                return (
                  <tr
                    key={t.id || `${t.tick_at}-${t.kind}`}
                    className="row-clickable"
                    onClick={() => openTick(t)}
                  >
                    <td>
                      {t.tick_at || t.created_at
                        ? new Date(String(t.tick_at || t.created_at)).toLocaleString()
                        : "—"}
                    </td>
                    <td>
                      <NameButton onOpen={() => openTick(t)}>
                        {t.kind || "tick"}
                      </NameButton>
                    </td>
                    <td>{tickSummary(t)}</td>
                    <td className="mono">{t.orchestrator_runtime || "—"}</td>
                    <td className="settings-hint">
                      {p.mode ? <span className="chip">{String(p.mode)}</span> : null}{" "}
                      {p.skipped_reason ? `skip ${String(p.skipped_reason)}` : ""}
                    </td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Open"
                        onPrimary={() => openTick(t)}
                      />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
      </section>
      )}

      {tab === "runs" && (
      <section className="settings-card">
        <p className="settings-hint">
          Latest work items (same rows as Work Items). Open a row for the session.
        </p>
        <div className="jobs-chips" role="list" style={{ marginBottom: 12 }}>
          {RUN_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              role="listitem"
              className={`chip knowledge-chip ${runStatus === s ? "chip-ok" : ""}`}
              onClick={() => setRunStatus(s)}
            >
              {s}
              {s === "all" ? ` (${runs.length})` : ""}
            </button>
          ))}
        </div>
        <DataTable columns={RUN_COLS} empty={busy ? "Loading…" : "No runs match."}>
          {shownRuns.length === 0
            ? null
            : shownRuns.map((r) => (
                <tr
                  key={r.id}
                  className="row-clickable"
                  onClick={() => openRun(r)}
                >
                  <td>
                    <span className={`chip ${statusChipClass(r.status)}`}>
                      {r.status}
                    </span>
                  </td>
                  <td>
                    {shortIdLabel(r.short_id) ? (
                      <span className="mono" style={{ opacity: 0.7, marginRight: 6 }}>
                        {shortIdLabel(r.short_id)}
                      </span>
                    ) : null}
                    <NameButton onOpen={() => openRun(r)} title={r.ref || r.kind}>
                      {r.kind || r.ref || r.id}
                    </NameButton>
                    {r.ref ? (
                      <div className="mono" style={{ opacity: 0.7, fontSize: "0.85em" }}>
                        {r.ref}
                      </div>
                    ) : null}
                  </td>
                  <td>{r.claimed_by || "—"}</td>
                  <td>{timeAgo(r.updated_at)}</td>
                  <td className="td-actions">
                    <RowActions
                      primaryLabel="Open"
                      onPrimary={() => openRun(r)}
                    />
                  </td>
                </tr>
              ))}
        </DataTable>
      </section>
      )}

      {tab === "hooks" && (
      <section className="settings-card">
        <p className="settings-hint">
          Last 7d from <code className="mono">ops.chytr_agent_logs</code>
          {hooks.totals.last_event_at
            ? ` · last event ${lastEventLabel(hooks.totals.last_event_at)}`
            : ""}
          . Session name opens the hook-session drawer.
        </p>
        {hookError ? <div className="error">{hookError}</div> : null}
        <h3>Ingest tokens (agent_logs:write PATs)</h3>
        <DataTable columns={INGEST_TOKEN_COLS} empty={busy ? "Loading…" : "No ingested events yet."}>
          {ingest.by_token.map((r) => (
            <tr key={r.token_id ?? r.name}>
              <td className="mono">{r.name}</td>
              <td>{r.n}</td>
              <td>{lastEventLabel(r.last_at)}</td>
            </tr>
          ))}
        </DataTable>
        <h3 style={{ marginTop: 20 }}>Recent events</h3>
        <DataTable columns={INGEST_RECENT_COLS} empty={busy ? "Loading…" : "No recent events."}>
          {ingest.recent.map((r, i) => (
            <tr key={`${r.created_at}-${i}`}>
              <td>{lastEventLabel(r.created_at)}</td>
              <td className="mono">{r.event_type}</td>
              <td className="mono">{r.tool || "—"}</td>
              <td className="mono">{r.token_name || "—"}</td>
              <td className="mono">{r.repo || "—"}</td>
            </tr>
          ))}
        </DataTable>
        <h3 style={{ marginTop: 20 }}>Tools</h3>
        <DataTable columns={HOOK_TOOL_COLS} empty={busy ? "Loading…" : "No tool events."}>
          {shownTools.length === 0
            ? null
            : shownTools.map((r) => (
                <tr key={r.tool}>
                  <td className="mono">{r.tool}</td>
                  <td>{r.n}</td>
                  <td>{r.failures || "—"}</td>
                  <td>{r.repos}</td>
                  <td>{lastEventLabel(r.last_at)}</td>
                </tr>
              ))}
        </DataTable>
        <h3 style={{ marginTop: 20 }}>Repos</h3>
        <DataTable columns={HOOK_REPO_COLS} empty={busy ? "Loading…" : "No repos."}>
          {shownHookRepos.length === 0
            ? null
            : shownHookRepos.map((r) => (
                <tr key={r.repo}>
                  <td className="mono">{r.repo}</td>
                  <td>{r.n}</td>
                  <td>{r.sessions}</td>
                  <td>{r.tools}</td>
                  <td>{lastEventLabel(r.last_at)}</td>
                </tr>
              ))}
        </DataTable>
        <h3 style={{ marginTop: 20 }}>Sessions</h3>
        <DataTable columns={HOOK_SESSION_COLS} empty={busy ? "Loading…" : "No sessions."}>
          {shownHookSessions.length === 0
            ? null
            : shownHookSessions.map((r) => {
                const wi = sessionWorkItemId(r);
                const short = sessionWorkItemShortId(r);
                return (
                  <tr
                    key={`${r.conversation_id}:${r.repo}`}
                    className="row-clickable"
                    onClick={() => openSession(r.conversation_id)}
                  >
                    <td>
                      <NameButton
                        onOpen={() => openSession(r.conversation_id)}
                        title={r.conversation_id}
                      >
                        {shortSessionId(r.conversation_id)}
                      </NameButton>
                    </td>
                    <td className="mono">{r.repo}</td>
                    <td>{r.n}</td>
                    <td>
                      {wi ? (
                        <button
                          type="button"
                          className="linkish"
                          onClick={(e) => {
                            e.stopPropagation();
                            drawer?.openEntity("work_items", wi);
                          }}
                        >
                          {short || "open"}
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{lastEventLabel(r.last_at)}</td>
                    <td className="td-actions">
                      <RowActions
                        primaryLabel="Open"
                        onPrimary={() => openSession(r.conversation_id)}
                      />
                    </td>
                  </tr>
                );
              })}
        </DataTable>
      </section>
      )}
    </>
  );
}
