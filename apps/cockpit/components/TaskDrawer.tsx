"use client";

import { DomainChip } from "@/components/DomainChip";
import { useDomains } from "@/components/DomainsProvider";
import { useEffect, useState } from "react";
import {
  DrawerRefreshButton,
  DrawerRefreshTickContext,
  useDrawerRefresh,
  useDrawerRefreshTick,
  useOnDrawerRefresh,
} from "@/components/ui/DrawerRefresh";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntitySelect } from "@/components/EntitySelect";
import { TaskActivities } from "@/components/TaskActivities";
import { TaskApprovals } from "@/components/TaskApprovals";
import { TaskComments } from "@/components/TaskComments";
import { TaskMessages } from "@/components/TaskMessages";
import {
  TaskEditForm,
  type TaskEditLinks,
  type TaskTagOption,
} from "@/components/TaskEditForm";
import { TaskFiles } from "@/components/TaskFiles";
import { TaskKicksOff } from "@/components/ApprovalKicksOff";
import { taskWaitingBadge } from "@/lib/kicksOff";
import { bounceStageLabel, taskBounce } from "@/lib/bounceMarker";
import { TaskUpdates } from "@/components/TaskUpdates";
import { TaskWorkItems } from "@/components/TaskWorkItems";
import { ApiRequestError, apiGet, apiSend } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import {
  OWNER_USER_ID,
  type DispatchRoute,
  type Task,
  type TaskRelative,
  type TaskStatus,
} from "@/lib/types";
import { EntityRef } from "@/components/EntityRef";
import { RelatedPanel } from "@/components/RelatedPanel";
import { isUuid } from "@/lib/agentDetail";
import { shortIdLabel } from "@/lib/shortId";
import { DrawerPinButton } from "@/components/DrawerPinButton";
import {
  recordRecent,
  relabelPinnedItem,
  relabelRecentItem,
} from "@/components/navItemsStore";
import { useDrawerRecentLabel } from "@/components/drawerRecentLabel";
import { taskNavLabel, taskPinHref } from "@/lib/navPrefs";
import type { TaskWorkItem } from "@/lib/workItems";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import { TaskDrawerA } from "@/components/task/drawerA/TaskDrawerA";
import type { TaskStage } from "@/lib/execution/types";

type TaskDetail = {
  task: Task;
  parent_task?: TaskRelative | null;
  child_tasks?: TaskRelative[];
  account: { id: string; name: string | null } | null;
  project: { id: string; name: string | null } | null;
  links?: TaskEditLinks;
  tags?: TaskTagOption[];
  available_tags?: TaskTagOption[];
  runtime_name: string | null;
  pr_url: string | null;
  session_url: string | null;
  session_live: boolean;
  session_kind?: string | null;
  cloud_session_href?: string | null;
  /** T#######: every work item assigned to the task, newest first. */
  work_items?: TaskWorkItem[];
  route?: DispatchRoute | null;
};

const EMPTY_LINKS: TaskEditLinks = {
  account: null,
  contact: null,
  deal: null,
  campaign: null,
};

const STAGE_ORDER: TaskStatus[] = [
  "backlog",
  "todo",
  "doing",
  "qa",
  "review",
  "stuck",
  "done",
];

const STAGE_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  qa: "QA",
  review: "Review",
  stuck: "Stuck",
  done: "Done",
  cancelled: "Cancelled",
};

const STAGE_HINT: Record<TaskStatus, string> = {
  backlog: "Idle roadmap item — nothing runs until promoted.",
  todo: "Promoting fires the project's agent runtime immediately (dispatch).",
  doing: "Agent is working — a live session is attached.",
  qa: "Submitted — the QA runtime (Tester) runs qa-testing first; a pass hands it to the reviewer.",
  review: "QA passed (or none set) — the reviewer checks it, then it waits on your approval to close.",
  stuck: "Flagged for you — resume to Todo when the blocker clears, or close it directly if it's actually done.",
  done: "Closed. Click any earlier stage to reopen.",
  cancelled: "Cancelled.",
};

/**
 * Stage moves wired to real RPCs — never a bare status PATCH.
 * See 2026-07-31_tasks-board-trello-mockup.html #3 + 2026-08-10 task drawer progress.
 *
 * T#######: "Done" is offered from every non-terminal status.
 * T#######: the stage pill does not call task_human_move for Done (that RPC
 * cannot target done). doMoveToDone uses the close path (task_request_close).
 */
function nextValidStages(task: Task): TaskStatus[] {
  // T#######: a human can move a task to any of the five stages from any
  // non-terminal status (never stranded in review).
  if (task.status === "done" || task.status === "cancelled") {
    // Done/Cancelled → any earlier stage (task_reopen).
    return ["backlog", "todo", "doing", "review", "stuck"];
  }
  // "qa" is never a human move target — humans use Pass / Bounce instead (T#######).
  const out: TaskStatus[] = ["backlog", "todo", "doing", "review", "done"];
  if (task.status === "stuck") return out; // stuck is never a dead end either
  return out.filter((s) => s !== task.status);
}

/** Any non-terminal status — Done and Cancel are both offered from here (T#######). */
function isCancellable(status: TaskStatus): boolean {
  return (
    status === "backlog" ||
    status === "todo" ||
    status === "doing" ||
    status === "qa" ||
    status === "review" ||
    status === "stuck"
  );
}

/** T#######: has the task's `metadata.review_passes` recorded this stage? (`verify` = legacy QA key.)
 * Mirrors task_review_verdict's hand-on rule so the Pass button names where the task goes next. */
function reviewPassed(task: Task, stage: "qa" | "review"): boolean {
  const rp = (task.metadata as Record<string, unknown> | null | undefined)?.review_passes;
  if (!rp || typeof rp !== "object") return false;
  const keys = Object.keys(rp as Record<string, unknown>);
  return stage === "qa" ? keys.includes("qa") || keys.includes("verify") : keys.includes("review");
}

function canMarkStuck(status: TaskStatus): boolean {
  return status === "todo" || status === "doing";
}

