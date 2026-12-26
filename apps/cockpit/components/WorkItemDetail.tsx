"use client";

import { useCallback, useEffect, useState } from "react";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet } from "@/lib/api/client";
import { agentChipClass, agentChipLabel } from "@/lib/githubAgent";
import {
  isLive,
  itemBranches,
  prUrl,
  statusChipClass,
  timeAgo,
  type WorkItem,
} from "@/lib/workItems";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { isUuid } from "@/lib/agentDetail";
import { shortIdLabel } from "@/lib/shortId";

type LinkedEntity = {
  table: "accounts" | "contacts" | "deals" | "projects" | "campaigns";
  id: string;
  name: string | null;
};

type LinkedActivity = {
  id: string;
  type: string | null;
  source: string | null;
  source_id: string | null;
  occurred_at: string | null;
  summary: string | null;
  notion_page_id: string | null;
} | null;

type Payload = {
  ok: true;
  item: WorkItem;
  activity: LinkedActivity;
  entities: LinkedEntity[];
  execution?: {
    runtime_run_id: string | null;
    logs: Array<{
      id?: string;
      event_type?: string | null;
      created_at?: string | null;
      model?: string | null;
      payload?: Record<string, unknown> | null;
    }>;
    error: string | null;
    skipped: string | null;
  };
};

/** Fields from result[] we surface as a tidy summary before the raw JSON toggle. */
const RESULT_SUMMARY_KEYS: Array<{ key: string; label: string }> = [
  { key: "meeting", label: "Meeting" },
  { key: "checkin_report", label: "Check-in report" },
  { key: "activity_id", label: "Activity id" },
  { key: "run_id", label: "Run id" },
  { key: "notion_page_id", label: "Notion page id" },
  { key: "activity_inserted", label: "Activity inserted" },
  { key: "links_created", label: "Links created" },
  { key: "notes_created", label: "Notes created" },
  { key: "flags_created", label: "Flags created" },
  { key: "flag", label: "Flag" },
];

