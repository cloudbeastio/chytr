"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityDetail } from "@/components/ActivityDetail";
import { AgentDetail } from "@/components/AgentDetail";
import {
  approvalBody,
  approvalIrac,
  approvalTitle,
  taskRefLabel,
  typeLabel,
} from "@/components/ApprovalsList";
import { EntitySelect } from "@/components/EntitySelect";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { STRING_KEYED_TABLES } from "@/lib/relatedReader";
import { CharterBody, MetricCatalogBody } from "@/components/GoalsDrawer";
import { CardRenderBoundary } from "@/components/CardRenderBoundary";
import { IracBlock } from "@/components/Irac";
import { RelatedChips } from "@/components/RelatedChips";
import { DecisionGraphEditor } from "@/components/ops/DecisionGraphEditor";
import { CalendarEventBody } from "@/components/timeline/CalendarEventDrawer";
import { JobDefinitionForm } from "@/components/settings/JobDefinitionForm";
import { JobDetailDrawer } from "@/components/settings/JobDetailDrawer";
import { recordApprovalNavVisit } from "@/lib/approvalNav";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";
import type { ApiToken } from "@/lib/cbmain";
import type { HeartbeatTick } from "@/lib/cbmainOps";
import type { HookSessionPayload } from "@/lib/cockpitAgentHookStats";
import { lastEventLabel, shortSessionId } from "@/lib/cockpitAgentHookStats";
import {
  notifyOpsJobsChanged,
  type OpsJobA,
  type OpsJobB,
  type OpsJobsData,
  type OpsJobUpsertInput,
} from "@/lib/opsJobs";
import type { PermissionSet } from "@/lib/permissionSets";
import {
  PRICING_MODELS,
  PRODUCT_STATUSES,
  centsToDollars,
  type Product,
} from "@/lib/products";
import { CASE_STATUSES, type CaseOutcomeLink, type CaseRecord } from "@/lib/cases";
import type { Skill } from "@/lib/skills";
import type { Approval, Comment } from "@/lib/types";
import { WorkflowEditor } from "@/components/WorkflowEditor";
import { approvalOptions, isOptionQuestion, optionDecisionNote } from "@/lib/approvalOptions";
import { ApprovalOptionButtons, QuestionOriginLine } from "@/components/ApprovalOptionButtons";

type FieldRow = { label: string; value: string };

