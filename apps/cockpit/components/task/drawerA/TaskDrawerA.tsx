"use client";

import "@/app/task-drawer-a.css";

import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { ActionsTab, type DrawerActionId } from "@/components/task/drawerA/ActionsTab";
import { ActivityTab } from "@/components/task/drawerA/ActivityTab";
import { ChatsTab } from "@/components/task/drawerA/ChatsTab";
import { FilesTab } from "@/components/task/drawerA/FilesTab";
import { Icon } from "@/components/task/drawerA/icons";
import { MessagesTab } from "@/components/task/drawerA/MessagesTab";
import { SessionsTab } from "@/components/task/drawerA/SessionsTab";
import { useTaskDrawerSources } from "@/components/task/drawerA/useTaskDrawerSources";
import { STAGE_LABEL } from "@/components/task/taskExecutionLabels";
import { useTaskExecutionReads } from "@/components/task/useTaskExecutionReads";
import { apiGet } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import { hasPermittedAction } from "@/lib/execution/permittedActions";
import { nextActorLabel, nextActorReasonText } from "@/lib/execution/nextActor";
import type { TaskStage } from "@/lib/execution/types";
import { shortIdLabel } from "@/lib/shortId";
import { peekTaskChat } from "@/lib/task/pendingChat";
import {
  buildTimeline,
  ptStamp,
  roleLabel,
  upNextRows,
  workItemLabel,
  type TlEvidence,
} from "@/lib/task/drawerTimeline";
import type { Task } from "@/lib/types";
import type { TaskWorkItem } from "@/lib/workItems";
import { workItemIsOpen } from "@/lib/workItems";

const TABS = ["Activity", "Chats", "Messages", "Sessions", "Files", "Actions"] as const;
type TabName = (typeof TABS)[number];

type Props = {
  task: Task;
  workItems: TaskWorkItem[];
  prUrl: string | null;
  projectName: string | null;
  runtimes: AgentRuntime[];
  assigneeLabel: string;
  verifierLabel: string;
  reviewerLabel: string;
  refreshKey: number;
  busy: boolean;
  /** Refresh / pin / dismiss controls — null when EntityDrawer owns the chrome. */
  chrome: ReactNode;
  /** Extra Details-pane content (Related panel). */
  details?: ReactNode;
  onEdit: () => void;
  onPromote: () => Promise<void> | void;
  onReassign: (assigneeType: string, assigneeId: string) => Promise<void> | void;
  onOverride: (stage: TaskStage, note: string) => Promise<void> | void;
  onCloseTask: () => Promise<void> | void;
  onCancelTask: (reason: string) => Promise<void> | void;
};

/**
 * Cockpit task drawer — Concept A (T#######, the operator approved 2026-12-25).
 * Six tabs: Activity, Chats, Messages, Sessions, Files, Actions. Mounted on
 * the task-first path only (feature.cockpit_task_first); flag defaults
 * unchanged. Every write goes through the existing Cockpit routes.
 */
