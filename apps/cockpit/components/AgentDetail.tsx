"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { apiGet, apiSend } from "@/lib/api/client";
import { healthChipClass, healthLabel } from "@/lib/agentDetail";
import type { AgentActivityRow } from "@/app/cockpit/api/runtimes/[id]/sessions/route";

type RuntimeHead = {
  id: string;
  name: string;
  runtime: string;
  enabled: boolean;
};

type SessionsPayload = {
  ok: true;
  runtime: RuntimeHead;
  rows: AgentActivityRow[];
  desk?: { id: string; name: string } | null;
};

/** GET /cockpit/api/runtimes/[id]/summary (T#######). */
type SummaryPayload = {
  ok: true;
  runtime: {
    id: string;
    name: string;
    runtime: string;
    runtime_label: string;
    enabled: boolean;
    has_token: boolean | null;
    endpoint_host: string | null;
    created_at: string | null;
    updated_at: string | null;
  };
  desk: { id: string; name: string } | null;
  projects: { id: string; name: string; status: string | null }[];
  routines: {
    name: string;
    role: "primary" | "alternate";
    enabled: boolean;
    schedule_cron: string | null;
    trigger_mode: string | null;
    project_name: string | null;
    last_run_status: string | null;
    last_run_at: string | null;
  }[];
  routines_hidden: boolean;
  work_items: {
    id: string;
    short_id: string | null;
    kind: string;
    status: string;
    session_url: string | null;
    branch: string | null;
    source_kind: string | null;
    source_ref: string | null;
    updated_at: string | null;
  }[];
  health: {
    verdict: string;
    derived: {
      since_hours: number;
      total: number;
      ok: number;
      failed: number;
      auth_failures: number;
      last_ok_at: string | null;
      last_failure_at: string | null;
      last_failure: string | null;
    };
    dispatch: Record<string, unknown> | null;
    token: Record<string, unknown> | null;
  };
};

const RELATED_PREVIEW = 8;

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * One group of the Related section: header with count, then rows.
 *
 * T####### — the routines / desk / projects / tasks / work-items groups this
 * once rendered are now served by the shared `RelatedPanel` off the relation
 * registry, which also adds the groups #2724 lacked (approvals raised,
 * comments authored, verifier/reviewer tasks). What is left here is
 * **Sessions**, which is not a registry edge: it is assembled from
 * `ops.cursor_cloud_sessions` + `work_items.session_url` by
 * `/cockpit/api/runtimes/[id]/sessions`, and its rows are not records with
 * their own drawer.
 */
function RelatedGroup({
  title,
  count,
  empty,
  children,
  testId,
}: {
  title: string;
  count: number;
  empty: string;
  children?: ReactNode;
  testId: string;
}) {
  return (
    <div className="agent-related-group" data-testid={testId}>
      <div className="related-list-head">
        <h3>
          {title} <span className="muted small">({count})</span>
        </h3>
      </div>
      {count === 0 ? (
        <p className="muted small related-list-empty">{empty}</p>
      ) : (
        <ul className="related-list">{children}</ul>
      )}
    </div>
  );
}

function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "—";
  const secs = Math.round((Date.now() - then) / 1000);
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/**
 * One agent runtime: instant-task form, then recent tasks/sessions newest-first
 * (chat-history shape) with a jump-in link the moment the agent checks in.
 *
 * Instant task is one write:
 *   task_create_run → INSERT status=todo on the runtime desk
 *     → spawn work item + trg_tasks_dispatch_on_todo
 * the operator click is the human gate. MCP task_create stays backlog.
 */
