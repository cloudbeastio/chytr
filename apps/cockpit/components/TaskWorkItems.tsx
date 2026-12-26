"use client";

import { AgentLogo, agentFamily } from "@/components/AgentLogos";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { TbFold } from "@/components/TbFold";
import { useOnDrawerRefresh } from "@/components/ui/DrawerRefresh";
import { apiGet, apiSend } from "@/lib/api/client";
import type { MergeGateResult } from "@/lib/api/mergeGate";
import type { TaskMessage } from "@/lib/cbmain";
import { formatPtTimestamp } from "@/lib/actorLabel";
import {
  messageChannelLabel,
  messageStateKind,
  messageStateLabel,
} from "@/lib/messageState";
import { EntityRef } from "@/components/EntityRef";
import { isUuid } from "@/lib/agentDetail";
import { consumeTaskSection } from "@/lib/taskFocus";
import {
  ciState,
  messageTarget,
  prKey,
  statusChipClass,
  timeAgo,
  workItemIsOpen,
  workItemPrs,
  workItemRole,
  workItemRoleLabel,
  type CiState,
  type TaskWorkItem,
  type WorkItemPrState,
} from "@/lib/workItems";

function fmt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function prText(pr: { repo: string | null; pr_number: number | null; pr_url: string }) {
  const m = pr.pr_url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
  const repo = pr.repo ?? m?.[1] ?? null;
  const num = pr.pr_number ?? (m ? Number(m[2]) : null);
  if (num) return `${repo ? repo.split("/").pop() : ""}#${num}`;
  return pr.pr_url.replace(/^https?:\/\//, "");
}

function hasResult(r: TaskWorkItem["result"]): boolean {
  return Boolean(r && typeof r === "object" && Object.keys(r).length > 0);
}

/** One PR row for a work item: the clock-out/check-in report (`result.prs`) merged
 * with the ops.work_item_prs binding (state from the GitHub cache). */
type PanelPr = {
  key: string;
  repo: string | null;
  pr_number: number | null;
  pr_url: string;
  role: string | null;
  branch: string | null;
  state: string | null;
  draft: boolean;
};

function panelPrs(w: TaskWorkItem): PanelPr[] {
  const out = new Map<string, PanelPr>();
  const parse = (url: string) => {
    const m = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i);
    return m ? { repo: m[1], n: Number(m[2]) } : null;
  };
  for (const p of (w.pr_states ?? []) as WorkItemPrState[]) {
    if (!p.url) continue;
    const key = prKey(p.repo, p.number);
    out.set(key, {
      key,
      repo: p.repo,
      pr_number: p.number,
      pr_url: p.url,
      role: p.role,
      branch: p.branch,
      state: p.state,
      draft: p.draft,
    });
  }
  for (const p of workItemPrs(w)) {
    const parsed = parse(p.pr_url);
    const key = prKey(p.repo ?? parsed?.repo, p.pr_number ?? parsed?.n);
    if (out.has(key)) continue;
    out.set(key, {
      key,
      repo: p.repo ?? parsed?.repo ?? null,
      pr_number: p.pr_number ?? parsed?.n ?? null,
      pr_url: p.pr_url,
      role: p.role,
      branch: p.branch,
      state: null,
      draft: false,
    });
  }
  return [...out.values()];
}

const PR_STATE_CHIP: Record<string, string> = {
  open: "chip-warn",
  merged: "chip-ok",
  closed: "chip-off",
};
const CI_CHIP: Record<CiState, string> = {
  passing: "chip-ok",
  failing: "chip-crit",
  pending: "chip-warn",
  none: "chip-off",
};

function PrStateChips({ pr, ci }: { pr: PanelPr; ci: CiState | undefined }) {
  const state = pr.state && pr.state !== "unknown" ? pr.state : null;
  return (
    <>
      {state ? (
        <span
          className={`chip ${PR_STATE_CHIP[state] ?? "chip-off"}`}
          data-testid="task-work-item-pr-state"
        >
          {pr.draft && state === "open" ? "draft" : state}
        </span>
      ) : null}
      {ci && state !== "merged" ? (
        <span className={`chip ${CI_CHIP[ci]}`} data-testid="task-work-item-pr-ci" title="CI checks on the PR head">
          CI {ci}
        </span>
      ) : null}
    </>
  );
}