function Fields({ rows }: { rows: FieldRow[] }) {
  return (
    <dl className="drawer-dl">
      {rows.map((r) => (
        <div key={r.label} className="drawer-row">
          <dt>{r.label}</dt>
          <dd>{r.value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * T####### §4.2 — the shared "Belongs to" + "Related" blocks every ops drawer
 * body now ends with.
 *
 * Most hosts are keyed by uuid; a routine opens by NAME and a metric by its
 * dotted `key`, so the guard mirrors both shapes — and it mirrors the route's
 * guard exactly, or a host the API would serve is hidden here instead.
 * A body reached by slug (e.g. `marketing_assets` opened by slug)
 * or by a composite key (`pull_requests` = `repo#number`) still skips the
 * panel, since mounting it there would paint "id must be a uuid" where the
 * records belong. Those hosts close their own dead ends with `EntityRef` from
 * the data they already fetch.
 */
function Related({ table, id }: { table: string; id: string | null | undefined }) {
  const rid = typeof id === "string" ? id.trim() : "";
  const ok = STRING_KEYED_TABLES.has(table)
    ? /^[\w .:-]{1,120}$/.test(rid)
    : UUID_RE.test(rid);
  if (!ok) return null;
  return <RelatedPanel table={table} id={rid} />;
}

function asText(v: unknown): string {
  if (v == null || v === "") return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Generic non-entity drawer body. CRM entities stay on EntityDrawer fetch. */
export function OpsRecordDrawer({
  table,
  id,
  userId,
}: {
  table: string;
  id: string;
  userId?: string;
}) {
  if (table === "activities") return <ActivityDetail id={id} />;
  if (table === "calendar_events") return <CalendarEventBody id={id} userId={userId} />;
  if (table === "ops_jobs") return <OpsJobBody name={id} />;
  if (table === "agent_runtimes") return <AgentDetail runtimeId={id} />;
  if (table === "skills") return <SkillBody id={id} />;
  if (table === "api_keys") return <ApiKeyBody id={id} />;
  if (table === "permission_sets") return <PermSetBody id={id} />;
  if (table === "workflows") return <WorkflowBody id={id} />;
  if (table === "ops_queues") return <QueueBody jobname={id} />;
  if (table === "heartbeat_ticks") return <TickBody id={id} />;
  if (table === "agent_sessions") return <AgentSessionBody id={id} />;
  if (table === "pull_requests") return <PullRequestBody id={id} />;
  if (table === "marketing_assets") return <MarketingAssetBody id={id} />;
  if (table === "decisions") return <DecisionGraphEditor flowKey={id} />;
  if (table === "products") return <ProductBody id={id} />;
  if (table === "cases") return <CaseBody id={id} />;
  if (table === "engagement_outcomes") return <OutcomeBody id={id} />;
  if (table === "charters") return <CharterBody id={id} />;
  if (table === "metric_catalog") return <MetricCatalogBody id={id} />;
  if (table === "approvals") return <ApprovalBody id={id} />;
  if (table === "comments") return <CommentBody id={id} />;
  return <div className="empty">No drawer panel for {table}.</div>;
}

/** T####### — approvals had no detail view at all before this (only the
 * list's inline card + resolve/reject PATCH); the deep link needs one. Reuses
 * `ApprovalsList`'s title/body/IRAC helpers so the drawer and the list read
 * the same approval the same way, rather than growing a second rendering. */
function ApprovalBody({ id }: { id: string }) {
  const [row, setRow] = useState<Approval | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ approval: Approval }>(`/cockpit/api/approvals/${id}`);
      setRow(res.approval);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!row) return;
    recordApprovalNavVisit(row.id, approvalTitle(row));
  }, [row]);

  async function resolve(status: "approved" | "rejected", option?: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/approvals/${id}`, "PATCH", {
        status,
        // T#######: an option pick is recorded as `selected: <option>`, then the note.
        note:
          status === "approved" && option
            ? optionDecisionNote(option, note)
            : note.trim() || undefined,
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !row) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching approval…</p>;

  const irac = approvalIrac(row);
  const body = irac ? null : approvalBody(row);
  const taskIds = [
    ...((row.metadata?.task_ids as string[] | undefined) || []),
    ...((row.on_approve?.task_ids as string[] | undefined) || []),
  ].filter((tid, i, arr) => typeof tid === "string" && arr.indexOf(tid) === i);

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <Fields
        rows={[
          { label: "Type", value: typeLabel(row.item_type) },
          { label: "Status", value: row.status },
          { label: "Created", value: new Date(row.created_at).toLocaleString() },
        ]}
      />
      <h3>{approvalTitle(row)}</h3>
      {row.related?.length ? <RelatedChips related={row.related} /> : null}
      {irac ? (
        <CardRenderBoundary>
          <IracBlock irac={irac} />
        </CardRenderBoundary>
      ) : null}
      {body ? <p className="task-desc">{body}</p> : null}
      <QuestionOriginLine approval={row} />
      {row.item_type === "cockpit_question" && row.status !== "pending" && row.metadata?.selected_option ? (
        <p className="muted" data-testid="question-selected-option">
          Answer: {String((row.metadata.selected_option as { text?: unknown }).text ?? "")}
          {row.metadata.answer_delivered_at ? " · delivered to the asker" : ""}
        </p>
      ) : null}
      {taskIds.length ? (
        <p className="task-desc">
          {taskIds.map((tid, i) => (
            <span key={tid}>
              {i > 0 ? ", " : ""}
              {/* T####### §4.1 — a real <a> now, so cmd-click opens the task in
                  its own tab instead of swallowing the intent. */}
              <EntityRef table="tasks" id={tid} label={taskRefLabel(row, tid)} />
            </span>
          ))}
        </p>
      ) : null}
      {row.status === "pending" ? (
        <>
          <textarea
            rows={2}
            placeholder="Optional note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            style={{ width: "100%", marginTop: "0.5rem" }}
          />
          <div className="drawer-toolbar-group" style={{ marginTop: "0.5rem" }}>
            {isOptionQuestion(row) ? (
              <ApprovalOptionButtons
                options={approvalOptions(row) ?? []}
                className="btn btn-primary"
                disabled={busy}
                onPick={(option) => void resolve("approved", option)}
              />
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void resolve("approved")}
              >
                Approve
              </button>
            )}
            <button
              type="button"
              className="btn btn-bad"
              disabled={busy}
              onClick={() => void resolve("rejected")}
            >
              Reject
            </button>
          </div>
        </>
      ) : null}
      <Related table="approvals" id={row.id} />
    </>
  );
}

/** T####### — comments previously had only a status-set PATCH, no fetch. */
function CommentBody({ id }: { id: string }) {
  const [row, setRow] = useState<Comment | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ comment: Comment }>(`/cockpit/api/comments/${id}`)
      .then((res) => setRow(res.comment))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching comment…</p>;
  return (
    <>
      <Fields
        rows={[
          { label: "Domain", value: row.domain },
          { label: "Status", value: row.status },
          { label: "Created", value: new Date(row.created_at).toLocaleString() },
        ]}
      />
      <p className="task-desc">{row.body}</p>
      {/* T####### §2 — a comment never showed WHAT it was about. `comment_links`
          is a registered polymorphic edge, so the panel's "Target record"
          section is the fix; the author runtime rides the same registry. */}
      <Related table="comments" id={row.id} />
    </>
  );
}

function OpsJobBody({ name }: { name: string }) {
  const drawer = useEntityDrawerOptional();
  const [job, setJob] = useState<OpsJobA | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);

  async function load() {
    setError(null);
    try {
      const res = await apiGet<{ jobs: OpsJobsData }>("/cockpit/api/ops/jobs");
      setJob(res.jobs?.plane_a?.find((j) => j.name === name) || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    setEditing(false);
    void load();
  }, [name]);

  async function submitEdit(input: OpsJobUpsertInput) {
    setBusy(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/ops/jobs", "POST", {
        action: "upsert",
        ...input,
      });
      setEditing(false);
      await load();
      notifyOpsJobsChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!job) {
    if (error) return <div className="error">{error}</div>;
    return <p className="task-desc">Fetching routine…</p>;
  }

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <JobDefinitionForm
        open={editing}
        editing={job}
        busy={busy}
        onClose={() => setEditing(false)}
        onSubmit={(input) => void submitEdit(input)}
      />
      <JobDetailDrawer
        job={job}
        busy={busy}
        embedded
        onClose={() => drawer?.close()}
        onEdit={() => setEditing(true)}
        onToggle={async (j) => {
        setBusy(true);
        try {
          await apiSend("/cockpit/api/ops/jobs", "POST", {
            plane: "A",
            name: j.name,
            enabled: !j.enabled,
          });
          await load();
          notifyOpsJobsChanged();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
      onDelete={async (j) => {
        setBusy(true);
        try {
          await apiSend("/cockpit/api/ops/jobs", "POST", {
            action: "delete",
            name: j.name,
          });
          notifyOpsJobsChanged();
          drawer?.close();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
    />
    </>
  );
}

function SkillBody({ id }: { id: string }) {
  const [row, setRow] = useState<Skill | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ skill: Skill }>(`/cockpit/api/skills/${id}`)
      .then((res) => setRow(res.skill || null))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching skill…</p>;
  return (
    <Fields
      rows={[
        { label: "Slug", value: row.slug },
        { label: "Title", value: row.title },
        { label: "Domain", value: row.domain },
        { label: "Family", value: row.family || "" },
        { label: "Status", value: row.status },
        { label: "Summary", value: row.summary || "" },
      ]}
    />
  );
}

function ApiKeyBody({ id }: { id: string }) {
  const [row, setRow] = useState<ApiToken | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ tokens: ApiToken[] }>("/cockpit/api/tokens")
      .then((res) => setRow(res.tokens?.find((t) => t.id === id) || null))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching key…</p>;
  return (
    <Fields
      rows={[
        { label: "Name", value: row.name || "" },
        { label: "Prefix", value: row.token_prefix || "" },
        { label: "Scopes", value: (row.scopes || []).join(", ") },
        { label: "Created", value: row.created_at || "" },
      ]}
    />
  );
}

function PermSetBody({ id }: { id: string }) {
  const [row, setRow] = useState<PermissionSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ sets: PermissionSet[] }>("/cockpit/api/permission-sets")
      .then((res) => setRow(res.sets?.find((s) => s.id === id) || null))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching permission set…</p>;
  return (
    <Fields
      rows={[
        { label: "Name", value: row.name },
        { label: "Scopes", value: (row.scopes || []).join(", ") },
      ]}
    />
  );
}

function WorkflowBody({ id }: { id: string }) {
  // T####### — the workflow drawer was the one ops body with no RelatedPanel.
  // `Related` skips a non-uuid id, so the `new` / `new:<desk>` create forms
  // stay panel-free.
  return (
    <>
      <WorkflowEditor key={id} drawerId={id} />
      <Related table="workflows" id={id} />
    </>
  );
}

function QueueBody({ jobname }: { jobname: string }) {
  const [row, setRow] = useState<OpsJobB | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ jobs: OpsJobsData }>("/cockpit/api/ops/jobs")
      .then((res) =>
        setRow(res.jobs?.plane_b?.find((j) => j.jobname === jobname) || null),
      )
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [jobname]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching queue…</p>;
  return (
    <Fields
      rows={[
        { label: "Job", value: row.jobname },
        { label: "Schedule", value: row.schedule || "" },
        { label: "Queue", value: row.queue_name || "" },
        { label: "Command", value: row.command || "" },
        { label: "Active", value: row.active ? "yes" : "no" },
      ]}
    />
  );
}

function AgentSessionBody({ id }: { id: string }) {
  const [row, setRow] = useState<HookSessionPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const drawer = useEntityDrawerOptional();

  useEffect(() => {
    setRow(null);
    setError(null);
    void apiGet<{ data: HookSessionPayload }>(
      `/cockpit/api/agent-sessions/${encodeURIComponent(id)}`,
    )
      .then((res) => setRow(res.data))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);

  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching hook session…</p>;

  return (
    <>
      <Fields
        rows={[
          { label: "Session", value: row.conversation_id },
          { label: "Repo", value: row.repo || "" },
          { label: "Events", value: String(row.event_count) },
          { label: "First", value: row.first_at ? new Date(row.first_at).toLocaleString() : "" },
          { label: "Last", value: row.last_at ? lastEventLabel(row.last_at) : "" },
        ]}
      />
      {row.work_item ? (
        <section className="drawer-section">
          <h3>Linked work item</h3>
          <button
            type="button"
            className="linkish"
            onClick={() => drawer?.openEntity("work_items", row.work_item!.id)}
          >
            {row.work_item.short_id || shortSessionId(row.work_item.id)}
            {row.work_item.status ? ` · ${row.work_item.status}` : ""}
            {row.work_item.kind ? ` · ${row.work_item.kind}` : ""}
          </button>
        </section>
      ) : (
        <p className="task-desc">No work item joined on this session (chyt_id / conversation_id).</p>
      )}
      <section className="drawer-section">
        <h3>Recent events</h3>
        {row.logs.length === 0 ? (
          <p className="task-desc">No hook events for this session.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {row.logs.map((log, i) => (
              <li
                key={log.id || `${log.created_at}-${i}`}
                style={{
                  borderTop: i === 0 ? "none" : "1px solid var(--border, #3333)",
                  padding: "6px 0",
                  fontSize: "0.85em",
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <span className="chip chip-off">{log.event_type || "event"}</span>
                {log.tool ? <span className="mono">{log.tool}</span> : null}
                {log.created_at ? (
                  <span style={{ opacity: 0.7 }}>
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function TickBody({ id }: { id: string }) {
  const [row, setRow] = useState<HeartbeatTick | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<{ logs: { ticks?: HeartbeatTick[] } }>("/cockpit/api/logs")
      .then((res) =>
        setRow(res.logs?.ticks?.find((t) => String(t.id) === id) || null),
      )
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching tick…</p>;
  return (
    <Fields
      rows={[
        { label: "Kind", value: row.kind || "" },
        { label: "Runtime", value: row.orchestrator_runtime || "" },
        { label: "Payload", value: asText(row.payload) },
      ]}
    />
  );
}

/** The task↔PR junction row `/cockpit/api/pull-requests` attaches to each PR
 * (`task_prs_list`). Null on the ~620 cached PRs that predate the junction —
 * the drawer must never require one. */
type PrTaskBinding = {
  task_id: string | null;
  task_title: string | null;
  task_status: string | null;
  work_item_id: string | null;
  role: string | null;
};

/** The live agent session on this PR's branch (`active_work_sessions`).
 * `agent_id` is `ops.work_items.claimed_by` — a runtime uuid since T#######,
 * but legacy rows hold free text, so it is only linked when it is a uuid. */
type PrSession = {
  work_item_id: string | null;
  session_url: string | null;
  session_kind: string | null;
  agent_id: string | null;
};

type GitHubPr = {
  repo_full_name: string;
  number: number;
  title: string;
  html_url: string;
  state: string;
  head_ref: string;
  author_login: string | null;
  task?: PrTaskBinding | null;
  session?: PrSession | null;
};

/**
 * T####### §2 — the PR drawer had **no task, work item, desk or runtime**:
 * GitHub was the only way out of it. The bindings were already on the wire
 * (`pull_requests[].task` from `task_prs_list`, `.session` from
 * `active_work_sessions`); this body just never rendered them.
 *
 * `RelatedPanel` is deliberately NOT mounted here. A PR is addressed as
 * `repo#number` in the drawer and `github_pull_requests.id` is a bigint, so
 * the uuid-keyed related reader cannot host it — see `Related` above. These
 * refs are the equivalent in-app links, read from the same payload.
 */
function PullRequestBody({ id }: { id: string }) {
  const [row, setRow] = useState<GitHubPr | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const hash = id.lastIndexOf("#");
    const repo = hash >= 0 ? id.slice(0, hash) : "";
    const num = hash >= 0 ? Number(id.slice(hash + 1)) : NaN;
    void apiGet<{ pull_requests?: GitHubPr[] }>("/cockpit/api/pull-requests")
      .then((res) =>
        setRow(
          res.pull_requests?.find(
            (p) => p.repo_full_name === repo && p.number === num,
          ) || null,
        ),
      )
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching PR…</p>;

  const taskId = row.task?.task_id || null;
  const workItemId = row.task?.work_item_id || row.session?.work_item_id || null;
  const agentId = row.session?.agent_id || null;
  const sessionUrl = row.session?.session_url || null;
  const hasLinks = Boolean(taskId || workItemId || agentId || sessionUrl);

  return (
    <>
      <Fields
        rows={[
          { label: "Title", value: row.title },
          { label: "Repo", value: row.repo_full_name },
          { label: "Number", value: String(row.number) },
          { label: "State", value: row.state },
          { label: "Branch", value: row.head_ref },
          { label: "Author", value: row.author_login || "" },
        ]}
      />
      <p>
        {/* Secondary, not the only way out of this record (§4.1). */}
        <a href={row.html_url} target="_blank" rel="noreferrer">
          Open on GitHub ↗
        </a>
      </p>

      <section className="drawer-section">
        <h3>Linked work</h3>
        {!hasLinks ? (
          <p className="task-desc">
            No task or work item bound to this PR. Bindings come from
            <code> work_register_pr</code> / <code>work_clock_out</code>; PRs
            cached before the junction have none.
          </p>
        ) : (
          <dl className="drawer-dl">
            {taskId ? (
              <div className="drawer-row">
                <dt>Task</dt>
                <dd>
                  <EntityRef
                    table="tasks"
                    id={taskId}
                    label={row.task?.task_title || undefined}
                    trailing={
                      row.task?.task_status ? (
                        <span className="chip chip-shared">{row.task.task_status}</span>
                      ) : null
                    }
                  />
                </dd>
              </div>
            ) : null}
            {workItemId ? (
              <div className="drawer-row">
                <dt>Work item</dt>
                <dd>
                  <EntityRef table="work_items" id={workItemId} />
                </dd>
              </div>
            ) : null}
            {agentId ? (
              <div className="drawer-row">
                <dt>Agent</dt>
                <dd>
                  <EntityRef
                    table="agent_runtimes"
                    id={UUID_RE.test(agentId) ? agentId : null}
                    label={UUID_RE.test(agentId) ? undefined : agentId}
                    externalHref={sessionUrl}
                    externalTitle="Open the agent session"
                  />
                </dd>
              </div>
            ) : null}
            {!agentId && sessionUrl ? (
              <div className="drawer-row">
                <dt>Session</dt>
                <dd>
                  <a href={sessionUrl} target="_blank" rel="noreferrer">
                    {row.session?.session_kind || "Open session"} ↗
                  </a>
                </dd>
              </div>
            ) : null}
            {row.task?.role ? (
              <div className="drawer-row">
                <dt>Binding role</dt>
                <dd>{row.task.role}</dd>
              </div>
            ) : null}
          </dl>
        )}
      </section>
    </>
  );
}

type MarketingAssetRow = {
  id: string;
  slug: string;
  title: string;
  kind: string;
  domain: string | null;
  campaign_id: string | null;
  project_id: string | null;
  current_version_id: string | null;
  notes: string | null;
  brand_id: string | null;
  brand_slug: string | null;
  brand_name: string | null;
  created_at: string;
  updated_at: string;
};

type MarketingAssetVersionRow = {
  version_id: string;
  version: number;
  notes: string | null;
  created_at: string;
  file_id: string;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  confidentiality: string | null;
  domain: string | null;
};

function formatAssetWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatAssetBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** T####### — marketing assets open in the shared entity drawer, not the
 * board's own inline expander. Identity + version history + set-current /
 * add-version actions, all over the existing bespoke asset API (marketing
 * assets are files-scaffold identities, not a generic CRUD entity table —
 * see (internal agent config) — so this stays an OpsRecordDrawer body, not the
 * EntityDbEditForm path). */
function MarketingAssetBody({ id }: { id: string }) {
  const [asset, setAsset] = useState<MarketingAssetRow | null>(null);
  const [versions, setVersions] = useState<MarketingAssetVersionRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    apiGet<{ ok: boolean; brands: { id: string; name: string }[] }>("/cockpit/api/brands")
      .then((d) => setBrands(d.brands))
      .catch(() => setBrands([]));
  }, []);

  async function changeBrand(brandId: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/assets/${id}`, "PATCH", { brand_id: brandId || null });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ ok: boolean; asset: MarketingAssetRow; versions: MarketingAssetVersionRow[] }>(
        `/cockpit/api/assets/${id}`,
      );
      setAsset(res.asset);
      setVersions(res.versions);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function downloadFile(fileId: string) {
    try {
      const data = await apiGet<{ ok: boolean; signed_url?: string; url?: string }>(
        `/cockpit/api/files/${fileId}/url`,
      );
      const url = data.signed_url || data.url;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function makeCurrent(version: number) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/assets/${id}/current`, "POST", { version });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function uploadVersion(file: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`/cockpit/api/assets/${id}/versions`, {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new ApiRequestError(
          typeof body?.error === "string" ? body.error : `HTTP ${res.status}`,
          res.status,
        );
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !asset) return <div className="error">{error}</div>;
  if (!asset) return <p className="task-desc">Fetching asset…</p>;

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <Fields
        rows={[
          { label: "Slug", value: asset.slug },
          { label: "Kind", value: asset.kind },
          { label: "Domain", value: asset.domain ? asset.domain.toUpperCase() : "" },
          { label: "Notes", value: asset.notes || "" },
          { label: "Updated", value: formatAssetWhen(asset.updated_at) },
        ]}
      />
      {/* T####### §2 — `campaign_id` and `project_id` have been fetched since
          lib/marketingAssets.ts:81 and shown nowhere. Rendered here from the
          ids in hand so they survive a reader outage; `RelatedPanel` below
          repeats them with their real names via the registry
          (`campaign.assets`, `asset.project`). */}
      {asset.campaign_id || asset.project_id ? (
        <dl className="drawer-dl">
          {asset.campaign_id ? (
            <div className="drawer-row">
              <dt>Campaign</dt>
              <dd>
                <EntityRef table="campaigns" id={asset.campaign_id} />
              </dd>
            </div>
          ) : null}
          {asset.project_id ? (
            <div className="drawer-row">
              <dt>Desk / project</dt>
              <dd>
                <EntityRef table="projects" id={asset.project_id} />
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <label style={{ display: "block", margin: "0.5rem 0" }}>
        Brand{" "}
        <select value={asset.brand_id ?? ""} disabled={busy} onChange={(e) => void changeBrand(e.target.value)}>
          <option value="">— none —</option>
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>

      <section className="drawer-section">
        <h3>Versions</h3>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          Upload new version
        </button>
        <input
          ref={fileInputRef}
          type="file"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void uploadVersion(f);
          }}
        />
        {versions.length === 0 ? (
          <p className="task-desc">No versions uploaded yet.</p>
        ) : (
          <table className="data-table" style={{ marginTop: "0.75rem" }}>
            <thead>
              <tr>
                <th>Version</th>
                <th>File</th>
                <th>Size</th>
                <th>Uploaded</th>
                <th>Notes</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => {
                const isCurrent = v.version_id === asset.current_version_id;
                return (
                  <tr key={v.version_id}>
                    <td>
                      v{v.version}
                      {isCurrent ? <strong> (current)</strong> : null}
                    </td>
                    <td>{v.file_name || "—"}</td>
                    <td>{formatAssetBytes(v.size_bytes)}</td>
                    <td>{formatAssetWhen(v.created_at)}</td>
                    <td>{v.notes || "—"}</td>
                    <td className="td-actions">
                      <button type="button" className="btn" onClick={() => void downloadFile(v.file_id)}>
                        Download
                      </button>{" "}
                      {!isCurrent ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => void makeCurrent(v.version)}
                        >
                          Make current
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <Related table="marketing_assets" id={asset.id} />
    </>
  );
}

function formatPricingModelLabel(m: string | null): string {
  if (!m) return "—";
  return m
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Products catalog drawer body (T#######). Products is not one of the six
 * CRM entity tables (`lib/api/entityWrite.ts` CRUD_TABLES) — writes go
 * straight to `/cockpit/api/products/:id`, not through `apply_field_write`.
 * Name/slug are identity-shaped and shown read-only here; everything else
 * (status/description/product_line/list_price/pricing_model/url) is a plain
 * direct edit — see lib/products.ts header for why this needs no approval
 * card the way the MCP `product_upsert` tool's create/rename path does. */
function ProductBody({ id }: { id: string }) {
  const [row, setRow] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const [status, setStatus] = useState("active");
  const [description, setDescription] = useState("");
  const [productLine, setProductLine] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [pricingModel, setPricingModel] = useState("");
  const [url, setUrl] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ product: Product }>(`/cockpit/api/products/${id}`);
      setRow(res.product);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  function beginEdit() {
    if (!row) return;
    setStatus(row.status || "active");
    setDescription(row.description || "");
    setProductLine(row.product_line || "");
    setListPrice(centsToDollars(row.list_price_cents)?.toString() ?? "");
    setPricingModel(row.pricing_model || "");
    setUrl(row.url || "");
    setEditing(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiSend<{ product: Product }>(
        `/cockpit/api/products/${id}`,
        "PATCH",
        {
          status,
          description: description.trim() || null,
          product_line: productLine.trim() || null,
          list_price: listPrice.trim() || null,
          pricing_model: pricingModel || null,
          url: url.trim() || null,
        },
      );
      setRow(res.product);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !row) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching product…</p>;

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <div className="drawer-toolbar">
        <div className="drawer-toolbar-group">
          {editing ? (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={beginEdit}>
              Edit
            </button>
          )}
        </div>
      </div>

      <Fields
        rows={[
          { label: "Name", value: row.name },
          { label: "Slug", value: row.slug || "" },
          { label: "SKU", value: row.sku || "" },
        ]}
      />

      {editing ? (
        <dl className="drawer-dl">
          <div className="drawer-row">
            <dt>Status</dt>
            <dd>
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {PRODUCT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.charAt(0).toUpperCase() + s.slice(1)}
                  </option>
                ))}
              </select>
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Product line</dt>
            <dd>
              <input
                type="text"
                value={productLine}
                onChange={(e) => setProductLine(e.target.value)}
              />
            </dd>
          </div>
          <div className="drawer-row">
            <dt>List price ($)</dt>
            <dd>
              <input
                type="text"
                inputMode="decimal"
                value={listPrice}
                onChange={(e) => setListPrice(e.target.value)}
              />
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Pricing model</dt>
            <dd>
              <select
                value={pricingModel}
                onChange={(e) => setPricingModel(e.target.value)}
              >
                <option value="">—</option>
                {PRICING_MODELS.map((m) => (
                  <option key={m} value={m}>
                    {formatPricingModelLabel(m)}
                  </option>
                ))}
              </select>
            </dd>
          </div>
          <div className="drawer-row">
            <dt>URL</dt>
            <dd>
              <input type="text" value={url} onChange={(e) => setUrl(e.target.value)} />
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Description</dt>
            <dd>
              <textarea
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </dd>
          </div>
        </dl>
      ) : (
        <Fields
          rows={[
            { label: "Status", value: row.status },
            { label: "Product line", value: row.product_line || "" },
            {
              label: "List price",
              value:
                row.list_price_cents != null
                  ? new Intl.NumberFormat("en-US", {
                      style: "currency",
                      currency: "USD",
                      maximumFractionDigits: 2,
                    }).format(row.list_price_cents / 100)
                  : "",
            },
            { label: "Pricing model", value: formatPricingModelLabel(row.pricing_model) },
            { label: "URL", value: row.url || "" },
            { label: "Description", value: row.description || "" },
            { label: "Updated", value: row.updated_at || "" },
          ]}
        />
      )}

      {!editing && row.url ? (
        <p>
          <a href={row.url} target="_blank" rel="noreferrer">
            Open URL ↗
          </a>
        </p>
      ) : null}
      {/* T####### §2 — a product's only outbound link was its external URL.
          The registry carries `campaign.products` and `deal.products`
          (via `deal_line_items`), so the panel is the whole fix. */}
      <Related table="products" id={row.id} />
    </>
  );
}

/** Support case drawer body (T#######). Cases is not one of the
 * apply_field_write CRUD tables — writes go straight to
 * /cockpit/api/cases/:id, same DB-direct-under-session-JWT discipline as
 * ProductBody. account_id is identity-shaped (shown read-only, opens the
 * account drawer); project_id/status/description/resolution are plain
 * direct edits. The Outcomes section links/unlinks this case against
 * engagement_outcomes via case_outcomes — there is no outcomes list/search
 * UI yet (T####### shipped schema+MCP only), so linking takes a uuid or an
 * EOnnnnnnn short_id, resolved server-side (see the outcomes route). */
function CaseBody({ id }: { id: string }) {
  const [row, setRow] = useState<CaseRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const [status, setStatus] = useState("open");
  const [description, setDescription] = useState("");
  const [resolution, setResolution] = useState("");
  const [projectId, setProjectId] = useState("");

  const [outcomes, setOutcomes] = useState<CaseOutcomeLink[]>([]);
  const [outcomesLoading, setOutcomesLoading] = useState(true);
  const [outcomePick, setOutcomePick] = useState("");
  const [linkingOutcome, setLinkingOutcome] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ case: CaseRecord }>(`/cockpit/api/cases/${id}`);
      setRow(res.case);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);

  const loadOutcomes = useCallback(async () => {
    setOutcomesLoading(true);
    try {
      const res = await apiGet<{ outcomes: CaseOutcomeLink[] }>(`/cockpit/api/cases/${id}/outcomes`);
      setOutcomes(res.outcomes || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOutcomesLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
    void loadOutcomes();
  }, [load, loadOutcomes]);

  function beginEdit() {
    if (!row) return;
    setStatus(row.status);
    setDescription(row.description || "");
    setResolution(row.resolution || "");
    setProjectId(row.project_id || "");
    setEditing(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiSend<{ case: CaseRecord }>(`/cockpit/api/cases/${id}`, "PATCH", {
        status,
        description: description.trim() || null,
        resolution: resolution.trim() || null,
        project_id: projectId || null,
      });
      setRow(res.case);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function linkOutcome() {
    if (!outcomePick.trim()) return;
    setLinkingOutcome(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/cases/${id}/outcomes`, "POST", { outcome_id: outcomePick.trim() });
      setOutcomePick("");
      await loadOutcomes();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLinkingOutcome(false);
    }
  }

  async function unlinkOutcome(outcomeId: string) {
    setError(null);
    try {
      await apiSend(`/cockpit/api/cases/${id}/outcomes/${outcomeId}`, "DELETE");
      await loadOutcomes();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  if (error && !row) return <div className="error">{error}</div>;
  if (!row) return <p className="task-desc">Fetching case…</p>;

  return (
    <>
      {error ? <div className="error">{error}</div> : null}
      <div className="drawer-toolbar">
        <div className="drawer-toolbar-group">
          {editing ? (
            <>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
                {busy ? "Saving…" : "Save"}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={beginEdit}>
              Edit
            </button>
          )}
        </div>
      </div>

      <Fields
        rows={[
          { label: "Title", value: row.title },
          { label: "Short ID", value: row.short_id || "" },
        ]}
      />

      <dl className="drawer-dl">
        <div className="drawer-row">
          <dt>Account</dt>
          <dd>
            <EntityRef
              table="accounts"
              id={row.account_id}
              label={row.account_name || undefined}
            />
          </dd>
        </div>
        {/* T####### §2 — the project was plain text (`project_name`), so a case
            was a dead end into its delivery project. */}
        {row.project_id ? (
          <div className="drawer-row">
            <dt>Project</dt>
            <dd>
              <EntityRef
                table="projects"
                id={row.project_id}
                label={row.project_name || undefined}
              />
            </dd>
          </div>
        ) : null}
      </dl>

      {editing ? (
        <dl className="drawer-dl">
          <div className="drawer-row">
            <dt>Status</dt>
            <dd>
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                {CASE_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.replace("_", " ")}
                  </option>
                ))}
              </select>
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Project</dt>
            <dd>
              <EntitySelect label="" table="projects" valueKey="id" value={projectId} onChange={setProjectId} />
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Description</dt>
            <dd>
              <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
            </dd>
          </div>
          <div className="drawer-row">
            <dt>Resolution</dt>
            <dd>
              <textarea rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} />
            </dd>
          </div>
        </dl>
      ) : (
        <Fields
          rows={[
            { label: "Status", value: row.status.replace("_", " ") },
            { label: "Description", value: row.description || "" },
            { label: "Resolution", value: row.resolution || "" },
            { label: "Opened", value: row.opened_at || "" },
            { label: "Resolved", value: row.resolved_at || "" },
          ]}
        />
      )}

      <section className="drawer-section">
        <h3>Outcomes</h3>
        {outcomesLoading ? (
          <p className="task-desc">Fetching outcomes…</p>
        ) : outcomes.length === 0 ? (
          <p className="task-desc related-list-empty">No outcomes linked yet.</p>
        ) : (
          <ul className="related-list">
            {outcomes.map((o) => (
              <li key={o.outcome_id}>
                <span className="related-list-row">
                  <span className="related-list-name">
                    {/* T####### §2/G7 — outcomes were plain text here because
                        they had no drawer at all. `OutcomeBody` below gives
                        them one, so each row is now a real link. */}
                    <EntityRef
                      table="engagement_outcomes"
                      id={o.outcome_id}
                      label={`${o.outcome_short_id ? `${o.outcome_short_id} — ` : ""}${
                        o.outcome_title || o.outcome_id
                      }`}
                      trailing={
                        o.outcome_status ? (
                          <span className="chip chip-shared">{o.outcome_status}</span>
                        ) : null
                      }
                    />
                  </span>
                  <span
                    className="related-list-open"
                    role="button"
                    tabIndex={0}
                    onClick={() => void unlinkOutcome(o.outcome_id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void unlinkOutcome(o.outcome_id);
                      }
                    }}
                  >
                    Unlink
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="mirror-controls" style={{ gap: "0.5rem", marginTop: "0.75rem" }}>
          <input
            type="text"
            value={outcomePick}
            onChange={(e) => setOutcomePick(e.target.value)}
            placeholder="Outcome uuid or EOnnnnnnn short id…"
            style={{ minWidth: 220 }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!outcomePick.trim() || linkingOutcome}
            onClick={() => void linkOutcome()}
          >
            Link outcome
          </button>
        </div>
      </section>
      <Related table="cases" id={row.id} />
    </>
  );
}

/** The shape `engagement_outcomes` actually has — every column below is read
 * off `supabase/migrations/(earlier migration)`, nothing is
 * inferred. There is no `summary` column and no `case_id` (cases join through
 * `case_outcomes`), so neither is read here. */
type OutcomeRow = {
  id: string;
  short_id: string | null;
  title: string;
  description: string | null;
  type: string;
  status: string;
  confirmed_state: string | null;
  source: string | null;
  owner_role: string | null;
  target_value: number | null;
  actual_value: number | null;
  unit: string | null;
  target_date: string | null;
  achieved_at: string | null;
  shareable_externally: boolean | null;
  created_at: string | null;
};

/**
 * Engagement-outcome drawer body (T#######, design §5 G7).
 *
 * Outcomes had **no drawer at all**: the only place one appeared was as plain
 * text inside the Case body, which is why `.claude`-side references to an
 * outcome could never be links. `engagement_outcomes` is now in
 * `EntityDrawer`'s `NON_ENTITY_TABLES`, deep-links to `/cases`, and routes
 * here.
 *
 * Deliberately read-only and defensive. Writes go through the MCP
 * `outcome_create` / `outcome_update` / `outcome_confirm` tools, and
 * `status='achieved'` is reachable ONLY by approving a human-only
 * `engagement_outcome_achieve` card (migration judgment call (c)) — a Cockpit
 * edit form here would be a second, weaker door onto that gate.
 *
 * KNOWN GAP (reported with this lane): there is no
 * `GET /cockpit/api/outcomes/:id` reader yet — route handlers are outside this
 * lane's file list, so none was added. Until one lands the identity block
 * degrades to a muted line and the panel below still carries the record's
 * account / deal / project / cases. The fetch is written against the
 * conventional path so it lights up the moment that route exists.
 */
function OutcomeBody({ id }: { id: string }) {
  // One state object, written only from the fetch callbacks — no synchronous
  // setState in the effect body (react-hooks/set-state-in-effect).
  const [state, setState] = useState<{
    forId: string | null;
    row: OutcomeRow | null;
    unavailable: boolean;
  }>({ forId: null, row: null, unavailable: false });

  useEffect(() => {
    let cancelled = false;
    apiGet<{ outcome: OutcomeRow }>(`/cockpit/api/outcomes/${id}`)
      .then((res) => {
        if (!cancelled) {
          setState({ forId: id, row: res.outcome ?? null, unavailable: false });
        }
      })
      .catch(() => {
        // No reader route (404) or no read access — never blank the drawer.
        if (!cancelled) setState({ forId: id, row: null, unavailable: true });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Ignore a payload that belongs to the previously-open outcome.
  const settled = state.forId === id;
  const row = settled ? state.row : null;
  const unavailable = settled && state.unavailable;

  return (
    <>
      {row ? (
        <>
          <h3>{row.title}</h3>
          <Fields
            rows={[
              { label: "Outcome", value: row.short_id || "" },
              { label: "Type", value: row.type || "" },
              { label: "Status", value: row.status || "" },
              { label: "Confirmed", value: row.confirmed_state || "" },
              { label: "Owner role", value: row.owner_role || "" },
              {
                label: "Target",
                value:
                  row.target_value != null
                    ? `${row.target_value}${row.unit ? ` ${row.unit}` : ""}`
                    : "",
              },
              {
                label: "Actual",
                value:
                  row.actual_value != null
                    ? `${row.actual_value}${row.unit ? ` ${row.unit}` : ""}`
                    : "",
              },
              { label: "Target date", value: row.target_date || "" },
              { label: "Achieved", value: row.achieved_at || "" },
              { label: "Source", value: row.source || "" },
              {
                label: "Shareable externally",
                value: row.shareable_externally ? "yes" : "no",
              },
              { label: "Description", value: row.description || "" },
            ]}
          />
        </>
      ) : unavailable ? (
        <p className="task-desc muted">
          Outcome details are not readable from Cockpit yet (no outcomes reader
          endpoint). Its linked records are below.
        </p>
      ) : (
        <p className="task-desc">Fetching outcome…</p>
      )}
      <Related table="engagement_outcomes" id={id} />
    </>
  );
}