export function AgentDetail({ runtimeId }: { runtimeId: string }) {
  const [runtime, setRuntime] = useState<RuntimeHead | null>(null);
  const [rows, setRows] = useState<AgentActivityRow[]>([]);
  const [desk, setDesk] = useState<{ id: string; name: string } | null>(null);
  const [summary, setSummary] = useState<SummaryPayload | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const drawer = useEntityDrawerOptional();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<SessionsPayload>(
        `/cockpit/api/runtimes/${runtimeId}/sessions`,
      );
      setRuntime(data.runtime);
      setRows(data.rows);
      setDesk(data.desk ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [runtimeId]);

  const loadSummary = useCallback(async () => {
    try {
      const data = await apiGet<SummaryPayload>(
        `/cockpit/api/runtimes/${runtimeId}/summary`,
      );
      setSummary(data);
      setSummaryError(null);
    } catch (e) {
      // Additive: the header + feed still render from /sessions.
      setSummaryError(e instanceof Error ? e.message : String(e));
    }
  }, [runtimeId]);

  useEffect(() => {
    void load();
    void loadSummary();
  }, [load, loadSummary]);

  // A freshly-fired run has no session_url until the agent checks in, so poll
  // while anything is still live or unreported. Stops when nothing is pending.
  const awaitingCheckIn = rows.some(
    (r) => r.live || (r.task_status === "todo" && !r.session_url),
  );
  useEffect(() => {
    if (!awaitingCheckIn) return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [awaitingCheckIn, load]);

  async function startRun() {
    const t = title.trim();
    if (!t) return;
    setStarting(true);
    setNotice(null);
    try {
      await apiSend<{ ok: true; task: { id: string; status: string } }>(
        `/cockpit/api/runtimes/${runtimeId}/instant-task`,
        "POST",
        {
          title: t,
          description: description.trim() || undefined,
        },
      );
      setTitle("");
      setDescription("");
      setFormOpen(false);
      setNotice(
        "Instant task is todo — session link appears here when the agent checks in.",
      );
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  }

  if (loading) return <div className="empty">Loading…</div>;
  if (error) return <div className="error">{error}</div>;

  const rt = summary?.runtime;
  const health = summary?.health;
  const deskShown = summary?.desk ?? desk;
  const sessionRows = rows.filter((r) => r.session_url || r.kind === "failed_wake");
  const dispatchTotal = num(health?.dispatch?.total) ?? health?.derived.total ?? 0;
  const dispatchFailed = num(health?.dispatch?.failed) ?? health?.derived.failed ?? 0;

  function open(table: string, id: string) {
    drawer?.openEntity(table, id);
  }

  return (
    <div className="agent-detail" data-testid="agent-detail">
      <div className="panel-head">
        <div>
          <p className="muted small" style={{ margin: 0 }}>
            Agent
          </p>
          <h1>{runtime?.name ?? "Agent"}</h1>
          <div className="agent-detail-chips">
            <span className="chip chip-off" data-testid="agent-type">
              {rt?.runtime_label ?? runtime?.runtime}
            </span>
            <span
              className={`chip ${runtime?.enabled === false ? "chip-crit" : "chip-ok"}`}
              data-testid="agent-enabled"
            >
              {runtime?.enabled === false ? "disabled" : "enabled"}
            </span>
            {health ? (
              <span
                className={`chip ${healthChipClass(health.verdict)}`}
                data-testid="agent-health-chip"
              >
                {healthLabel(health.verdict)}
              </span>
            ) : null}
            {deskShown ? (
              <button
                type="button"
                className="chip chip-off agent-chip-link"
                onClick={() => open("projects", deskShown.id)}
              >
                desk: {deskShown.name}
              </button>
            ) : null}
          </div>
        </div>
        <div className="agent-detail-actions">
          <button
            type="button"
            className="btn primary"
            onClick={() => setFormOpen((v) => !v)}
            disabled={runtime?.enabled === false}
          >
            {formOpen ? "Cancel" : "Instant task"}
          </button>
          <Link href="/settings/agents" className="btn" data-testid="agent-manage">
            Manage agents…
          </Link>
        </div>
      </div>

      {runtime?.enabled === false ? (
        <div className="empty">
          This runtime is disabled, so a run would never be picked up. Enable it in
          Settings → Agents first.
        </div>
      ) : null}

      {formOpen ? (
        <div className="card agent-run-form">
          <label>
            <span>What should it do?</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short title — this becomes the todo"
              autoFocus
            />
          </label>
          <label>
            <span>Details (the agent reads this as its full handoff)</span>
            <textarea
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Everything the agent needs. Be specific — it cannot ask you follow-ups."
            />
          </label>
          <p className="muted small">
            Saves as <code>todo</code> on{" "}
            {deskShown ? (
              <EntityRef table="projects" id={deskShown.id} label={deskShown.name} />
            ) : (
              "this agent's desk"
            )}
            .
          </p>
          <button
            type="button"
            className="btn primary"
            onClick={() => void startRun()}
            disabled={starting || !title.trim()}
          >
            {starting ? "Saving…" : "Create todo"}
          </button>
        </div>
      ) : null}

      {notice ? <div className="notice">{notice}</div> : null}

      <h2 className="section-head">Details</h2>
      {summaryError ? (
        <div className="notice">Details unavailable: {summaryError}</div>
      ) : null}
      <dl className="agent-detail-dl" data-testid="agent-details">
        <dt>Type</dt>
        <dd>
          {rt?.runtime_label ?? runtime?.runtime ?? "—"}{" "}
          {runtime?.runtime ? <code className="muted small">{runtime.runtime}</code> : null}
        </dd>
        <dt>Status</dt>
        <dd>{runtime?.enabled === false ? "Disabled — will not be dispatched" : "Enabled"}</dd>
        <dt>Desk</dt>
        <dd>
          {deskShown ? (
            <EntityRef table="projects" id={deskShown.id} label={deskShown.name} />
          ) : (
            "—"
          )}
        </dd>
        <dt>Endpoint</dt>
        <dd>{rt?.endpoint_host ?? "—"}</dd>
        <dt>Token on file</dt>
        <dd>{rt?.has_token == null ? "—" : rt.has_token ? "yes" : "no"}</dd>
        <dt>Created</dt>
        <dd>{fmtDate(rt?.created_at)}</dd>
        <dt>Updated</dt>
        <dd>{fmtDate(rt?.updated_at)}</dd>
        <dt>Runtime id</dt>
        <dd>
          <code className="small">{runtimeId}</code>
        </dd>
      </dl>

      <h2 className="section-head">Health</h2>
      {health ? (
        <dl className="agent-detail-dl" data-testid="agent-health">
          <dt>Verdict</dt>
          <dd>
            <span className={`chip ${healthChipClass(health.verdict)}`}>
              {healthLabel(health.verdict)}
            </span>
            {health.token ? null : (
              <span className="muted small"> (from the dispatch ledger)</span>
            )}
          </dd>
          <dt>Dispatches, 24h</dt>
          <dd>
            {dispatchTotal} total · {dispatchTotal - dispatchFailed} ok · {dispatchFailed} failed
          </dd>
          <dt>Last ok</dt>
          <dd>
            {timeAgo(
              (typeof health.dispatch?.last_ok_at === "string"
                ? (health.dispatch.last_ok_at as string)
                : null) ?? health.derived.last_ok_at,
            )}
          </dd>
          <dt>Last failure</dt>
          <dd>
            {health.derived.last_failure_at || health.dispatch?.last_failure_at ? (
              <>
                {timeAgo(
                  (typeof health.dispatch?.last_failure_at === "string"
                    ? (health.dispatch.last_failure_at as string)
                    : null) ?? health.derived.last_failure_at,
                )}
                {health.derived.last_failure ? (
                  <span className="error-inline"> · {health.derived.last_failure}</span>
                ) : null}
              </>
            ) : (
              "none"
            )}
          </dd>
          {num(health.token?.auth_failures_since_last_ok) ? (
            <>
              <dt>Auth failures</dt>
              <dd>
                {num(health.token?.auth_failures_since_last_ok)} since last ok — the routine
                token needs rotating (only a person can do this).
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p className="muted small">{summaryError ? "—" : "Loading…"}</p>
      )}

      <h2 className="section-head">Related</h2>
      <div className="agent-related" data-testid="agent-related">
        {/*
          Registry-served groups (T#######): routines (primary/alt), desks it
          defaults for, tasks it is assignee/verifier/reviewer on, work items,
          PRs via those work items, approvals it raised, skills via its desk,
          and comments it authored. One declaration per edge, read from both
          ends — so this no longer has to be maintained alongside
          `/cockpit/api/runtimes/[id]/summary`.
        */}
        <RelatedPanel table="agent_runtimes" id={runtimeId} />

        <RelatedGroup
          testId="agent-related-sessions"
          title="Sessions"
          count={sessionRows.length}
          empty="No sessions recorded yet."
        >
          {sessionRows.slice(0, RELATED_PREVIEW).map((r) => (
            <li key={r.key}>
              <div className="related-list-row inert">
                <span className="related-list-name">
                  {/* The session is not itself a record, but whatever it ran
                      — a task, or a routine occurrence — is. */}
                  {r.task_id ? (
                    <EntityRef
                      table="tasks"
                      id={r.task_id}
                      label={r.task_title ?? "task"}
                      noGlyph
                    />
                  ) : r.job_name ? (
                    <EntityRef
                      table="ops_jobs"
                      id={r.job_name}
                      label={r.task_title ?? r.job_name}
                      noGlyph
                    />
                  ) : (
                    (r.task_title ?? "session")
                  )}
                  <span className="muted small">{timeAgo(r.at)}</span>
                </span>
                {runtime?.runtime === "cursor_cloud" && r.cloud_session_id ? (
                  <a href={`/agents/${runtimeId}/sessions/${r.cloud_session_id}`}>Open chat</a>
                ) : r.session_url ? (
                  <a href={r.session_url} target="_blank" rel="noreferrer">
                    Open ↗
                  </a>
                ) : (
                  <span className="chip chip-crit related-list-chip">wake failed</span>
                )}
              </div>
            </li>
          ))}
        </RelatedGroup>
      </div>

      <h2 className="section-head">Recent activity</h2>
      {rows.length === 0 ? (
        <div className="empty">
          Nothing yet. Create an instant task above and it will appear here.
        </div>
      ) : (
        <ul className="agent-session-list">
          {rows.map((r) => (
            <li
              key={r.key}
              className={r.kind === "failed_wake" ? "agent-session failed" : "agent-session"}
            >
              <div className="agent-session-main">
                {r.task_id ? (
                  <EntityRef
                    table="tasks"
                    id={r.task_id}
                    label={r.task_title ?? "task"}
                    className="agent-session-title"
                    noGlyph
                  />
                ) : r.job_name ? (
                  // A session with no task is a routine occurrence — the
                  // routine itself is a record, so it is a link too.
                  <EntityRef
                    table="ops_jobs"
                    id={r.job_name}
                    label={r.task_title ?? r.job_name}
                    className="agent-session-title"
                    noGlyph
                  />
                ) : (
                  <span className="agent-session-title">
                    {r.task_title ?? "session"}
                  </span>
                )}
                {r.live ? <span className="chip chip-ok">live</span> : null}
                {r.task_status ? (
                  <span className="chip chip-off">{r.task_status}</span>
                ) : null}
                {r.kind === "failed_wake" ? (
                  <span className="chip chip-crit">wake failed</span>
                ) : null}
              </div>
              <div className="agent-session-meta">
                <span>{timeAgo(r.at)}</span>
                {r.project_name ? <span>· {r.project_name}</span> : null}
                {r.branch ? <span>· {r.branch}</span> : null}
                {r.error ? <span className="error-inline">· {r.error}</span> : null}
              </div>
              <div className="agent-session-links">
                {runtime?.runtime === "cursor_cloud" && r.cloud_session_id ? (
                  <a href={`/agents/${runtimeId}/sessions/${r.cloud_session_id}`}>
                    Open chat
                  </a>
                ) : r.session_url ? (
                  <a href={r.session_url} target="_blank" rel="noreferrer">
                    Open session ↗
                  </a>
                ) : r.kind === "failed_wake" ? null : (
                  <span className="muted small">awaiting check-in…</span>
                )}
                {r.pr_url ? (
                  <a href={r.pr_url} target="_blank" rel="noreferrer">
                    PR ↗
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