/** Compose box: message the session working this work item (or its task once closed). */
function MessageAgent({
  item,
  taskId,
  onSent,
}: {
  item: TaskWorkItem;
  taskId: string;
  onSent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const target = messageTarget(item, taskId);
  const who = item.claimed_by_name || "the agent";
  const label = item.short_id || item.id.slice(0, 8);
  const toLabel =
    target.target_type === "work_item"
      ? `${who} on ${label}`
      : `the task ${item.task_short_id ?? ""} (${label} is closed)`.replace("  ", " ");

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      await apiSend(`/cockpit/api/tasks/${encodeURIComponent(taskId)}/messages`, "POST", {
        target_type: target.target_type,
        target: target.target,
        body: text.trim(),
        urgency: urgent ? "urgent" : "normal",
      });
      setText("");
      setUrgent(false);
      setOk("Sent");
      setOpen(false);
      onSent();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="tb-wi-msg-bar">
        <button
          type="button"
          className="tb-btn-s"
          data-testid="task-work-item-message-open"
          onClick={() => setOpen(true)}
        >
          {target.target_type === "work_item" ? "Message agent" : "Message task"}
        </button>
        {ok ? <span className="tb-hint"> {ok}</span> : null}
      </div>
    );
  }
  return (
    <div className="tb-wi-msg" data-testid="task-work-item-message">
      <div className="tb-hint">
        To {toLabel} · {item.task_short_id ? `${item.task_short_id} · ` : ""}
        {label}
      </div>
      <textarea
        className="tb-wi-msg-text"
        rows={3}
        value={text}
        placeholder="e.g. Please check in: where is this at?"
        onChange={(e) => setText(e.target.value)}
        data-testid="task-work-item-message-body"
      />
      <div className="tb-wi-msg-bar">
        <label className="tb-hint">
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> urgent
        </label>
        <button
          type="button"
          className="tb-btn-s"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
          data-testid="task-work-item-message-send"
        >
          {busy ? "Sending…" : "Send"}
        </button>
        <button type="button" className="tb-btn-s" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {err ? <div className="error">{err}</div> : null}
    </div>
  );
}