export function TaskDrawerA(props: Props) {
  const { task, workItems, prUrl, refreshKey } = props;
  const router = useRouter();
  const entityDrawer = useEntityDrawerOptional();
  const goose = useGooseOptional();
  const reads = useTaskExecutionReads(task.id, refreshKey);
  // T#######: passing the Goose turn status lets the hook re-read the chats
  // when a question sent from this task's Goose bar finishes.
  const sources = useTaskDrawerSources(task.id, refreshKey, goose?.enabled ? goose.chatStatus : "ready");
  const summary = reads.detail;

  // T#######: the desk drawer can open this drawer straight on a Chats entry.
  const [initialChat] = useState<string | null>(() => peekTaskChat(task.id));
  const [tab, setTab] = useState<TabName>(initialChat ? "Chats" : "Activity");
  const [details, setDetails] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(initialChat);
  const [composing, setComposing] = useState(false);
  const [highlightMsg, setHighlightMsg] = useState<string | null>(null);
  const [actionPane, setActionPane] = useState<DrawerActionId | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const evidence = useMemo<TlEvidence[]>(
    () =>
      (summary?.evidence ?? []).filter(
        (e): e is TlEvidence =>
          !!e && typeof e === "object" && typeof (e as TlEvidence).kind === "string",
      ),
    [summary],
  );

  const entries = useMemo(
    () =>
      buildTimeline({
        history: reads.historyItems,
        activities: sources.activities.rows,
        messages: sources.messages.rows,
        threads: sources.threads.rows,
        files: sources.files.rows,
        workItems,
        source: sources.source.value,
      }),
    [
      reads.historyItems,
      sources.activities.rows,
      sources.messages.rows,
      sources.threads.rows,
      sources.files.rows,
      workItems,
      sources.source.value,
    ],
  );

  const upNext = useMemo(
    () =>
      upNextRows(summary?.expected_steps ?? [], {
        qa: props.verifierLabel !== "—" ? props.verifierLabel : null,
        review: props.reviewerLabel !== "—" ? props.reviewerLabel : null,
        final_review: summary?.final_review?.reviewer?.label || null,
        human_close: null,
      }),
    [summary, props.verifierLabel, props.reviewerLabel],
  );

  // The work item a Message reaches: the current open one, else the newest open one.
  const openItems = workItems.filter((w) => workItemIsOpen(w));
  const messageTarget =
    openItems.find((w) => w.current) ?? openItems[0] ?? null;
  const liveItem =
    openItems.find((w) => w.current && w.session_url) ?? openItems.find((w) => w.session_url) ?? null;
  const canMessage = summary ? hasPermittedAction(summary, "message") : false;
  const viewPr =
    prUrl ??
    (evidence.find((e) => e.kind === "pr" && /^https?:\/\//.test(e.id))?.id ?? null);

  const stage = (summary?.stage ?? task.status) as TaskStage;
  const stageText = STAGE_LABEL[stage] ?? stage;
  const statusLine = summary?.next_actor
    ? `${stageText} · ${nextActorLabel(summary.next_actor)}${
        summary.next_actor.reason ? ` — ${nextActorReasonText(summary.next_actor.reason)}` : ""
      }`
    : `${stageText} · ${summary?.delivery_owner?.label ?? props.assigneeLabel}`;

  const pendingGates = (summary?.expected_steps ?? []).filter(
    (s) => s === "qa" || s === "review" || s === "final_review",
  );
  const closeWarning =
    pendingGates.length > 0
      ? `${pendingGates.map((g) => (g === "qa" ? "QA" : g === "review" ? "Review" : "Final review")).join(" and ")} still pending.`
      : null;

  function goTab(next: TabName) {
    setDetails(false);
    setTab(next);
    if (next !== "Chats") setThreadId(null);
    if (next !== "Actions") setActionPane(null);
    if (next !== "Messages") setHighlightMsg(null);
  }

  function openSession(url: string) {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function openFile(fileId: string) {
    setOpenError(null);
    try {
      const res = await apiGet<{ url: string }>(`/cockpit/api/files/${encodeURIComponent(fileId)}/url`);
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : String(e));
    }
  }

  function openActivity(id: string) {
    if (entityDrawer) entityDrawer.openEntity("activities", id);
    else router.push(`/timeline?open=activities:${id}`);
  }

  // T#######: the source entry opens its record (a meeting opens the activity).
  function openRecord(table: string, id: string) {
    if (entityDrawer) entityDrawer.openEntity(table, id);
    else router.push(`/timeline?open=${encodeURIComponent(table)}:${encodeURIComponent(id)}`);
  }

  function openDecision() {
    const approvalId = summary?.pending_decisions?.[0]?.approval_id;
    router.push(approvalId ? `/approvals?open=approvals:${approvalId}` : "/approvals");
  }

  // The Goose bar on this task: a new question, or Continue on the Main chat entry.
  const newGooseChat =
    goose?.enabled && entityDrawer
      ? () => entityDrawer.openEntity("tasks", task.id, { goose: "chat" })
      : undefined;

  const sourceErrors = [
    sources.activities.error && `Email / calendar: ${sources.activities.error}`,
    sources.threads.error && `Goose chats: ${sources.threads.error}`,
    sources.messages.error && `Messages: ${sources.messages.error}`,
    sources.files.error && `Files: ${sources.files.error}`,
    sources.source.error && `Source: ${sources.source.error}`,
    reads.historyError && `Work history: ${reads.historyError}`,
  ].filter((x): x is string => Boolean(x));

  const counts: Partial<Record<TabName, number>> = {
    Chats: sources.threads.rows.length,
    Messages: sources.messages.rows.length,
    Sessions: workItems.length,
    Files: new Set(sources.files.rows.map((f) => f.file_id)).size + evidence.filter((e) => e.kind === "file").length,
  };

  return (
    <div className="tda" data-testid="task-drawer-a">
      <header className="tda-head">
        <div className="tda-apart tda-meta">
          <div className="tda-line tda-crumb">
            <Icon name="grid" size={14} />
            Tasks
            <Icon name="right" size={11} />
            <span className="tda-mono">{shortIdLabel(task.short_id) ?? task.id.slice(0, 8)}</span>
          </div>
          <div className="tda-line">
            <button
              type="button"
              className="tda-link"
              aria-pressed={details}
              onClick={() => setDetails((v) => !v)}
              data-testid="tda-details"
            >
              <Icon name="info" size={14} /> Details
            </button>
            {props.chrome}
          </div>
        </div>
        <h1>{task.title}</h1>
        <div className="tda-apart tda-status">
          <span className="tda-line">
            <span className={`tda-dot${liveItem?.live ? "" : " is-idle"}`} />
            {statusLine}
          </span>
          {liveItem?.session_url ? (
            <button
              type="button"
              className="tda-link"
              onClick={() => openSession(liveItem.session_url!)}
              data-testid="tda-live-session"
              title={`${roleLabel(liveItem.role, liveItem.kind)} · ${workItemLabel(liveItem)}`}
            >
              {liveItem.live ? "Live session" : "Open session"} <Icon name="arrow" size={14} />
            </button>
          ) : null}
        </div>
      </header>

      <nav className="tda-nav" aria-label="Task sections">
        {TABS.map((name) => (
          <button
            type="button"
            key={name}
            aria-pressed={!details && tab === name}
            onClick={() => goTab(name)}
            data-tab={name}
          >
            {name}
            {counts[name] ? <span className="tda-count">{counts[name]}</span> : null}
          </button>
        ))}
      </nav>

      {openError ? <p className="tda-error">{openError}</p> : null}

      {details ? (
        <DetailsPane {...props} summaryFindings={summary?.findings_latest ?? null} onBack={() => setDetails(false)} />
      ) : null}

      {!details && tab === "Activity" ? (
        <ActivityTab
          entries={entries}
          upNext={upNext}
          loading={reads.historyLoading || sources.activities.loading}
          historyIncomplete={!reads.historyComplete}
          errors={sourceErrors}
          onLoadMore={reads.historyCursor ? reads.loadMoreHistory : undefined}
          loadingMore={reads.historyLoading}
          onOpenThread={(id) => {
            goTab("Chats");
            setThreadId(id);
          }}
          onOpenMessage={(id) => {
            goTab("Messages");
            setHighlightMsg(id);
          }}
          onOpenActivity={openActivity}
          onOpenSession={openSession}
          onOpenFile={(id) => void openFile(id)}
          onOpenRecord={openRecord}
        />
      ) : null}

      {!details && tab === "Chats" ? (
        <ChatsTab
          taskId={task.id}
          taskTitle={task.title}
          threads={sources.threads.rows}
          mainChat={sources.mainChat}
          loading={sources.threads.loading}
          error={sources.threads.error}
          threadId={threadId}
          onSelectThread={setThreadId}
          onBackToActivity={() => goTab("Activity")}
          onNewChat={newGooseChat}
          onReplied={() => void sources.reloadThreads()}
        />
      ) : null}

      {!details && tab === "Messages" ? (
        <MessagesTab
          taskId={task.id}
          messages={sources.messages.rows}
          workItems={workItems}
          target={messageTarget}
          canMessage={canMessage}
          composing={composing}
          onComposingChange={setComposing}
          highlightId={highlightMsg}
          error={sources.messages.error}
          onSent={() => void sources.reloadMessages()}
          onOpenSession={openSession}
          onBackToActivity={() => goTab("Activity")}
        />
      ) : null}

      {!details && tab === "Sessions" ? (
        <SessionsTab workItems={workItems} onOpenSession={openSession} />
      ) : null}

      {!details && tab === "Files" ? (
        <FilesTab
          taskId={task.id}
          domain={task.domain}
          files={sources.files.rows}
          evidence={evidence}
          error={sources.files.error}
          onOpenFile={(id) => void openFile(id)}
          onUploaded={() => void sources.reloadFiles()}
        />
      ) : null}

      {!details && tab === "Actions" ? (
        <ActionsTab
          summary={summary}
          currentStage={stage}
          prUrl={viewPr}
          runtimes={props.runtimes}
          currentAssigneeKey={`${task.assignee_type}:${task.assignee_id}`}
          currentAssigneeLabel={props.assigneeLabel}
          messageTargetLabel={messageTarget ? workItemLabel(messageTarget) : "task"}
          closeWarning={closeWarning}
          busy={props.busy}
          pane={actionPane}
          onPaneChange={setActionPane}
          onChat={() => goTab("Chats")}
          onMessage={() => {
            goTab("Messages");
            setComposing(true);
          }}
          onEdit={props.onEdit}
          onOpenDecision={openDecision}
          onPromote={props.onPromote}
          onReassign={props.onReassign}
          onOverride={props.onOverride}
          onCloseTask={props.onCloseTask}
          onCancelTask={props.onCancelTask}
        />
      ) : null}
    </div>
  );
}

function DetailsPane({
  task,
  projectName,
  assigneeLabel,
  verifierLabel,
  reviewerLabel,
  details,
  summaryFindings,
  onBack,
}: Props & {
  summaryFindings: { stage: string; outcome: string; summary: string } | null;
  onBack: () => void;
}) {
  const rows: Array<[string, string]> = [
    ["Project", projectName ?? "—"],
    ["Stage", STAGE_LABEL[task.status as TaskStage] ?? task.status],
    ["Delivery", assigneeLabel || "—"],
    ["QA", verifierLabel],
    ["Review", reviewerLabel],
    ["Close approval", task.human_approval_to_close ? "the operator" : "Automatic on green"],
    ["Domain", task.domain],
    ["Due", task.due_date ? ptStamp(task.due_date) : "—"],
    ["Created", `${ptStamp(task.created_at)} PT`],
  ];
  return (
    <div className="tda-pane" data-testid="tda-details-pane">
      <div className="tda-apart tda-return">
        <button type="button" className="tda-link" onClick={onBack}>
          <Icon name="back" /> Back
        </button>
        <span className="tda-label">Details</span>
      </div>
      <h2>What needs to change</h2>
      <p style={{ whiteSpace: "pre-wrap" }}>{task.description || "No description."}</p>
      {summaryFindings ? (
        <div className="tda-notice">
          <b>
            {summaryFindings.stage.toUpperCase()} {summaryFindings.outcome}:
          </b>{" "}
          {summaryFindings.summary}
        </div>
      ) : null}
      {task.stuck_reason ? <div className="tda-notice">Stuck: {task.stuck_reason}</div> : null}
      <div className="tda-group">
        {rows.map(([k, v]) => (
          <div className="tda-props tda-apart" key={k}>
            <span>{k}</span>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {details ? <div className="tda-group">{details}</div> : null}
    </div>
  );
}