function relText(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function TaskRelRow({
  rel,
  label,
  onOpen,
}: {
  rel: TaskRelative;
  label: string;
  onOpen: () => void;
}) {
  const isEsc = rel.task_type === "escalation";
  const open = rel.status !== "done" && rel.status !== "cancelled";
  const kind = relText(rel.escalation?.kind);
  const resolution = relText(rel.escalation?.resolution);
  const outcome = relText(rel.escalation?.outcome);
  return (
    <button type="button" className="tb-lrow" onClick={onOpen}>
      <span
        className="tb-ic"
        style={{
          background: "var(--accent-dim)",
          color: "var(--accent)",
          border: "1px solid var(--accent)",
        }}
      >
        T
      </span>
      <span style={{ minWidth: 0 }}>
        <span className="tb-lt">
          {label}
          {isEsc && kind ? ` · ${kind}` : ""}
        </span>
        <span className="tb-ln">
          <span className="mono" style={{ opacity: 0.6, marginRight: 6 }}>
            {shortIdLabel(rel.short_id) || rel.id.slice(0, 8)}
          </span>
          {rel.title}
        </span>
        {isEsc && !open && (resolution || outcome) ? (
          <span className="tb-lt" style={{ textTransform: "none" }}>
            {outcome ? `${outcome}: ` : ""}
            {resolution ?? ""}
          </span>
        ) : null}
      </span>
      <span
        className={isEsc && open ? "chip chip-gap" : "chip"}
        style={{ marginLeft: "auto" }}
      >
        {STAGE_LABEL[rel.status] ?? rel.status}
      </span>
      <span className="tb-arw">→</span>
    </button>
  );
}

export function TaskDrawer({
  taskId,
  runtimes: runtimesProp,
  onClose,
  onChanged,
  embedded = false,
}: {
  taskId: string | null;
  runtimes?: AgentRuntime[];
  onClose: () => void;
  onChanged: () => void;
  /** Body-only — EntityDrawer already owns backdrop / chrome. */
  embedded?: boolean;
}) {
  const entityDrawer = useEntityDrawerOptional();
  const taskFirst = useTaskFirst();
  const { activeDomainOptions, allDomainOptions } = useDomains();
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>(runtimesProp ?? []);
  const [data, setData] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [prField, setPrField] = useState<string | null>(null);
  const [prUrlInput, setPrUrlInput] = useState("");
  const [stuckField, setStuckField] = useState(false);
  const [bounceField, setBounceField] = useState(false);
  const [bounceNote, setBounceNote] = useState("");
  const [stuckReasonInput, setStuckReasonInput] = useState("");
  const [cancelField, setCancelField] = useState(false);
  const [cancelReasonInput, setCancelReasonInput] = useState("");
  const [editing, setEditing] = useState(false);
  const [reviewClosePrompt, setReviewClosePrompt] = useState<{
    message: string;
    pending: Array<{ role: string; runtime_name?: string }>;
    closeNote: string;
  } | null>(null);

  const load = async (id: string, silent = false) => {
    // `silent` (drawer Refresh): keep the task on screen while the fresh copy
    // loads, so the body never unmounts mid-refresh.
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await apiGet<TaskDetail>(`/cockpit/api/tasks/${id}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (runtimesProp && runtimesProp.length > 0) {
      setRuntimes(runtimesProp);
      return;
    }
    if (!embedded) return;
    let cancelled = false;
    void apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes")
      .then((res) => {
        if (!cancelled) setRuntimes(res.runtimes || []);
      })
      .catch(() => {
        if (!cancelled) setRuntimes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [embedded, runtimesProp]);

  useEffect(() => {
    setPrField(null);
    setPrUrlInput("");
    setStuckField(false);
    setBounceField(false);
    setStuckReasonInput("");
    setCancelField(false);
    setCancelReasonInput("");
    setEditing(false);
    setReviewClosePrompt(null);
    if (!taskId) {
      setData(null);
      return;
    }
    void load(taskId);
  }, [taskId]);

  // T####### — standalone: this drawer's own Refresh control drives the tick.
  // Embedded in EntityDrawer: the host's control drives it (parent context).
  const parentTick = useDrawerRefreshTick();
  const { tick: ownTick, refreshing, refresh } = useDrawerRefresh({
    onRefresh: () => (taskId ? load(taskId, true) : undefined),
  });
  useOnDrawerRefresh(() => (embedded && taskId ? load(taskId, true) : undefined));
  const refreshTick = embedded ? parentTick : ownTick;

  useEffect(() => {
    if (!taskId) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [taskId, onClose]);

  // New UI Pinned / Recent (T#######): a task opened in the standalone drawer
  // is a recent item and can be pinned, like any record in EntityDrawer.
  // /tasks?open=<taskId> is the deep link TasksBoard reads on load. Embedded
  // (inside EntityDrawer) the outer drawer already records and pins it.
  const pinHref = taskId && !embedded ? taskPinHref(taskId) : null;
  // T#######: "T####### Title" (number, space, title), from the loaded task.
  const pinLabel = data?.task
    ? taskNavLabel(shortIdLabel(data.task.short_id), data.task.title)
    : "";
  useEffect(() => {
    if (!pinHref) return;
    recordRecent({ href: pinHref, label: "Task" });
  }, [pinHref]);
  useEffect(() => {
    if (pinHref && pinLabel) {
      relabelRecentItem(pinHref, pinLabel);
      relabelPinnedItem(pinHref, pinLabel);
    }
  }, [pinHref, pinLabel]);
  // Embedded in EntityDrawer: hand the same label to the host, which owns the
  // Recent / Pinned entry. Fires whenever the task finishes loading, however
  // slowly — no timer to miss.
  const reportHostLabel = useDrawerRecentLabel();
  useEffect(() => {
    if (embedded && pinLabel && reportHostLabel) reportHostLabel(pinLabel);
  }, [embedded, pinLabel, reportHostLabel]);

  if (!taskId) return null;

  const t = data?.task;

  async function finishCloseAfterSuccess() {
    onChanged();
    if (taskId) await load(taskId);
  }

  async function postTaskClose(note: string, waiveReviewGates = false) {
    if (!taskId) return;
    await apiSend(`/cockpit/api/tasks/${taskId}/close`, "POST", {
      note,
      waive_review_gates: waiveReviewGates,
    });
    setReviewClosePrompt(null);
    await finishCloseAfterSuccess();
  }

  /** Returns `prompt` when QA/review gates block close and the owner-override UI was opened. */
  async function attemptTaskClose(note: string): Promise<"ok" | "prompt"> {
    if (!taskId) return "ok";
    try {
      await postTaskClose(note, false);
      return "ok";
    } catch (e) {
      if (e instanceof ApiRequestError && e.reviewPending?.can_override) {
        const gates = e.reviewPending.gates as {
          pending?: Array<{ role: string; runtime_name?: string }>;
        } | null;
        const pending = Array.isArray(gates?.pending) ? gates.pending : [];
        setReviewClosePrompt({
          message: e.reviewPending.message,
          pending,
          closeNote: note,
        });
        return "prompt";
      }
      throw e;
    }
  }

  /** Assignee is backlog/todo-only (PATCH 409 past that). Project is always editable. */
  const routingEditable = t ? t.status === "backlog" || t.status === "todo" : false;

  async function doPromote() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/promote`, "POST", {
        domain: t.domain,
        note: "Promoted via Tasks board",
      });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doRequestReview() {
    if (!t || !prUrlInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/request-close`, "POST", {
        pr_url: prUrlInput.trim(),
        note: "Doing → review, via Tasks board",
      });
      setPrField(null);
      setPrUrlInput("");
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doApproveReview() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/approve-review`, "POST", {
        note: "Approved via Tasks board",
      });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doMarkStuck() {
    if (!t || !stuckReasonInput.trim()) return;
    // Done → stuck is a reopen (not the todo/doing stuck RPC).
    if (t.status === "done") {
      void doReopen("stuck", stuckReasonInput.trim());
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/stuck`, "POST", {
        reason: stuckReasonInput.trim(),
      });
      setStuckField(false);
      setStuckReasonInput("");
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doStart() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/start`, "POST", {});
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doResume() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/resume`, "POST", {
        note: "Resumed via Tasks board",
      });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doDemote() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/demote`, "POST", {});
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doReopen(
    toStatus: "backlog" | "todo" | "doing" | "review" | "stuck",
    note?: string,
  ) {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/reopen`, "POST", {
        to_status: toStatus,
        note: note || undefined,
      });
      setStuckField(false);
      setStuckReasonInput("");
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Human move between non-terminal stages (T#######) — task_human_move RPC. */
  async function doHumanMove(toStatus: "backlog" | "todo" | "doing" | "review") {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/move`, "POST", {
        to_status: toStatus,
      });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** QA/review stage verdict (T#######; T#######) — task_review_verdict RPC. */
  async function doVerdict(verdict: "pass" | "bounce") {
    if (!t) return;
    if (verdict === "bounce" && !bounceNote.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/review-verdict`, "POST", {
        verdict,
        note: verdict === "bounce" ? bounceNote.trim() : undefined,
      });
      setBounceField(false);
      setBounceNote("");
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doComplete() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/complete`, "POST", {});
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Stage move to Done. task_human_move cannot target done — that RPC is
   * backlog|todo|doing|review only. This is the close path (task_request_close
   * via /close). Review that already has a pending close ack approves it;
   * review with no ack (human-moved in) falls through to the same close path.
   */
  async function doMoveToDone() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      if (t.status === "review") {
        try {
          await apiSend(`/cockpit/api/tasks/${t.id}/approve-review`, "POST", {
            note: "Approved via Tasks board",
          });
          onChanged();
          await load(t.id);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (!/task_close_ack/i.test(msg)) throw e;
          const r = await attemptTaskClose("Closed via Tasks board");
          if (r === "prompt") return;
        }
      } else {
        const r = await attemptTaskClose("Closed via Tasks board");
        if (r === "prompt") return;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Close-gated done, from stuck (T#######). Mints a task_close_ack approval
   * and self-approves it in the same gesture (closeTaskAsJoe) — the same
   * mechanism the review→done "Approve → Done" button uses on a task that has
   * no PR to attach, just applied from stuck instead of doing. Never a bare
   * status PATCH — always the real RPC + approval trail.
   */
  async function doCloseGated() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      const r = await attemptTaskClose("Closed via Tasks board (stuck → done)");
      if (r === "prompt") return;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmReviewCloseOverride() {
    if (!reviewClosePrompt) return;
    setBusy(true);
    setError(null);
    try {
      await postTaskClose(reviewClosePrompt.closeNote, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Direct, ungated cancel (T#######) — backlog|todo|doing|review|stuck ->
   * cancelled, in one call, regardless of human_approval_to_close. Never a
   * bare status PATCH — always the real task_cancel RPC. Reason is optional.
   */
  async function doCancel(reasonArg?: string) {
    if (!t) return;
    const reason = (reasonArg ?? cancelReasonInput).trim();
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/cancel`, "POST", {
        reason: reason || undefined,
      });
      setCancelField(false);
      setCancelReasonInput("");
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Concept A Override move (T#######): the user picked a permitted stage and
   * confirmed. Same RPCs as the stage pill — never a bare status PATCH:
   * terminal → task_reopen; → stuck → task_stuck (reason required);
   * stuck → todo → task_resume; otherwise task_human_move.
   */
  async function doOverrideMove(stage: TaskStage, note: string) {
    if (!t || stage === t.status) return;
    if (t.status === "done" || t.status === "cancelled") {
      if (stage === "backlog" || stage === "todo" || stage === "doing" || stage === "review" || stage === "stuck") {
        await doReopen(stage, note || undefined);
      }
      return;
    }
    if (stage === "stuck") {
      if (!note.trim()) return;
      setBusy(true);
      setError(null);
      try {
        await apiSend(`/cockpit/api/tasks/${t.id}/stuck`, "POST", { reason: note.trim() });
        onChanged();
        await load(t.id);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (stage === "todo" && t.status === "stuck") {
      await doResume();
      return;
    }
    if (stage === "backlog" || stage === "todo" || stage === "doing" || stage === "review") {
      await doHumanMove(stage);
    }
  }

  /** Concept A Reassign: the same task PATCH the Edit form sends (backlog/todo only, server-enforced). */
  async function doReassign(assigneeType: string, assigneeId: string) {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}`, "PATCH", {
        assignee_type: assigneeType,
        assignee_id: assigneeId,
      });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doArchive() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}/archive`, "POST", {});
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Inline domain flip from Properties — same PATCH as Edit, no full form. */
  async function doSetDomain(next: string) {
    if (!t || next === t.domain) return;
    if (!allDomainOptions().includes(next)) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}`, "PATCH", { domain: next });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Clears hidden_until — same inline-PATCH pattern as doSetDomain above. */
  async function doUnhide() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}`, "PATCH", { hidden_until: null });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doSetProject(next: string) {
    if (!t || !next || next === t.project_id) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/cockpit/api/tasks/${t.id}`, "PATCH", { project_id: next });
      onChanged();
      await load(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function onStageClick(stage: TaskStatus) {
    if (!t || stage === t.status) return;
    if (!nextValidStages(t).includes(stage)) return;
    if (t.status === "done" || t.status === "cancelled") {
      if (
        stage === "backlog" ||
        stage === "todo" ||
        stage === "doing" ||
        stage === "review" ||
        stage === "stuck"
      ) {
        void doReopen(stage);
      }
      return;
    }
    if (stage === "review" && t.status !== "doing") {
      void doHumanMove("review"); // T#######: no PR gate on a human move
      return;
    }
    if (stage === "review") {
      setPrField("open");
      return;
    }
    if (stage === "backlog") {
      if (t.status === "todo") {
        void doDemote();
        return;
      }
      void doHumanMove("backlog");
      return;
    }
    if (stage === "todo") {
      if (t.status === "stuck") {
        void doResume();
        return;
      }
      if (t.status === "backlog") {
        void doPromote();
        return;
      }
      void doHumanMove("todo"); // fires dispatch via the todo status trigger
      return;
    }
    if (stage === "doing") {
      if (t.status === "todo") {
        void doStart();
        return;
      }
      void doHumanMove("doing");
      return;
    }
    if (stage === "done") {
      // Not task_human_move — Done goes through task_request_close (/close).
      void doMoveToDone();
    }
  }

  const assigneeLabel = t
    ? t.assignee_type === "user"
      ? t.assignee_id === OWNER_USER_ID
        ? "Me"
        : `User ${t.assignee_id.slice(0, 8)}…`
      : data?.runtime_name ||
        runtimes.find((r) => r.id === t.assignee_id)?.name ||
        `Agent ${t.assignee_id.slice(0, 8)}…`
    : "";

  const verifierLabel =
    t && t.verifier_id
      ? t.verifier_type === "user"
        ? t.verifier_id === OWNER_USER_ID
          ? "Me"
          : `User ${t.verifier_id.slice(0, 8)}…`
        : runtimes.find((r) => r.id === t.verifier_id)?.name ||
          `Agent ${t.verifier_id.slice(0, 8)}…`
      : "—";

  const reviewerLabel =
    t && t.reviewer_id
      ? t.reviewer_type === "user"
        ? t.reviewer_id === OWNER_USER_ID
          ? "Me"
          : `User ${t.reviewer_id.slice(0, 8)}…`
        : runtimes.find((r) => r.id === t.reviewer_id)?.name ||
          `Agent ${t.reviewer_id.slice(0, 8)}…`
      : "—";

  // Pass / Bounce are offered to the stage's actor: QA runtime (verifier_*) on `qa`,
  // reviewer on `review` (T#######: QA runs first). Single-operator cockpit => the operator's user id; an unset actor
  // is left open (the RPC allows admin/owner and rejects everyone else).
  const verdictActor =
    t?.status === "review"
      ? { type: t.reviewer_type, id: t.reviewer_id }
      : t?.status === "qa"
        ? { type: t.verifier_type, id: t.verifier_id }
        : null;
  const canVerdict =
    !!verdictActor &&
    (!verdictActor.id ||
      (verdictActor.type === "user" && verdictActor.id === OWNER_USER_ID));

  // What moving this task to `todo` would actually do (§8.3). A human-assigned
  // task has no dispatch route at all — say that, rather than showing a mode
  // that would never fire for it.
  const route = data?.route ?? null;
  const routeLabel = !t
    ? ""
    : t.assignee_type !== "agent_runtime"
      ? "—  (human-assigned: no dispatch)"
      : route?.ok
        ? `${route.mode}${route.mode_source === "derived" ? " (derived)" : ""} — ${route.route_detail}`
        : route
          ? `⚠ unsatisfiable — ${route.missing ?? "no dispatch path"}`
          : "unknown";

  function openAccount() {
    if (data?.account?.id) entityDrawer?.openEntity("accounts", data.account.id);
  }
  function openContact() {
    if (data?.links?.contact?.id) {
      entityDrawer?.openEntity("contacts", data.links.contact.id);
    }
  }
  function openProject() {
    if (data?.project?.id) entityDrawer?.openEntity("projects", data.project.id);
  }
  function openDeal() {
    if (data?.links?.deal?.id) {
      entityDrawer?.openEntity("deals", data.links.deal.id);
    }
  }
  function openCampaign() {
    if (data?.links?.campaign?.id) {
      entityDrawer?.openEntity("campaigns", data.links.campaign.id);
    }
  }

  const dueLabel = t?.due_date
    ? new Date(t.due_date).toLocaleDateString()
    : "—";
  const tagLabels = (data?.tags ?? []).map((x) => x.label).join(", ") || "—";

  // Only worth showing while actually in effect — a past hidden_until is
  // functionally cleared even if the column hasn't been re-zeroed.
  const isHiddenActive = Boolean(
    t?.hidden_until && new Date(t.hidden_until).getTime() > Date.now(),
  );
  const hiddenUntilLabel =
    isHiddenActive && t?.hidden_until
      ? new Date(t.hidden_until).toLocaleDateString()
      : "—";

  // Concept A (T#######): on the task-first path the new drawer owns the
  // header; the legacy head stays for loading, edit mode and the flag-off path.
  const conceptA = Boolean(taskFirst && !loading && t && !editing);
  const chromeControls = embedded ? null : (
    <>
      <DrawerRefreshButton
        refreshing={refreshing || loading}
        disabled={editing || !taskId}
        onRefresh={(from) => void refresh(from)}
      />
      <DrawerPinButton href={pinHref} label={() => pinLabel || "Task"} />
      <button
        type="button"
        className="btn btn-ghost drawer-close"
        onClick={onClose}
        aria-label="Close drawer"
        title="Close"
      >
        ✕
      </button>
    </>
  );

  const inner = (
    <>
        {conceptA ? null : (
        <div
          className="drawer-head"
          style={embedded ? { padding: 0, border: "none" } : undefined}
          data-goose-header={embedded ? "" : undefined}
        >
          {embedded ? null : (
          <div className="drawer-chrome">
            <span className="drawer-chrome-spacer" aria-hidden="true" />
            {chromeControls}
          </div>
          )}
          <h2>
            {!loading && t && shortIdLabel(t.short_id) ? (
              <span
                className="mono"
                style={{ opacity: 0.55, fontSize: "0.7em", marginRight: 8 }}
              >
                {shortIdLabel(t.short_id)}
              </span>
            ) : null}
            {loading ? "Loading…" : t?.title || "Task"}
          </h2>
          {!loading && t && !editing ? (
            <div className="drawer-toolbar">
              <div className="drawer-toolbar-group">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setEditing(true)}
                >
                  Edit
                </button>
              </div>
            </div>
          ) : null}
        </div>
        )}

        {reviewClosePrompt ? (
          <div className="callout warn" role="dialog" aria-labelledby="review-close-override-title">
            <p id="review-close-override-title">
              <strong>QA or review still pending</strong>
            </p>
            <p className="muted">{reviewClosePrompt.message}</p>
            {reviewClosePrompt.pending.length > 0 ? (
              <ul>
                {reviewClosePrompt.pending.map((g) => (
                  <li key={g.role}>
                    {g.role === "qa" ? "QA" : "Reviewer"}: {g.runtime_name ?? "unset"}
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              Override waives these gates and runs the normal close path. Linked PRs still need
              green checks before merge.
            </p>
            <div className="row gap">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void confirmReviewCloseOverride()}
              >
                Override and close
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setReviewClosePrompt(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {error ? <div className="error">{error}</div> : null}
        {loading || !t ? <p className="task-desc">Fetching task…</p> : null}

        {!loading && t && editing ? (
          <TaskEditForm
            task={t}
            runtimes={runtimes}
            routingEditable={routingEditable}
            tags={data?.tags ?? []}
            availableTags={data?.available_tags ?? []}
            links={data?.links ?? EMPTY_LINKS}
            busy={busy}
            onBusy={setBusy}
            onError={setError}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              onChanged();
              void load(t.id);
            }}
          />
        ) : null}

        {conceptA && t ? (
          <TaskDrawerA
            task={t}
            workItems={data?.work_items ?? []}
            prUrl={data?.pr_url ?? null}
            projectName={data?.project?.name ?? null}
            runtimes={runtimes}
            assigneeLabel={assigneeLabel}
            verifierLabel={verifierLabel}
            reviewerLabel={reviewerLabel}
            refreshKey={refreshTick}
            busy={busy}
            chrome={chromeControls}
            details={<RelatedPanel table="tasks" id={t.id} />}
            onEdit={() => setEditing(true)}
            onPromote={doPromote}
            onReassign={doReassign}
            onOverride={doOverrideMove}
            onCloseTask={doMoveToDone}
            onCancelTask={(reason) => doCancel(reason)}
          />
        ) : null}

        {!loading && t && !editing && !taskFirst ? (
          <>
            <div className="tb-sect" style={{ marginTop: 0, borderTop: "none" }}>
              <div className="tb-eyebrow">
                <DomainChip code={t.domain} />
                <span>
                  Task
                  {shortIdLabel(t.short_id) ? (
                    <span className="mono" style={{ opacity: 0.6, marginLeft: 6 }}>
                      {shortIdLabel(t.short_id)}
                    </span>
                  ) : null}
                </span>
              </div>
            </div>

            <div className="tb-sect">
              <h4>Stage</h4>
              <div className="tb-stage">
                {STAGE_ORDER.map((s) => {
                  const isCurrent = s === t.status;
                  const isNext = nextValidStages(t).includes(s);
                  const isStuckTarget = s === "stuck" && canMarkStuck(t.status);
                  const clickable = isNext || isStuckTarget;
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-current={isCurrent || undefined}
                      disabled={!clickable || busy}
                      onClick={() => {
                        if (s === "stuck") {
                          setStuckField(true);
                          return;
                        }
                        onStageClick(s);
                      }}
                    >
                      {STAGE_LABEL[s]}
                    </button>
                  );
                })}
              </div>
              {taskWaitingBadge(t) ? (
                <p className="tb-waiting-badge">{taskWaitingBadge(t)}</p>
              ) : null}
              {(t.status === "todo" || t.status === "doing") && taskBounce(t) ? (
                <div className="tb-bounce-findings">
                  <p className="tb-bounce-badge">
                    Bounced #{taskBounce(t)?.count} by {taskBounce(t)?.by || "unknown"} from{" "}
                    {bounceStageLabel(taskBounce(t)?.stage)}
                  </p>
                  {taskBounce(t)?.findings ? (
                    <p className="tb-hint" style={{ whiteSpace: "pre-wrap" }}>
                      {taskBounce(t)?.findings}
                    </p>
                  ) : null}
                  {taskBounce(t)?.pr_url ? (
                    <p className="tb-hint">
                      <a href={taskBounce(t)?.pr_url ?? undefined} target="_blank" rel="noreferrer">
                        PR
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {t.status !== "done" && t.status !== "cancelled" ? (
                <TaskKicksOff taskId={t.id} />
              ) : null}
              <p className="tb-hint">
                {STAGE_HINT[t.status]}
                {t.status === "backlog"
                  ? t.human_approval_to_close
                    ? " Click Todo to promote, or Done to close it directly (requires approval)."
                    : " Click Todo to promote, or Done to close it directly."
                  : null}
                {t.status === "todo"
                  ? " Click Backlog to defer (due slipped). Doing to start."
                  : null}
                {t.status === "todo"
                  ? t.human_approval_to_close
                    ? " Done to close (requires approval)."
                    : " Done to close directly."
                  : null}
                {t.status === "doing" && t.human_approval_to_close
                  ? " Done closes directly (no PR needed), or Review after attaching a PR."
                  : null}
                {t.status === "stuck"
                  ? t.human_approval_to_close
                    ? " Click Todo to resume, or Done to close it (requires approval)."
                    : " Click Todo to resume, or Done to close it directly."
                  : null}
                {t.status === "done"
                  ? " Reopen by clicking Backlog, Todo, Doing, Review, or Stuck."
                  : null}
                {t.status === "cancelled"
                  ? " Reopen by clicking Backlog, Todo, Doing, Review, or Stuck."
                  : null}
                {t.status !== "done" && t.status !== "cancelled"
                  ? " Cancel abandons it directly — no approval, no re-dispatch."
                  : null}
              </p>

              {prField === "open" ? (
                <div className="tb-inline-field">
                  <label htmlFor="tb-pr-url">PR url (required to move to Review)</label>
                  <input
                    id="tb-pr-url"
                    type="text"
                    value={prUrlInput}
                    onChange={(e) => setPrUrlInput(e.target.value)}
                    placeholder="https://github.com/your-org/your-repo/pull/123"
                  />
                  <div className="tb-actions" style={{ marginTop: "0.4rem" }}>
                    <button
                      type="button"
                      className="tb-btn-p"
                      disabled={busy || !prUrlInput.trim()}
                      onClick={() => void doRequestReview()}
                    >
                      {busy ? "Working…" : "Move to Review"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => setPrField(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {bounceField && canVerdict ? (
                <div className="tb-inline-field">
                  <label htmlFor="tb-bounce-note">Why is it bouncing?</label>
                  <input
                    id="tb-bounce-note"
                    type="text"
                    value={bounceNote}
                    onChange={(e) => setBounceNote(e.target.value)}
                    placeholder="What needs to change before it passes…"
                  />
                  <div className="tb-actions" style={{ marginTop: "0.4rem" }}>
                    <button
                      type="button"
                      className="tb-btn-w"
                      disabled={busy || !bounceNote.trim()}
                      onClick={() => void doVerdict("bounce")}
                    >
                      {busy ? "Saving…" : "Bounce"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => setBounceField(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {stuckField ? (
                <div className="tb-inline-field">
                  <label htmlFor="tb-stuck-reason">What&apos;s blocking?</label>
                  <input
                    id="tb-stuck-reason"
                    type="text"
                    value={stuckReasonInput}
                    onChange={(e) => setStuckReasonInput(e.target.value)}
                    placeholder="Need X from Y before we can continue…"
                  />
                  <div className="tb-actions" style={{ marginTop: "0.4rem" }}>
                    <button
                      type="button"
                      className="tb-btn-w"
                      disabled={busy || !stuckReasonInput.trim()}
                      onClick={() => void doMarkStuck()}
                    >
                      {busy
                        ? "Saving…"
                        : t.status === "done"
                          ? "Reopen as Stuck"
                          : "Mark stuck"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => setStuckField(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            <div className="tb-sect">
              <h4>Properties</h4>
              <dl className="tb-props">
                <dt>Account</dt>
                <dd>
                  {data?.account?.id ? (
                    <span
                      className="entity-chip entity-chip-open"
                      role="button"
                      tabIndex={0}
                      title="Open account"
                      onClick={openAccount}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          openAccount();
                        }
                      }}
                    >
                      <span className="etype">account</span>
                      <span>{data.account.name || data.account.id}</span>
                    </span>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>Contact</dt>
                <dd>
                  {data?.links?.contact?.id ? (
                    <span
                      className="entity-chip entity-chip-open"
                      role="button"
                      tabIndex={0}
                      title="Open contact"
                      onClick={openContact}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          openContact();
                        }
                      }}
                    >
                      <span className="etype">contact</span>
                      <span>
                        {data.links.contact.name || data.links.contact.id}
                      </span>
                    </span>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>Project</dt>
                <dd>
                  <EntitySelect
                    label=""
                    table="projects"
                    valueKey="id"
                    value={t.project_id || ""}
                    disabled={busy}
                    inputId="tb-prop-project"
                    onChange={(v) => void doSetProject(v)}
                    hint="Change anytime — next dispatch uses this project."
                  />
                  {data?.project?.id ? (
                    <button
                      type="button"
                      className="tb-btn-s"
                      style={{ marginTop: "0.35rem" }}
                      onClick={openProject}
                    >
                      Open project →
                    </button>
                  ) : null}
                </dd>
                {/* T####### §4.1 — assignee / QA / reviewer are `EntityRef`s, so
                    the agent is reachable by click AND by cmd-click (a real
                    <a href>), not just a drawer push. A `user` actor, or a
                    non-uuid runtime id, keeps rendering as plain text. */}
                <dt>Assignee</dt>
                <dd>
                  <EntityRef
                    table="agent_runtimes"
                    id={
                      t.assignee_type === "agent_runtime" && isUuid(t.assignee_id)
                        ? t.assignee_id
                        : null
                    }
                    label={assigneeLabel}
                  />
                </dd>
                <dt>QA</dt>
                <dd>
                  <EntityRef
                    table="agent_runtimes"
                    id={
                      t.verifier_type === "agent_runtime" && isUuid(t.verifier_id)
                        ? t.verifier_id
                        : null
                    }
                    label={verifierLabel}
                  />
                </dd>
                <dt>Reviewer</dt>
                <dd>
                  <EntityRef
                    table="agent_runtimes"
                    id={
                      t.reviewer_type === "agent_runtime" && isUuid(t.reviewer_id)
                        ? t.reviewer_id
                        : null
                    }
                    label={reviewerLabel}
                  />
                </dd>
                <dt>Route</dt>
                <dd>{routeLabel}</dd>
                <dt>Priority</dt>
                <dd>p{t.priority}</dd>
                <dt>Due</dt>
                <dd>{dueLabel}</dd>
                {isHiddenActive ? (
                  <>
                    <dt>Hidden until</dt>
                    <dd>
                      {hiddenUntilLabel}{" "}
                      <button
                        type="button"
                        className="tb-btn-s"
                        disabled={busy}
                        onClick={() => void doUnhide()}
                      >
                        Unhide
                      </button>
                    </dd>
                  </>
                ) : null}
                <dt>Close gate</dt>
                <dd>{t.human_approval_to_close ? "human approval" : "none"}</dd>
                <dt>Tags</dt>
                <dd>{tagLabels}</dd>
                <dt>Domain</dt>
                <dd>
                  <select
                    aria-label="Task domain"
                    className="tb-inline-select"
                    value={t.domain}
                    disabled={busy}
                    onChange={(e) => void doSetDomain(e.target.value)}
                  >
                    {activeDomainOptions(t.domain).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </dd>
                {data?.session_url ? (
                  <>
                    <dt>Session</dt>
                    <dd>
                      {data.cloud_session_href ? (
                        <>
                          <a href={data.cloud_session_href}>
                            {data.session_live ? "Open chat (live)" : "Open chat"}
                          </a>
                          {" · "}
                        </>
                      ) : null}
                      <a href={data.session_url} target="_blank" rel="noreferrer">
                        Cursor ↗
                      </a>
                    </dd>
                  </>
                ) : null}
                {t.status === "stuck" && t.stuck_reason ? (
                  <>
                    <dt>Blocker</dt>
                    <dd>{t.stuck_reason}</dd>
                  </>
                ) : null}
              </dl>
            </div>

            <div className="tb-sect">
              <h4>Linked entities</h4>
              <div className="tb-links">
                {data?.account ? (
                  <button type="button" className="tb-lrow" onClick={openAccount}>
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      A
                    </span>
                    <span>
                      <span className="tb-lt">Account</span>
                      <span className="tb-ln">{data.account.name || data.account.id}</span>
                    </span>
                    <span className="tb-arw">→</span>
                  </button>
                ) : null}
                {data?.project ? (
                  <button type="button" className="tb-lrow" onClick={openProject}>
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      P
                    </span>
                    <span>
                      <span className="tb-lt">Project</span>
                      <span className="tb-ln">{data.project.name || data.project.id}</span>
                    </span>
                    <span className="tb-arw">→</span>
                  </button>
                ) : null}
                {data?.links?.contact ? (
                  <button type="button" className="tb-lrow" onClick={openContact}>
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      Ct
                    </span>
                    <span>
                      <span className="tb-lt">Contact</span>
                      <span className="tb-ln">
                        {data.links.contact.name || data.links.contact.id}
                      </span>
                    </span>
                    <span className="tb-arw">→</span>
                  </button>
                ) : null}
                {data?.links?.deal ? (
                  <button type="button" className="tb-lrow" onClick={openDeal}>
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      D
                    </span>
                    <span>
                      <span className="tb-lt">Deal</span>
                      <span className="tb-ln">
                        {data.links.deal.name || data.links.deal.id}
                      </span>
                    </span>
                    <span className="tb-arw">→</span>
                  </button>
                ) : null}
                {data?.links?.campaign ? (
                  <button type="button" className="tb-lrow" onClick={openCampaign}>
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      C
                    </span>
                    <span>
                      <span className="tb-lt">Campaign</span>
                      <span className="tb-ln">
                        {data.links.campaign.name || data.links.campaign.id}
                      </span>
                    </span>
                    <span className="tb-arw">→</span>
                  </button>
                ) : null}
                {/* GitHub shortcut only. The in-app `pull_requests` record (with
                    GitHub kept as the secondary ↗, §4.1) is rendered by the
                    Related panel's Work group at the end of this body: the
                    task-detail payload carries `pr_url` but no
                    `github_pull_requests.id`, and the related reader resolves
                    that id through `task_prs_list`. */}
                {data?.pr_url ? (
                  <a
                    className="tb-lrow"
                    href={data.pr_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span
                      className="tb-ic"
                      style={{
                        background: "rgba(94,184,224,.16)",
                        color: "var(--cb)",
                        border: "1px solid var(--cb)",
                      }}
                    >
                      PR
                    </span>
                    <span>
                      <span className="tb-lt">Pull request on GitHub</span>
                      <span className="tb-ln">{prLabel(data.pr_url)}</span>
                    </span>
                    <span className="tb-arw">↗</span>
                  </a>
                ) : null}
                {data?.cloud_session_href || data?.session_url ? (
                  <a
                    className="tb-lrow"
                    href={data.cloud_session_href || data.session_url!}
                    {...(data.cloud_session_href
                      ? {}
                      : { target: "_blank", rel: "noreferrer" })}
                  >
                    <span
                      className="tb-ic"
                      style={{
                        background: "var(--accent-dim)",
                        color: "var(--accent)",
                        border: "1px solid var(--accent)",
                      }}
                    >
                      ▶
                    </span>
                    <span>
                      <span className="tb-lt">
                        {data.cloud_session_href
                          ? "In-app cloud chat"
                          : "Live session"}
                      </span>
                      <span className="tb-ln">
                        {data.session_live ? "active" : "session"}
                        {data.cloud_session_href ? "" : " ↗"}
                      </span>
                    </span>
                    <span className="tb-arw">
                      {data.cloud_session_href ? "→" : "↗"}
                    </span>
                  </a>
                ) : null}
                {!data?.account &&
                !data?.project &&
                !data?.links?.contact &&
                !data?.links?.deal &&
                !data?.links?.campaign &&
                !data?.pr_url &&
                !data?.session_url &&
                !data?.cloud_session_href ? (
                  <p className="tb-hint">Nothing linked yet.</p>
                ) : null}
              </div>
            </div>

            {data?.parent_task ? (
              <div className="tb-sect">
                <h4>Parent task</h4>
                <div className="tb-links">
                  <TaskRelRow
                    rel={data.parent_task}
                    label={
                      t.task_type === "escalation" ? "Blocked task" : "Parent"
                    }
                    onOpen={() =>
                      entityDrawer?.openEntity("tasks", data.parent_task!.id)
                    }
                  />
                </div>
              </div>
            ) : null}
            {(["escalation", "other"] as const).map((grp) => {
              const rows = (data?.child_tasks ?? []).filter((c) =>
                grp === "escalation"
                  ? c.task_type === "escalation"
                  : c.task_type !== "escalation",
              );
              if (rows.length === 0) return null;
              return (
                <div className="tb-sect" key={grp}>
                  <h4>{grp === "escalation" ? "Escalations" : "Subtasks"}</h4>
                  <div className="tb-links">
                    {rows.map((c) => (
                      <TaskRelRow
                        key={c.id}
                        rel={c}
                        label={grp === "escalation" ? "Escalation" : "Subtask"}
                        onOpen={() => entityDrawer?.openEntity("tasks", c.id)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
            <TaskWorkItems items={data?.work_items} taskId={data?.task?.id ?? taskId} />

            <div className="tb-sect">
              <h4>Description</h4>
              <p className="tb-desc">{t.description || "(no description)"}</p>
            </div>

            <TaskApprovals taskId={t.id} />
            <TaskActivities taskId={t.id} />
            <TaskFiles taskId={t.id} domain={t.domain} />
            <TaskComments taskId={t.id} domain={t.domain} />
            <TaskMessages taskId={t.id} />
            <TaskUpdates metadata={t.metadata} runtimes={runtimes} />

            <div className="tb-sect" style={{ borderBottom: "none" }}>
              <h4>Actions</h4>
              <div className="tb-actions">
                {t.status === "todo" ? (
                  <>
                    <button
                      type="button"
                      className="tb-btn-p"
                      disabled={busy}
                      onClick={() => void doStart()}
                    >
                      {busy ? "Working…" : "Start → Doing"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => void doDemote()}
                    >
                      {busy ? "Working…" : "Defer → Backlog"}
                    </button>
                  </>
                ) : null}
                {t.status === "stuck" ? (
                  <>
                    <button
                      type="button"
                      className="tb-btn-p"
                      disabled={busy}
                      onClick={() => void doResume()}
                    >
                      {busy ? "Working…" : "Resume → Todo"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      title={
                        t.human_approval_to_close
                          ? "Mints a close_ack approval and self-approves it — same as review's Approve → Done"
                          : "Marks the task done directly, no approval needed"
                      }
                      onClick={() =>
                        void (t.human_approval_to_close ? doCloseGated() : doComplete())
                      }
                    >
                      {busy
                        ? "Working…"
                        : t.human_approval_to_close
                          ? "Close (approve) → Done"
                          : "Mark done"}
                    </button>
                  </>
                ) : null}
                {(t.status === "backlog" ||
                  t.status === "todo" ||
                  t.status === "doing") &&
                !t.human_approval_to_close ? (
                  <button
                    type="button"
                    className="tb-btn-p"
                    disabled={busy}
                    onClick={() => void doComplete()}
                  >
                    {busy ? "Working…" : "Mark done"}
                  </button>
                ) : null}
                {(t.status === "backlog" ||
                  t.status === "todo" ||
                  t.status === "doing") &&
                t.human_approval_to_close ? (
                  <button
                    type="button"
                    className="tb-btn-s"
                    disabled={busy}
                    title="Mints a close_ack approval and self-approves it — same as review's Approve → Done"
                    onClick={() => void doCloseGated()}
                  >
                    {busy ? "Working…" : "Close (approve) → Done"}
                  </button>
                ) : null}
                {canVerdict ? (
                  <>
                    <button
                      type="button"
                      className="tb-btn-p"
                      disabled={busy}
                      onClick={() => void doVerdict("pass")}
                    >
                      {busy
                        ? "Working…"
                        : t.status === "qa" && t.reviewer_id && !reviewPassed(t, "review")
                          ? "Pass → Review"
                          : t.status === "review" && t.verifier_id && !reviewPassed(t, "qa")
                            ? "Pass → QA"
                            : "Pass"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-w"
                      disabled={busy}
                      onClick={() => setBounceField(true)}
                    >
                      Bounce → Todo
                    </button>
                  </>
                ) : null}
                {t.status === "review" ? (
                  <button
                    type="button"
                    className="tb-btn-p"
                    disabled={busy}
                    onClick={() => void doApproveReview()}
                  >
                    {busy ? "Working…" : "Approve → Done"}
                  </button>
                ) : null}
                {data?.pr_url ? (
                  <a
                    className="tb-btn-s"
                    href={data.pr_url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ display: "inline-block", textDecoration: "none" }}
                  >
                    Open PR ↗
                  </a>
                ) : null}
                {(t.status === "doing" || data?.cloud_session_href) &&
                (data?.cloud_session_href || data?.session_url) ? (
                  <a
                    className="tb-btn-s"
                    href={data.cloud_session_href || data.session_url!}
                    {...(data.cloud_session_href
                      ? {}
                      : { target: "_blank", rel: "noreferrer" })}
                    style={{ display: "inline-block", textDecoration: "none" }}
                  >
                    {data.cloud_session_href
                      ? "Open chat"
                      : "Open session ↗"}
                  </a>
                ) : null}
                {t.status === "done" ? (
                  <>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => void doReopen("todo")}
                    >
                      {busy ? "Working…" : "Reopen → Todo"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => void doReopen("backlog")}
                    >
                      {busy ? "Working…" : "Reopen → Backlog"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-w"
                      disabled={busy}
                      onClick={() => void doArchive()}
                    >
                      {busy ? "Archiving…" : "Archive ⤵"}
                    </button>
                  </>
                ) : null}
                {t.status === "cancelled" ? (
                  <>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => void doReopen("todo")}
                    >
                      {busy ? "Working…" : "Reopen → Todo"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => void doReopen("backlog")}
                    >
                      {busy ? "Working…" : "Reopen → Backlog"}
                    </button>
                  </>
                ) : null}
                {/* T#######: Cancel is offered from every non-terminal status
                    — one direct, ungated RPC (task_cancel), never through
                    todo, so it never re-dispatches a runtime. */}
                {isCancellable(t.status) && !cancelField ? (
                  <button
                    type="button"
                    className="tb-btn-w"
                    disabled={busy}
                    title="Cancels the task directly — no approval needed, never re-dispatches."
                    onClick={() => setCancelField(true)}
                  >
                    Cancel
                  </button>
                ) : null}
              </div>

              {isCancellable(t.status) && cancelField ? (
                <div className="tb-inline-field">
                  <label htmlFor="tb-cancel-reason">
                    Why is this being cancelled? (optional)
                  </label>
                  <input
                    id="tb-cancel-reason"
                    type="text"
                    value={cancelReasonInput}
                    onChange={(e) => setCancelReasonInput(e.target.value)}
                    placeholder="No longer needed, superseded by…, duplicate of…"
                  />
                  <div className="tb-actions" style={{ marginTop: "0.4rem" }}>
                    <button
                      type="button"
                      className="tb-btn-w"
                      disabled={busy}
                      onClick={() => void doCancel()}
                    >
                      {busy ? "Working…" : "Confirm cancel"}
                    </button>
                    <button
                      type="button"
                      className="tb-btn-s"
                      disabled={busy}
                      onClick={() => {
                        setCancelField(false);
                        setCancelReasonInput("");
                      }}
                    >
                      Never mind
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* §4.2 — the Related panel is the LAST block of every drawer body.
                For a task it carries the "Belongs to" line (desk · parent task ·
                routine / workflow origin · assignee) and the grouped Related
                sections: work items, in-app pull requests, approvals, the
                charter method/obstacle back-link and the `task_links` CRM rows —
                none of which this drawer showed before. */}
            <div className="tb-sect" style={{ borderBottom: "none" }}>
              <RelatedPanel table="tasks" id={t.id} />
            </div>
          </>
        ) : null}
    </>
  );

  if (embedded) {
    return (
      <DrawerRefreshTickContext.Provider value={refreshTick}>
        <div className="tb-drawer">{inner}</div>
      </DrawerRefreshTickContext.Provider>
    );
  }

  return (
    <>
      <button
        type="button"
        className="drawer-backdrop open"
        aria-label="Close task drawer"
        onClick={onClose}
      />
      <aside className="drawer open tb-drawer" aria-hidden="false">
        <DrawerRefreshTickContext.Provider value={refreshTick}>
          {inner}
        </DrawerRefreshTickContext.Provider>
      </aside>
    </>
  );
}

function prLabel(url: string): string {
  const m = url.match(/\/pull\/(\d+)/);
  return m ? `#${m[1]}` : url.replace(/^https?:\/\//, "");
}