function MessageRows({ rows }: { rows: TaskMessage[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="tb-wi-msgs" data-testid="task-work-item-messages">
      {rows.map((m) => (
        <li key={m.id}>
          <span className={`chip chip-${messageStateKind(m.state)}`} data-testid="task-work-item-message-state">
            {messageStateLabel({ ...m, channel: m.state === "delivered" ? m.channel : null })}
          </span>{" "}
          {messageChannelLabel(m.channel) && m.state !== "delivered" ? (
            <span className="chip chip-off">via {messageChannelLabel(m.channel)}</span>
          ) : null}{" "}
          <span className="tb-hint">
            {m.from_name ?? m.from_label ?? "the operator"} · {formatPtTimestamp(m.created_at)}
            {m.acked_at ? ` · acked ${formatPtTimestamp(m.acked_at)}` : ""}
          </span>
          <div className="tb-wi-msg-body">{m.body}</div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Task drawer work items (T####### rows + T####### delta): every work item on the
 * task and its escalation subtasks, newest first. The summary row shows role,
 * status, runtime, PR state and start/end; the expanded body keeps the full
 * detail plus "Message agent" (message_send via cockpit_message_send) and the
 * delivery/ack state of messages already sent to that work item.
 */
export function TaskWorkItems({
  items,
  taskId,
}: {
  items: TaskWorkItem[] | undefined;
  taskId?: string | null;
}) {
  const entityDrawer = useEntityDrawerOptional();
  const list = useMemo(() => items ?? [], [items]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [ci, setCi] = useState<Map<string, CiState>>(new Map());
  const [messages, setMessages] = useState<TaskMessage[]>([]);

  const prs = useMemo(() => new Map(list.map((w) => [w.id, panelPrs(w)])), [list]);
  const needsCi = useMemo(
    () => [...prs.values()].some((ps) => ps.some((p) => p.state !== "merged" && p.state !== "closed")),
    [prs],
  );
  const taskIds = useMemo(() => {
    const s = new Set<string>();
    if (taskId) s.add(taskId);
    for (const w of list) if (w.task_id) s.add(w.task_id);
    return [...s];
  }, [list, taskId]);

  // Deep link from an approval card (task_close_ack / needs_joe): scroll here.
  useEffect(() => {
    if (!taskId) return;
    if (consumeTaskSection(taskId, "work-items")) {
      const el = rootRef.current?.querySelector("details.tb-fold") as HTMLDetailsElement | null;
      if (el) el.open = true;
      rootRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [taskId]);

  // CI state for the task's PRs: the read-only task-close-gate `context` pass.
  const loadCi = useCallback(
    (isCancelled: () => boolean = () => false) => {
      if (!taskId || !needsCi) return Promise.resolve();
      return apiGet<MergeGateResult>(`/cockpit/api/tasks/${encodeURIComponent(taskId)}/merge-gate`)
        .then((res) => {
          if (isCancelled()) return;
          const m = new Map<string, CiState>();
          for (const p of res.prs ?? []) m.set(prKey(p.repo, p.number), ciState(p.checks));
          setCi(m);
        })
        .catch(() => {
          /* CI is best-effort; PR links and state still render */
        });
    },
    [taskId, needsCi],
  );

  useEffect(() => {
    let cancelled = false;
    void loadCi(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadCi]);

  const loadMessages = useCallback(async () => {
    const all: TaskMessage[] = [];
    for (const id of taskIds) {
      try {
        const res = await apiGet<{ messages: TaskMessage[] }>(
          `/cockpit/api/tasks/${encodeURIComponent(id)}/messages`,
        );
        all.push(...(res.messages ?? []));
      } catch {
        /* the thread is best-effort; the compose box still works */
      }
    }
    setMessages(all);
  }, [taskIds]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  // T####### — drawer Refresh refetches CI + the message thread in place
  // (the work items themselves arrive fresh via the drawer's own reload).
  useOnDrawerRefresh(() => Promise.all([loadCi(), loadMessages()]));

  const byWorkItem = useMemo(() => {
    const m = new Map<string, TaskMessage[]>();
    for (const msg of messages) {
      if (!msg.work_item_id) continue;
      const arr = m.get(msg.work_item_id) ?? [];
      arr.push(msg);
      m.set(msg.work_item_id, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return m;
  }, [messages]);

  return (
    <div ref={rootRef} id="work-items">
      <TbFold testId="task-work-items" title={<>Work items ({list.length})</>}>
        {list.length === 0 ? (
          <p className="tb-hint">No work items assigned yet.</p>
        ) : (
          <ul className="tb-wi-list" data-testid="task-work-item-list">
            {list.map((w) => {
              const wprs = prs.get(w.id) ?? [];
              const role = w.role ?? workItemRole(w.kind);
              const who = w.claimed_by_name || w.claimed_by || "unclaimed";
              const isOpen = workItemIsOpen(w);
              const msgs = byWorkItem.get(w.id) ?? [];
              const lastMsg = msgs[0];
              const branches = (w.repo_branches ?? []).filter(
                (b) => b && (b.repo_full_name || b.branch),
              );
              return (
                <li key={w.id}>
                  <details className="tb-wi" data-testid="task-work-item" data-role={role}>
                    <summary className="tb-wi-sum">
                      <span className="tb-wi-id">{w.short_id || w.id.slice(0, 8)}</span>
                      <span className="chip chip-off tb-wi-role" data-testid="task-work-item-role">
                        {workItemRoleLabel(role)}
                      </span>
                      <span className={`chip ${statusChipClass(w.status)}`}>{w.status}</span>
                      {w.live ? (
                        <span className="tb-wi-live" title="Lease is live">
                          ● live
                        </span>
                      ) : null}
                      {agentFamily(w.claimed_by_runtime, w.session_kind) !== "agent" ? (
                        <AgentLogo
                          family={agentFamily(w.claimed_by_runtime, w.session_kind)}
                          name={w.claimed_by_name || w.claimed_by}
                          size={18}
                        />
                      ) : null}
                      <span className="tb-wi-who" title={w.claimed_by ?? undefined}>
                        {who}
                      </span>
                      {w.via_escalation && w.task_short_id ? (
                        <span className="tb-wi-kind" title="Escalation subtask">
                          {w.task_short_id}
                        </span>
                      ) : null}
                      {wprs.length === 1 ? (
                        <span className="tb-wi-pr">
                          {prText(wprs[0])}{" "}
                          <PrStateChips pr={wprs[0]} ci={ci.get(wprs[0].key)} />
                        </span>
                      ) : wprs.length > 1 ? (
                        <span className="tb-wi-pr">{wprs.length} PRs</span>
                      ) : null}
                      {lastMsg ? (
                        <span
                          className={`chip chip-${messageStateKind(lastMsg.state)}`}
                          title="Last message to this work item"
                        >
                          msg {messageStateLabel({ ...lastMsg, channel: null }).toLowerCase()}
                        </span>
                      ) : null}
                      {w.current ? <span className="tb-wi-cur">current</span> : null}
                      <span
                        className="tb-wi-age"
                        title={`Started ${fmt(w.claimed_at ?? w.created_at)}${w.ended_at ? ` · ended ${fmt(w.ended_at)}` : ""}`}
                      >
                        {w.ended_at
                          ? `ended ${timeAgo(w.ended_at)}`
                          : `started ${timeAgo(w.claimed_at ?? w.created_at)}`}
                      </span>
                    </summary>
                    <div className="tb-wi-body">
                      <dl className="tb-props">
                        <dt>Work item</dt>
                        {/* T####### §4.1 — was a bare <code>{uuid}</code>. The
                            short_id is the label; the uuid stays in the title
                            for anyone who needs to paste it into a query. */}
                        <dd title={w.id}>
                          <EntityRef
                            table="work_items"
                            id={w.id}
                            label={w.short_id || undefined}
                          />
                        </dd>
                        <dt>Role</dt>
                        <dd>
                          {workItemRoleLabel(role)} <span className="tb-hint">({w.kind})</span>
                        </dd>
                        {w.via_escalation ? (
                          <>
                            <dt>Task</dt>
                            <dd title={w.task_id ?? undefined}>
                              <EntityRef
                                table="tasks"
                                id={w.task_id}
                                label={w.task_short_id || undefined}
                              />{" "}
                              (escalation)
                            </dd>
                          </>
                        ) : null}
                        <dt>Status</dt>
                        <dd>
                          {w.status}
                          {w.live ? " (lease live)" : ""}
                          {w.current ? " · current work item" : ""}
                        </dd>
                        <dt>Runtime</dt>
                        {/* A free-text (pre-runtime-uuid) `claimed_by` has no
                            record to open — EntityRef with a null id renders it
                            as plain text, exactly as AgentLink did. */}
                        <dd title={w.claimed_by ?? undefined}>
                          {w.claimed_by ? (
                            <EntityRef
                              table="agent_runtimes"
                              id={isUuid(w.claimed_by) ? w.claimed_by : null}
                              label={w.claimed_by_name || w.claimed_by}
                            />
                          ) : (
                            "—"
                          )}
                        </dd>
                        <dt>Session</dt>
                        <dd>
                          {w.session_url ? (
                            <a href={w.session_url} target="_blank" rel="noreferrer">
                              {w.session_kind ? `${w.session_kind} session` : "Open session"} ↗
                            </a>
                          ) : (
                            "—"
                          )}
                          {w.runtime_run_id ? (
                            <>
                              {" "}
                              <code>{w.runtime_run_id}</code>
                            </>
                          ) : null}
                        </dd>
                        <dt>Branch</dt>
                        <dd>
                          {branches.length > 0
                            ? branches.map((b, i) => (
                                <div key={`${b.repo_full_name}-${b.branch}-${i}`}>
                                  {b.repo_full_name}
                                  {b.branch ? ` @ ${b.branch}` : ""}
                                </div>
                              ))
                            : w.branch || "—"}
                        </dd>
                        <dt>PRs</dt>
                        <dd>
                          {wprs.length > 0
                            ? wprs.map((p) => (
                                <div key={p.key} data-testid="task-work-item-pr">
                                  <a href={p.pr_url} target="_blank" rel="noreferrer">
                                    {prText(p)} ↗
                                  </a>{" "}
                                  <PrStateChips pr={p} ci={ci.get(p.key)} />
                                  {p.role ? ` · ${p.role}` : ""}
                                  {p.branch ? ` · ${p.branch}` : ""}
                                </div>
                              ))
                            : "—"}
                        </dd>
                        <dt>Source</dt>
                        <dd>
                          {w.source_kind || w.source_ref
                            ? `${w.source_kind ?? "?"} · ${w.source_ref ?? "—"}`
                            : `ref ${w.ref}`}
                        </dd>
                        <dt>Created</dt>
                        <dd>{fmt(w.created_at)}</dd>
                        <dt>Claimed</dt>
                        <dd>{fmt(w.claimed_at)}</dd>
                        <dt>Ended</dt>
                        <dd>{isOpen ? "— (open)" : fmt(w.ended_at ?? w.updated_at)}</dd>
                        <dt>Heartbeat</dt>
                        <dd>
                          {fmt(w.last_heartbeat_at)}
                          {w.lease_ttl_minutes ? ` · lease ${w.lease_ttl_minutes}m` : ""}
                        </dd>
                        <dt>Updated</dt>
                        <dd>{fmt(w.updated_at)}</dd>
                        {w.run_id ? (
                          <>
                            <dt>Job run</dt>
                            <dd>
                              <code>{w.run_id}</code>
                            </dd>
                          </>
                        ) : null}
                        {w.gap_type ? (
                          <>
                            <dt>Gap</dt>
                            <dd>{w.gap_type}</dd>
                          </>
                        ) : null}
                        {w.error ? (
                          <>
                            <dt>Error</dt>
                            <dd className="binding-bad">{w.error}</dd>
                          </>
                        ) : null}
                      </dl>
                      {taskId ? (
                        <MessageAgent item={w} taskId={taskId} onSent={() => void loadMessages()} />
                      ) : null}
                      <MessageRows rows={msgs} />
                      {hasResult(w.result) ? (
                        <details className="tb-wi-result">
                          <summary>Result payload</summary>
                          <pre>{JSON.stringify(w.result, null, 2)}</pre>
                        </details>
                      ) : null}
                      {entityDrawer ? (
                        <button
                          type="button"
                          className="tb-btn-s"
                          style={{ marginTop: "0.5rem" }}
                          onClick={() => entityDrawer.openEntity("work_items", w.id)}
                        >
                          Open work item →
                        </button>
                      ) : null}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </TbFold>
    </div>
  );
}