function fmtValue(v: unknown): string {
  if (v == null) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

export function WorkItemDetail({ id }: { id: string }) {
  const [state, setState] = useState<{
    data: Payload | null;
    error: string | null;
    busy: boolean;
  }>({ data: null, error: null, busy: false });

  const load = useCallback(async (silent = false) => {
    // `silent` (drawer Refresh): keep the current payload on screen meanwhile.
    setState((prev) =>
      silent
        ? { ...prev, error: null, busy: true }
        : { data: null, error: null, busy: true },
    );
    try {
      const res = await apiGet<Payload>(
        `/cockpit/api/work-items/${encodeURIComponent(id)}`,
      );
      setState({ data: res, error: null, busy: false });
    } catch (e) {
      setState({
        data: null,
        error: e instanceof Error ? e.message : String(e),
        busy: false,
      });
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);
  // T#######: refetch in place when the enclosing drawer's Refresh is clicked.
  useOnDrawerRefresh(() => load(true));

  if (state.busy && !state.data) {
    return <p className="task-desc">Fetching work item…</p>;
  }
  if (state.error) {
    return <div className="error">{state.error}</div>;
  }
  if (!state.data) return null;

  const { item, activity, entities, execution } = state.data;
  const live = isLive(item);
  const branches = itemBranches(item);
  const pr = prUrl(item.result);
  const resultObj = item.result || {};
  const resultRows = RESULT_SUMMARY_KEYS.filter(
    (row) => (resultObj as Record<string, unknown>)[row.key] !== undefined,
  );
  // T####### §2 — the most-cited dead end: a work item never linked back to its
  // task. `ops.work_items` has no `task_id` column; the task is the source
  // (`source_kind='task'`, `source_ref`=tasks.id), so resolve it from there.
  const taskId =
    item.source_kind === "task" && isUuid(item.source_ref) ? item.source_ref : null;
  // Other source kinds point at a record too — link the ones the drawer can open.
  const SOURCE_TABLE: Record<string, string> = {
    task: "tasks",
    meeting_note: "activities",
    activity: "activities",
    approval: "approvals",
    calendar_event: "calendar_events",
  };
  const sourceTable =
    item.source_kind && isUuid(item.source_ref)
      ? SOURCE_TABLE[item.source_kind] ?? null
      : null;
  const runtimeRunId =
    execution?.runtime_run_id ||
    item.runtime_run_id ||
    item.chyt_id ||
    null;

  return (
    <>
      <section className="drawer-section">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className={`chip ${statusChipClass(item.status)}`}>{item.status}</span>
          {live ? (
            <span className="chip chip-ok" title="lease live">● live</span>
          ) : null}
          {item.session_kind ? (
            <span className={`chip ${agentChipClass(item.session_kind)}`}>
              {agentChipLabel(item.session_kind)}
            </span>
          ) : null}
          {item.session_url ? (
            <a href={item.session_url} target="_blank" rel="noreferrer">
              open session
            </a>
          ) : null}
          {taskId ? <EntityRef table="tasks" id={taskId} /> : null}
          {/* GitHub is the secondary ↗ target; the in-app pull_requests record
              is in the Related panel's Work group (§4.1). */}
          {pr ? (
            <a href={pr} target="_blank" rel="noreferrer">
              PR ↗
            </a>
          ) : null}
        </div>
      </section>

      <section className="drawer-section">
        <h3>Metadata</h3>
        <dl className="drawer-dl">
          {shortIdLabel(item.short_id) ? (
            <div className="drawer-row">
              <dt>Short ID</dt>
              <dd className="mono">{shortIdLabel(item.short_id)}</dd>
            </div>
          ) : null}
          <div className="drawer-row"><dt>Kind</dt><dd>{item.kind}</dd></div>
          <div className="drawer-row"><dt>Ref</dt><dd className="mono">{item.ref}</dd></div>
          {item.source_kind ? (
            <div className="drawer-row">
              <dt>Source kind</dt><dd>{item.source_kind}</dd>
            </div>
          ) : null}
          {item.source_ref ? (
            <div className="drawer-row">
              <dt>Source ref</dt>
              <dd title={item.source_ref}>
                {sourceTable ? (
                  <EntityRef table={sourceTable} id={item.source_ref} />
                ) : (
                  <span className="mono">{item.source_ref}</span>
                )}
              </dd>
            </div>
          ) : null}
          {item.project_id ? (
            <div className="drawer-row">
              <dt>Desk</dt>
              <dd>
                <EntityRef table="projects" id={item.project_id} />
              </dd>
            </div>
          ) : null}
          {item.claimed_by ? (
            <div className="drawer-row">
              <dt>Claimed by</dt>
              {/* Older `claimed_by` values are free-text agent ids with no
                  runtime record — EntityRef renders those as plain text. */}
              <dd title={item.claimed_by}>
                <EntityRef
                  table="agent_runtimes"
                  id={isUuid(item.claimed_by) ? item.claimed_by : null}
                  label={isUuid(item.claimed_by) ? undefined : item.claimed_by}
                />
              </dd>
            </div>
          ) : null}
          {item.run_id ? (
            <div className="drawer-row">
              <dt>Run id</dt><dd className="mono">{item.run_id}</dd>
            </div>
          ) : null}
          {runtimeRunId ? (
            <div className="drawer-row">
              <dt>Runtime run id</dt>
              <dd className="mono" title="Join key → chytr agent_logs.conversation_id">
                {runtimeRunId}
              </dd>
            </div>
          ) : null}
          {item.gap_type ? (
            <div className="drawer-row">
              <dt>Gap</dt><dd>{item.gap_type}</dd>
            </div>
          ) : null}
          <div className="drawer-row">
            <dt>Lease</dt>
            <dd>
              {item.lease_ttl_minutes ?? "—"}m · claimed {timeAgo(item.claimed_at)} ·
              heartbeat {timeAgo(item.last_heartbeat_at)}
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Created / updated</dt>
            <dd>
              created {timeAgo(item.created_at)} · updated {timeAgo(item.updated_at)}
            </dd>
          </div>
          {branches.length ? (
            <div className="drawer-row">
              <dt>Repos · branches</dt>
              <dd>
                {branches.map((b, i) => (
                  <div key={i} className="mono" style={{ fontSize: "0.85em" }}>
                    {b.repo_full_name ? `${b.repo_full_name} · ` : ""}{b.branch}
                  </div>
                ))}
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      {activity ? (
        <section className="drawer-section">
          <h3>Linked activity</h3>
          <dl className="drawer-dl">
            <div className="drawer-row">
              <dt>Summary</dt>
              <dd>{activity.summary || "(no summary)"}</dd>
            </div>
            {activity.occurred_at ? (
              <div className="drawer-row">
                <dt>Occurred</dt>
                <dd>{new Date(activity.occurred_at).toLocaleString()}</dd>
              </div>
            ) : null}
            {activity.type ? (
              <div className="drawer-row">
                <dt>Type</dt>
                <dd>{activity.type} {activity.source ? `· ${activity.source}` : ""}</dd>
              </div>
            ) : null}
            {activity.notion_page_id ? (
              <div className="drawer-row">
                <dt>Notion</dt>
                <dd className="mono">{activity.notion_page_id}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}

      {entities.length ? (
        <section className="drawer-section">
          <h3>Linked entities</h3>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {entities.map((e) => (
              <EntityRef
                key={`${e.table}:${e.id}`}
                table={e.table}
                id={e.id}
                label={e.name || undefined}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="drawer-section">
        <h3>Execution log</h3>
        {!runtimeRunId ? (
          <p className="task-desc">
            No runtime run id on this work item yet (dispatch stamp or session not linked).
          </p>
        ) : execution?.skipped === "env_unset" ? (
          <p className="task-desc">
            No local hook logs and Chytr drain not configured. Hooks POST{" "}
            <code className="mono">/api/v1/ingest</code> on this host. Run id:{" "}
            <span className="mono">{runtimeRunId}</span>
          </p>
        ) : execution?.error ? (
          <div className="error">{execution.error}</div>
        ) : !(execution?.logs?.length) ? (
          <p className="task-desc">
            No chytr logs for <span className="mono">{runtimeRunId}</span> yet.
          </p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {execution.logs.slice(0, 50).map((log, i) => (
              <li
                key={log.id || `${log.created_at}-${i}`}
                style={{
                  borderTop: i === 0 ? "none" : "1px solid var(--border, #3333)",
                  padding: "6px 0",
                  fontSize: "0.85em",
                }}
              >
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <span className="chip chip-off">{log.event_type || "event"}</span>
                  {typeof log.payload?.tool_name === "string" && log.payload.tool_name ? (
                    <span className="mono">{log.payload.tool_name}</span>
                  ) : null}
                  {log.created_at ? (
                    <span style={{ opacity: 0.7 }}>
                      {new Date(log.created_at).toLocaleString()}
                    </span>
                  ) : null}
                  {log.model ? <span className="mono">{log.model}</span> : null}
                </div>
                {log.payload ? (
                  <pre
                    style={{
                      whiteSpace: "pre-wrap",
                      margin: "4px 0 0",
                      fontSize: "0.9em",
                      maxHeight: 120,
                      overflow: "auto",
                    }}
                  >
                    {JSON.stringify(log.payload, null, 2)}
                  </pre>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {resultRows.length ? (
        <section className="drawer-section">
          <h3>Result summary</h3>
          <dl className="drawer-dl">
            {resultRows.map((row) => (
              <div key={row.key} className="drawer-row">
                <dt>{row.label}</dt>
                <dd>{fmtValue((resultObj as Record<string, unknown>)[row.key])}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {item.error ? (
        <section className="drawer-section">
          <h3>Error</h3>
          <div className="error">{item.error}</div>
        </section>
      ) : null}

      {item.result ? (
        <section className="drawer-section">
          <details>
            <summary>Raw result JSON</summary>
            <pre
              style={{
                whiteSpace: "pre-wrap",
                margin: "6px 0 0",
                fontSize: "0.85em",
              }}
            >
              {JSON.stringify(item.result, null, 2)}
            </pre>
          </details>
        </section>
      ) : null}

      {/* §4.2 — the Related panel is the LAST block of every drawer body. It
          carries the task / desk / runtime "Belongs to" line, the in-app
          pull_requests rows (GitHub stays a secondary ↗) and child work items. */}
      <section className="drawer-section">
        <RelatedPanel table="work_items" id={item.id} />
      </section>
    </>
  );
}
