"use client";

import { approvalWorkItemsTaskId, openTaskWorkItems } from "@/lib/taskFocus";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isBatchApprovable } from "@/lib/closeAckPrs";
import { approvalOptions, isOptionQuestion, optionDecisionNote } from "@/lib/approvalOptions";
import { ApprovalOptionButtons, QuestionOriginLine } from "@/components/ApprovalOptionButtons";
import {
  depLabelWithReason,
  filterQueue,
  renumberQueue,
  selectQueue,
  stableTypeTabs,
  isQueueHidden,
} from "@/lib/approvalQueueView";
import { approvalConsequence } from "@/lib/approvalConsequence";
import {
  ApprovalDepInfo,
  ApprovalPriorityChip,
  ApprovalRankChip,
  ApprovalsRankedHeader,
  ApproveAnywayPrompt,
} from "@/components/ApprovalDepInfo";
import { ApprovalKicksOff } from "@/components/ApprovalKicksOff";
import { ApprovalActivity } from "@/components/approvals/ApprovalActivity";
import { ClampText } from "@/components/approvals/ClampText";
import { deskOf, type DeskInfo } from "@/components/approvals/deskMap";
import { ApprovalAsk } from "@/components/goose/ApprovalAsk";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { IconGooseChat, IconGooseTalk } from "@/components/gooseIcons";
import CardChat from "@/components/CardChat";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { CardRenderBoundary } from "@/components/CardRenderBoundary";
import { IracBlock, type Irac } from "@/components/Irac";
import { MergeReview } from "@/components/MergeReview";
import { PrLinkButton } from "@/components/PrLinkButton";
import { RelatedChips } from "@/components/RelatedChips";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { TaskDuplicateNotice } from "@/components/TaskDuplicateNotice";
import { TaskSpec, TASK_SPEC_ITEM_TYPES } from "@/components/TaskSpec";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";
import { approvalActionLabel, matchesSearch, shortAge } from "@/lib/approvalHistory";
import { wikiUrl } from "@/lib/cbmainOps";
import type { Domain } from "@/lib/domain";
import { filterByDomainWall, normDomain } from "@/lib/domain";
import { isPrMergeApproval, PR_MERGE_ITEM_TYPE, prLinkFromApproval } from "@/lib/prLink";
import type { Approval } from "@/lib/types";

const TYPE_LABELS: Record<string, string> = {
  merge_proposal: "Merges",
  scorecard_action: "Scorecards",
  wiki_stage2_flag: "Stage-2",
  wiki_recommendation: "Recs",
  wiki_task_open: "Open tasks",
  wiki_commitment: "Commitments",
  task_promote: "Promote",
  task_close_ack: "Close ack",
  // Typed graph cards (2026-08-05_strategic-meeting-approvals.md §4.3). Without
  // a label these render as "graph entity link"; the card content itself is
  // producer-supplied and already names both endpoints, per the card_display
  // contract, so only the type chip needs teaching.
  graph_entity_create: "Entity create",
  graph_entity_update: "Entity update",
  graph_entity_merge: "Entity merge",
  graph_entity_link: "Entity link",
  project_create: "New project",
  content_publish: "Send content",
  // PR-merge cards (the operator, 2026-08-09) — a distinct type so they get their own
  // filter tab here, not just a link on an otherwise-anonymous `manual` card.
  [PR_MERGE_ITEM_TYPE]: "PR merges",
};

export function typeLabel(itemType: string): string {
  return TYPE_LABELS[itemType] || itemType.replace(/_/g, " ");
}

/**
 * Label for a linked task on an approval card.
 *
 * Prefers the task's short id (`T#######`) from the `task_short_ids`
 * enrichment; falls back to the first uuid segment when the lookup was
 * unavailable, which is still shorter and more scannable than the full 36
 * characters this used to print. The control opens the task drawer in place
 * via `openEntity` — the short id is display only — and the full uuid stays
 * on the button `title` so it remains copyable.
 */
export function taskRefLabel(a: Approval, taskId: string): string {
  return a.task_short_ids?.[taskId] || taskId.slice(0, 8);
}

function approvalDomain(a: Approval): string | null {
  const meta = a.metadata || {};
  return (meta.domain as string) || null;
}

export function approvalTitle(a: Approval): string {
  if (a.title) return a.title;
  const snap = a.item_snapshot || {};
  const action = typeof snap.action === "string" ? snap.action : null;
  const name =
    (typeof snap.new_contact_name === "string" && snap.new_contact_name) ||
    (typeof snap.candidate_canonical_name === "string" &&
      snap.candidate_canonical_name) ||
    null;
  if (a.item_type === "merge_proposal" && name) {
    return `Merge: ${name}`;
  }
  if (a.item_type === "scorecard_action" && action) return action;
  return a.item_type;
}

/** metadata.irac {issue, rules, analysis, conclusion, confidence} — the decision
 * card's reasoning block (the operator, 2026-07-24); when present it replaces the flat body.
 * Fields accept string OR string[] — arrays are the preferred authored form.
 * `Irac`/`IracText` types and `IracBlock`/`iracPoints` now live in `./Irac`
 * (extracted verbatim for reuse by the swipe deck's detail stack — see
 * `(internal design doc)` §2,
 * REVIEW-FIX #10). */
export function approvalIrac(a: Approval): Irac | null {
  const raw = a.metadata?.irac;
  if (!raw || typeof raw !== "object") return null;
  const irac = raw as Irac;
  return irac.issue || irac.conclusion ? irac : null;
}

export function approvalBody(a: Approval): string | null {
  if (a.summary) return a.summary;
  const snap = a.item_snapshot || {};
  if (typeof snap.reason === "string" && snap.reason.trim()) return snap.reason;
  if (typeof snap.heard_as === "string" && snap.heard_as.trim()) {
    return snap.heard_as;
  }
  if (typeof snap.description === "string" && snap.description.trim()) {
    return snap.description;
  }
  return null;
}

/**
 * Goose Ask / Talk icons for one approval (T####### item 21, design §7.7).
 * They ride the action row's right edge (`margin-left: auto`), in the same row
 * as Approve / Reject / Backlog. Read-only: neither button decides anything.
 * Rendered only with the New UI on (the caller gates on `goose.enabled`).
 */
export function GooseAskIcons({
  asking,
  talking,
  onAsk,
  onTalk,
}: {
  asking: boolean;
  talking: boolean;
  onAsk: () => void;
  onTalk: () => void;
}) {
  return (
    <span
      className="goose-ask-icons"
      style={{ marginLeft: "auto", display: "inline-flex", gap: 2, flex: "0 0 auto" }}
    >
      <button
        type="button"
        className={`goose-ask-icon${asking ? " is-on" : ""}`}
        aria-label="Ask Goose about this approval"
        title="Ask Goose about this approval"
        aria-pressed={asking}
        onClick={(e) => {
          e.stopPropagation();
          onAsk();
        }}
      >
        <IconGooseChat size={16} />
      </button>
      <button
        type="button"
        className={`goose-ask-icon${talking ? " is-on" : ""}`}
        aria-label="Talk to Goose about this approval"
        title="Talk to Goose about this approval"
        aria-pressed={talking}
        onClick={(e) => {
          e.stopPropagation();
          onTalk();
        }}
      >
        <IconGooseTalk size={16} />
      </button>
    </span>
  );
}

/** Imperative refresh handle (the operator, 2026-09-23 — Approvals page Refresh
 * button): lets the shared `ApprovalsWorkspace` toolbar re-trigger this
 * component's own `load()` instead of forking a one-off fetch path. */
export type ApprovalsListHandle = { refresh: () => Promise<void> };

/** Review = the ranked decision queue; Waiting = held (waiting AND unranked). */
export type ApprovalsTab = "review" | "waiting";
/** queue = queue beside the decision (old "list"); focus = one decision (old "deck"). */
export type ApprovalsMode = "queue" | "focus";

type ApprovalsListProps = {
  /** When true, skip the page title — parent (`ApprovalsWorkspace`) owns it. */
  embedded?: boolean;
  /** Which queue this instance shows (T#######). */
  tab?: ApprovalsTab;
  /** Queue beside detail, or Focus on one decision. */
  mode?: ApprovalsMode;
  onModeChange?: (mode: ApprovalsMode) => void;
  /** False while another tab (History) is showing: keep state, render nothing. */
  active?: boolean;
  search?: string;
  /** Desk filter: a project id, "none", or null for all desks. */
  desk?: string | null;
  domain?: "all" | Domain;
  deskMap?: Map<string, DeskInfo> | null;
  onCounts?: (counts: { review: number; waiting: number } | null) => void;
  /** ?approval=<id> / ?card=<id> deep link. */
  deepLinkId?: string | null;
  /** The deep-linked card is waiting → the workspace switches to that tab. */
  onTabChange?: (tab: ApprovalsTab) => void;
  /** The deep-linked id is not pending (decided / not visible). */
  onDeepLinkMiss?: (id: string) => void;
};

/** The task ids an approval fronts (metadata.task_ids ∪ on_approve.task_ids). */
function approvalTaskIds(row: Approval): string[] {
  return [
    ...((row.metadata?.task_ids as string[] | undefined) || []),
    ...((row.on_approve?.task_ids as string[] | undefined) || []),
  ].filter((id, i, arr) => typeof id === "string" && arr.indexOf(id) === i);
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return /input|textarea|select/i.test(el.tagName) || el.isContentEditable;
}

/**
 * Consequence lines, labelled with the exact action names on the buttons —
 * never truncated (T#######: "show the question and full consequence first").
 */
function DecisionConsequence({ row }: { row: Approval }) {
  const c = approvalConsequence(row);
  const start = row.item_type === "task_promote" || row.item_type === "wiki_task_proposed";
  const close = row.item_type === "task_close_ack";
  const approveLabel = start ? "Start task" : close ? approvalActionLabel(row) : approvalActionLabel(row);
  const rejectLabel = start ? "Cancel task" : close ? "Send back" : "Reject";
  const backlogLabel = start ? "Keep in backlog" : "Dismiss";
  return (
    <dl className="aq-consequence" data-testid="approval-consequence">
      <div>
        <dt>{approveLabel}</dt>
        <dd>{c.approve}</dd>
      </div>
      <div>
        <dt>{rejectLabel}</dt>
        <dd>{c.reject}</dd>
      </div>
      <div>
        <dt>{backlogLabel}</dt>
        <dd>{c.backlog}</dd>
      </div>
    </dl>
  );
}

/** One collapsible evidence section; children mount only once opened (lazy). */
function Evidence({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className="aq-evidence"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>{title}</summary>
      {open ? <div className="aq-evidence-body">{children}</div> : null}
    </details>
  );
}

export const ApprovalsList = forwardRef<ApprovalsListHandle, ApprovalsListProps>(
  function ApprovalsList(
    {
      embedded = false,
      tab = "review",
      mode = "queue",
      onModeChange,
      active = true,
      search = "",
      desk = null,
      domain = "all",
      deskMap = null,
      onCounts,
      deepLinkId = null,
      onTabChange,
      onDeepLinkMiss,
    },
    ref,
  ) {
  const drawer = useEntityDrawerOptional();
  // T####### §7.7: Goose Ask / Talk, New UI only. Read-only: never decides.
  const goose = useGooseOptional();
  const gooseOn = !!goose?.enabled;
  const [askOpen, setAskOpen] = useState<Set<string>>(new Set());
  const [talkingId, setTalkingId] = useState<string | null>(null);
  // Cards whose Ask panel has been used: the panel stays mounted after its
  // first use (so closing it keeps the answer) and is never mounted before.
  const [askSeen, setAskSeen] = useState<Set<string>>(new Set());
  const [typeTab, setTypeTab] = useState<string>("all");
  // T#######: Waiting is its own tab now (T#######); the helpers still take
  // it as the Waiting on/off filter.
  const showWaiting = tab === "waiting";
  const [waitPrompt, setWaitPrompt] = useState<{
    id: string;
    title: string;
    message: string;
    waitingOn: Array<{ label: string }>;
    note?: string;
  } | null>(null);
  const [rows, setRows] = useState<Approval[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkNote, setBulkNote] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // The decision shown in the detail pane (browsing never writes anything).
  const [currentId, setCurrentId] = useState<string | null>(null);
  // Position of the last explicitly shown card: when it leaves the queue (a
  // decision), the card now at that position is shown — the next one.
  const [anchorIndex, setAnchorIndex] = useState(0);
  // Mobile: one pane at a time.
  const [pane, setPane] = useState<"queue" | "decision">("queue");
  const splitRef = useRef<HTMLDivElement | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const deepLinkDoneRef = useRef(false);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard denied (http/permissions) — select-on-focus textarea remains the fallback.
      setCopiedId(null);
    }
  }

  const load = useCallback(async () => {
    setError(null);
    try {
      // Review and Waiting read the pending queue; decided rows are History's.
      const path = "/cockpit/api/approvals";
      const res = await apiGet<{ approvals: Approval[] }>(path);
      // Re-apply dependency order + renumber after every (re)load so a card
      // released by an approve/reject takes its ranked slot and labels read 1..N.
      setRows(renumberQueue(res.approvals || []));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useImperativeHandle(ref, () => ({ refresh: load }), [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("approvals");
  const { filterRows: relFilterRows } = relFilter;

  const domainFiltered = useMemo(() => {
    const withDomain = rows.map((r) => ({
      ...r,
      domain: approvalDomain(r),
    }));
    // Narrowed here rather than at `visible` so the tab counts and the type
    // filter describe the related / searched set, not the whole queue.
    const walled = relFilterRows(filterByDomainWall(withDomain, domain), (r) => r.id);
    return walled.filter((r) => {
      const d = deskOf(deskMap, r.id);
      if (desk) {
        if (!deskMap) return false; // desk map still loading — don't flash everything
        if (desk === "none" ? d.project_id : d.project_id !== desk) return false;
      }
      if (!search.trim()) return true;
      return matchesSearch(
        [
          approvalTitle(r),
          approvalBody(r),
          typeLabel(r.item_type),
          approvalActionLabel(r),
          d.desk_name,
          ...approvalTaskIds(r).map((id) => taskRefLabel(r, id)),
        ],
        search,
      );
    });
  }, [rows, domain, desk, deskMap, search, relFilterRows]);

  // T#######: "Waiting" lists the HIDDEN cards (waiting AND unranked); a ranked
  // waiting card stays in the main queue at its CoS slot, locked.
  const waitingRows = useMemo(
    () => domainFiltered.filter((r) => isQueueHidden(r)),
    [domainFiltered],
  );
  const reviewRows = useMemo(() => selectQueue(domainFiltered, false), [domainFiltered]);
  const queueRows = useMemo(
    () => selectQueue(domainFiltered, showWaiting),
    [domainFiltered, showWaiting],
  );

  useEffect(() => {
    onCounts?.(loaded ? { review: reviewRows.length, waiting: waitingRows.length } : null);
  }, [loaded, reviewRows.length, waitingRows.length, onCounts]);

  // Stable type set across Review / Waiting; counts follow the selection.
  const typeCounts = useMemo(
    () => stableTypeTabs(domainFiltered, showWaiting),
    [domainFiltered, showWaiting],
  );

  // Drop a stale type filter when it empties.
  useEffect(() => {
    if (typeTab === "all") return;
    if (!typeCounts.some(([t]) => t === typeTab)) setTypeTab("all");
  }, [typeCounts, typeTab]);

  const visible = useMemo(
    () => filterQueue(domainFiltered, showWaiting, typeTab),
    [domainFiltered, showWaiting, typeTab],
  );

  const visibleIds = useMemo(() => visible.map((r) => r.id), [visible]);

  // Prune selection when the visible set changes (bulk acts on visible ids only).
  useEffect(() => {
    setSelected((prev) => {
      if (!prev.size) return prev;
      const allow = new Set(visibleIds);
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (allow.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visibleIds]);

  // Keep a decision in the pane: the same id if still visible, else the row
  // now at its old position (the next card after a decision), else the first.
  const currentIndex = currentId ? visibleIds.indexOf(currentId) : -1;
  const current: Approval | null =
    currentIndex >= 0
      ? visible[currentIndex]
      : visible.length
        ? visible[Math.min(anchorIndex, visible.length - 1)]
        : null;

  // Deep link (?approval=<id> | ?card=<id>): select it once the queue loads.
  useEffect(() => {
    if (!deepLinkId || deepLinkDoneRef.current || !loaded) return;
    const target = rows.find((r) => r.id === deepLinkId);
    deepLinkDoneRef.current = true;
    if (!target) {
      onDeepLinkMiss?.(deepLinkId);
      return;
    }
    const wantTab: ApprovalsTab = isQueueHidden(target) ? "waiting" : "review";
    if (wantTab !== tab) onTabChange?.(wantTab);
    setTypeTab("all");
    setCurrentId(target.id);
    setPane("decision");
  }, [deepLinkId, loaded, rows, tab, onTabChange, onDeepLinkMiss]);

  // A deep-linked card lands in the pane once it is visible; remember where.
  useEffect(() => {
    if (currentIndex >= 0) setAnchorIndex(currentIndex);
  }, [currentIndex]);

  const select = useCallback(
    (id: string, openDecision = true) => {
      // A failed write belongs to the card it was made on.
      if (id !== currentId) setError(null);
      setCurrentId(id);
      setAnchorIndex(Math.max(0, visibleIds.indexOf(id)));
      if (openDecision) setPane("decision");
    },
    [visibleIds, currentId],
  );

  const step = useCallback(
    (delta: number) => {
      if (!visible.length) return;
      const i = current ? visibleIds.indexOf(current.id) : -1;
      const next = Math.min(visible.length - 1, Math.max(0, i + delta));
      if (next !== i) setError(null);
      setCurrentId(visible[next].id);
      setAnchorIndex(next);
    },
    [visible, visibleIds, current],
  );

  // Returning to the queue (mobile) lands on the selected row.
  useEffect(() => {
    if (pane !== "queue" || !currentId) return;
    const el = queueRef.current?.querySelector<HTMLElement>(`[data-aq-id="${currentId}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [pane, currentId, mode]);

  // Fit the split to the viewport so the detail pane scrolls on its own and the
  // action bar stays pinned (desktop and phone).
  useLayoutEffect(() => {
    if (!active) return;
    const el = splitRef.current;
    if (!el) return;
    // New UI: the Goose composer and the phone tab bar are fixed to the
    // bottom of the viewport. The split stops above them so the pinned action
    // bar is never covered.
    const bottomBars = () =>
      [...document.querySelectorAll<HTMLElement>(".goose-bar, .goose-tabs")].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.height > 0 && getComputedStyle(b).position === "fixed" && r.top > window.innerHeight / 2;
      });
    const fit = () => {
      const scroller = el.closest(".app-body") as HTMLElement | null;
      const scrollTop = scroller && scroller.scrollHeight > scroller.clientHeight
        ? scroller.scrollTop
        : window.scrollY;
      const top = el.getBoundingClientRect().top + scrollTop;
      let bottom = window.innerHeight;
      for (const b of bottomBars()) bottom = Math.min(bottom, b.getBoundingClientRect().top);
      const h = Math.max(320, bottom - top - 10);
      el.style.setProperty("--aq-h", `${h}px`);
    };
    fit();
    // The Goose bar mounts after us and changes height as it opens/closes.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    const observeBars = () => {
      for (const b of bottomBars()) ro?.observe(b);
    };
    observeBars();
    const late = window.setTimeout(() => {
      observeBars();
      fit();
    }, 600);
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.clearTimeout(late);
      ro?.disconnect();
    };
  }, [active, loaded, embedded, error, waitPrompt, relFilter.active]);

  // Keyboard: j/k or ↓/↑ browse, f toggles Focus, Esc leaves Focus. Browsing
  // never decides; there is no keyboard verdict on this surface.
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        onModeChange?.(mode === "focus" ? "queue" : "focus");
      } else if (e.key === "Escape" && mode === "focus") {
        onModeChange?.("queue");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, step, mode, onModeChange]);

  // Phone: a horizontal swipe on the decision browses to the next/previous card.
  const touchRef = useRef<{ x: number; y: number } | null>(null);
  function onTouchStart(e: React.TouchEvent) {
    if (isTypingTarget(e.target)) return;
    const t = e.touches[0];
    touchRef.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 45) step(dx < 0 ? 1 : -1);
  }

  const allVisibleSelected =
    visible.length > 0 && visible.every((r) => selected.has(r.id));

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelected((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev);
        for (const id of visibleIds) next.delete(id);
        return next;
      }
      const next = new Set(prev);
      for (const id of visibleIds) next.add(id);
      return next;
    });
  }

  async function verdict(
    id: string,
    status: "approved" | "rejected",
    opts?: { cancelTask?: boolean; backlog?: boolean; approveAnyway?: boolean },
    /** T#######: the option picked on an a-b-c question card. */
    option?: string,
  ) {
    setBusy(id);
    setError(null);
    try {
      // task_close_ack cards must never be approved via the generic PATCH —
      // that route does a bare status='approved' UPDATE and skips the linked
      // PR merge-readiness gate entirely. close-approve runs the gate first
      // and only then merges + flips the task to done. Reject (and every
      // other item_type's approve) is unaffected — same as the merge_proposal
      // precedent below, this is an approve-only redirect for one item_type.
      const row = rows.find((r) => r.id === id);
      if (status === "approved" && row?.item_type === "task_close_ack") {
        await apiSend(`/cockpit/api/approvals/${id}/close-approve`, "POST", {
          note: notes[id],
          ...(opts?.approveAnyway ? { approve_anyway: true } : {}),
        });
      } else if (status === "rejected" && opts?.backlog) {
        // T#######: Backlog on ANY card — dismiss only, no reject side effect.
        await apiSend(`/cockpit/api/approvals/${id}/backlog`, "POST", {
          note: notes[id],
        });
      } else if (
        // T#######: the "Reject" button on a task_promote card cancels the
        // linked task(s) — a distinct route from the plain PATCH, which is
        // now the "Backlog" button (dismiss only, task stays in backlog).
        status === "rejected" &&
        opts?.cancelTask &&
        row?.item_type === "task_promote"
      ) {
        await apiSend(`/cockpit/api/approvals/${id}/reject-cancel`, "POST", {
          note: notes[id],
        });
      } else {
        await apiSend(`/cockpit/api/approvals/${id}`, "PATCH", {
          status,
          // T#######: an option pick is recorded as `selected: <option>`,
          // with the typed note after it.
          note:
            status === "approved" && option
              ? optionDecisionNote(option, notes[id])
              : notes[id],
          ...(opts?.approveAnyway ? { approve_anyway: true } : {}),
        });
      }
      setWaitPrompt(null);
      setSelected((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      await load();
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 409 && e.waitingOn) {
        // T#######: refused by the dependency guard — show what it waits on
        // and offer the explicit override.
        const row = rows.find((r) => r.id === id);
        setWaitPrompt({
          id,
          title: row ? approvalTitle(row) : id,
          message: e.message,
          waitingOn: e.waitingOn.map((w) => ({ label: depLabelWithReason(w) })),
        });
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(null);
    }
  }

  async function bulkVerdict(status: "approved" | "rejected") {
    let ids = [...selected];
    // Merge proposals can't be blanket-approved — approving one requires a
    // chosen survivor (metadata.merge_decision) via its card's merge review,
    // or the DB-side merge would silently never execute. Bulk REJECT is fine.
    // T#######: bulk Reject must stay consistent with the per-card "Reject"
    // button — a task_promote card cancels its linked task(s), so a
    // task_promote id in a bulk-reject selection rides reject-cancel too,
    // not the bare bulk PATCH (which has no such side effect).
    let cancelIds: string[] = [];
    let skipMsg = "";
    let depMsg = "";
    if (status === "approved") {
      // T#######: a bulk APPROVE never touches a merge_proposal (needs a
      // chosen survivor) or a task_close_ack (approving one MERGES its PRs —
      // 2026-11-05, three PRs merged into qa from a batch). Each of those is
      // approved one card at a time. Bulk REJECT is unaffected.
      // T#######: option question cards need their own pick too.
      const excluded = new Map(
        rows
          .filter((r) => !isBatchApprovable(r.item_type) || isOptionQuestion(r))
          .map((r) => [r.id, isOptionQuestion(r) ? "needs_option" : r.item_type] as const),
      );
      const skipped = ids.filter((id) => excluded.has(id));
      ids = ids.filter((id) => !excluded.has(id));
      // T#######: waiting cards never ride bulk approve (server enforces too).
      const waitingSel = new Set(
        rows.filter((r) => r.dep_state === "waiting").map((r) => r.id),
      );
      const nWaiting = ids.filter((id) => waitingSel.has(id)).length;
      ids = ids.filter((id) => !waitingSel.has(id));
      if (nWaiting) {
        depMsg = `${nWaiting} skipped — waiting on predecessors.`;
      }
      if (skipped.length) {
        const nClose = skipped.filter((id) => excluded.get(id) === "task_close_ack").length;
        const nOption = skipped.filter((id) => excluded.get(id) === "needs_option").length;
        const nMerge = skipped.length - nClose - nOption;
        skipMsg = [
            nClose
              ? `${nClose} close-ack card(s) skipped — approving one merges its PR(s), so approve each on its own card.`
              : null,
            nOption
              ? `${nOption} question card(s) skipped — pick an option on each card.`
              : null,
            nMerge
              ? `${nMerge} merge proposal(s) skipped — pick a survivor in the card to approve a merge.`
              : null,
          ]
            .filter(Boolean)
            .join(" ");
      }
      skipMsg = [skipMsg, depMsg].filter(Boolean).join(" ");
      if (skipMsg) setError(skipMsg);
    } else {
      const promoteSet = new Set(
        rows.filter((r) => r.item_type === "task_promote").map((r) => r.id),
      );
      cancelIds = ids.filter((id) => promoteSet.has(id));
      ids = ids.filter((id) => !promoteSet.has(id));
    }
    if (!ids.length && !cancelIds.length) return;
    const label = status === "approved" ? "approve" : "reject";
    const totalCount = ids.length + cancelIds.length;
    if (
      totalCount > 1 &&
      !window.confirm(
        cancelIds.length
          ? `${label} ${totalCount} selected approvals? (${cancelIds.length} promoted task(s) will be cancelled)`
          : `${label} ${totalCount} selected approvals?`,
      )
    ) {
      return;
    }
    setBusy("bulk");
    // Keep the skip notice visible — clearing it here hid why a selected
    // close-ack / merge card was left pending.
    setError(skipMsg || null);
    try {
      const note = bulkNote.trim() || undefined;
      // Fire the ordinary bulk PATCH (plain ids) and the per-id reject-cancel
      // calls (promote ids) together — neither needs to block the other; skip
      // the PATCH call entirely when it would be a no-op empty array (the bulk
      // route rejects an empty `ids`). Close-acks never ride this path
      // (T####### — see the exclusion above).
      const [bulkRes, cancelResults] = await Promise.all([
        ids.length
          ? apiSend<{
              updated: number;
              skipped?: Array<{ id: string; reason?: string }>;
            }>("/cockpit/api/approvals/bulk", "POST", {
              ids,
              status,
              note,
            })
          : Promise.resolve(null),
        cancelIds.length
          ? Promise.allSettled(
              cancelIds.map((id) =>
                apiSend<{ ok: boolean }>(
                  `/cockpit/api/approvals/${id}/reject-cancel`,
                  "POST",
                  { note },
                ),
              ),
            )
          : Promise.resolve([] as PromiseSettledResult<{ ok: boolean }>[]),
      ]);
      // T#######: the server skips waiting/flagged cards on a bulk approve.
      const depSkipped = (bulkRes?.skipped ?? []).filter(
        (r) => r.reason === "waiting" || r.reason === "flagged",
      );
      if (depSkipped.length) {
        setError(
          (prev) =>
            `${prev ? prev + " " : ""}${depSkipped.length} skipped — waiting on predecessors (approve each on its own card to override).`,
        );
      }
      const cancelFailures = cancelResults
        .map((r, i) =>
          r.status === "rejected"
            ? `${cancelIds[i]}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`
            : null,
        )
        .filter((m): m is string => m != null);
      if (cancelFailures.length) {
        setError(
          (prev) =>
            `${prev ? prev + " " : ""}${cancelFailures.length} promote reject-cancel(s) failed: ${cancelFailures.join("; ")}`,
        );
      }
      setSelected(new Set());
      setBulkNote("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Consequential actions ask first (T#######). Cancelling a task and merging
   * a close-ack are the irreversible ones; the confirm names exactly what
   * happens. Declining the confirm writes nothing.
   */
  function confirmVerdict(row: Approval, kind: "cancel" | "close"): boolean {
    const c = approvalConsequence(row);
    if (kind === "cancel") {
      return window.confirm(`Cancel task?\n\nThis will ${c.reject}.`);
    }
    return window.confirm(`${approvalActionLabel(row)}?\n\nThis will ${c.approve}.`);
  }

  const selectedCount = selected.size;
  const isBusy = busy != null;

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!active) return null;

  const row = current;
  const position = row ? visibleIds.indexOf(row.id) + 1 : 0;

  const queueHeader = (
    <div className="aq-queue-head">
      {visible.some((r) => r.status === "pending") ? (
        <label className="aq-check" title="Select every visible card">
          <input
            type="checkbox"
            aria-label={allVisibleSelected ? "Clear selection" : `Select visible (${visible.length})`}
            checked={allVisibleSelected}
            onChange={toggleAllVisible}
            disabled={isBusy}
          />
        </label>
      ) : null}
      <select
        className="aq-select"
        aria-label="Approval type"
        value={typeTab}
        onChange={(e) => setTypeTab(e.target.value)}
      >
        <option value="all">All types ({loaded ? queueRows.length : "…"})</option>
        {typeCounts.map(([t, n]) => (
          <option key={t} value={t}>
            {typeLabel(t)} ({n})
          </option>
        ))}
      </select>
      {!showWaiting ? <ApprovalsRankedHeader rows={queueRows} /> : null}
    </div>
  );

  const bulkBar = selectedCount ? (
    <div className="aq-bulk" role="region" aria-label="Bulk decision">
      <span className="aq-bulk-count">{selectedCount} selected</span>
      <input
        type="text"
        className="bulk-note"
        placeholder="Bulk note (optional)"
        value={bulkNote}
        disabled={isBusy}
        onChange={(e) => setBulkNote(e.target.value)}
      />
      <div className="aq-bulk-actions">
        <button
          type="button"
          className="btn btn-good"
          disabled={isBusy}
          title="Approve the selected cards. Close-acks, merges, questions and waiting cards are skipped."
          onClick={() => void bulkVerdict("approved")}
        >
          Approve {selectedCount}
        </button>
        <button
          type="button"
          className="btn btn-bad"
          disabled={isBusy}
          title="Reject the selected cards. Selected promotions cancel their tasks."
          onClick={() => void bulkVerdict("rejected")}
        >
          Reject {selectedCount}
        </button>
        <button
          type="button"
          className="btn"
          disabled={isBusy}
          onClick={() => setSelected(new Set())}
        >
          Clear
        </button>
      </div>
    </div>
  ) : null;

  const queue = (
    <div className="aq-queue" ref={queueRef} role="listbox" aria-label={showWaiting ? "Waiting approvals" : "Approvals to review"}>
      {visible.map((r) => {
        const isCur = row?.id === r.id;
        const isSel = selected.has(r.id);
        const d = deskOf(deskMap, r.id);
        const waiting = r.dep_state === "waiting";
        const flagged = r.dep_state === "flagged";
        return (
          <div
            key={r.id}
            data-aq-id={r.id}
            role="option"
            aria-selected={isCur}
            className={`aq-row${isCur ? " is-current" : ""}${isSel ? " is-selected" : ""}`}
          >
            <label className="aq-check" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={`Select ${approvalTitle(r)}`}
                checked={isSel}
                disabled={isBusy}
                onChange={() => toggleOne(r.id)}
              />
            </label>
            <button
              type="button"
              className="aq-row-main"
              onClick={() => select(r.id)}
              title={approvalTitle(r)}
            >
              <span className={`aq-action${waiting ? " is-waiting" : ""}${flagged ? " is-flagged" : ""}`}>
                {waiting ? "🔒 " : flagged ? "⚠ " : ""}
                {approvalActionLabel(r)}
              </span>
              <span className="aq-row-title">{approvalTitle(r)}</span>
              <span className="aq-row-meta">
                <span>{d.desk_name}</span>
                <time dateTime={r.created_at} title={new Date(r.created_at).toLocaleString()}>
                  {shortAge(r.created_at)}
                </time>
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );

  let detail: React.ReactNode = null;
  let actions: React.ReactNode = null;
  if (row) {
    const d = normDomain(approvalDomain(row));
    const desk = deskOf(deskMap, row.id);
    const taskIds = approvalTaskIds(row);
    const related = row.related || [];
    const irac: Irac | null = approvalIrac(row);
    const body = approvalBody(row);
    const iracText = (v: unknown): string | null =>
      Array.isArray(v) ? v.map(String).join(" ") : typeof v === "string" && v.trim() ? v : null;
    const issue = iracText(irac?.issue);
    const conclusion = iracText(irac?.conclusion);
    const narrative = body || conclusion;
    const sourceHref = wikiUrl(row.wiki_source_path);
    const externalLink = row.external_url ? (
      <a
        className="btn"
        href={row.external_url}
        target="_blank"
        rel="noreferrer"
        title="Open the external post in a new tab"
      >
        Open in new tab ↗
      </a>
    ) : null;
    const asking = askOpen.has(row.id);
    const talking = talkingId === row.id;
    const markSeen = () =>
      setAskSeen((prev) => (prev.has(row.id) ? prev : new Set(prev).add(row.id)));
    const toggleAsk = () => {
      markSeen();
      setAskOpen((prev) => {
        const next = new Set(prev);
        if (next.has(row.id)) next.delete(row.id);
        else next.add(row.id);
        return next;
      });
    };
    const toggleTalk = () => {
      markSeen();
      setTalkingId((prev) => (prev === row.id ? null : row.id));
    };
    const gooseIcons = (
      <GooseAskIcons asking={asking} talking={talking} onAsk={toggleAsk} onTalk={toggleTalk} />
    );
    const isStart = row.item_type === "task_promote" || row.item_type === "wiki_task_proposed";
    const closePrs = row.close_ack_prs ?? [];
    const skippedPrs = row.close_ack_skipped_prs ?? [];

    detail = (
      <>
        <div className="aq-detail-nav">
          <button type="button" className="btn btn-tiny aq-only-mobile" onClick={() => setPane("queue")}>
            ‹ Queue
          </button>
          <span className="aq-pos muted">
            {position} of {visible.length}
          </span>
          <button
            type="button"
            className="btn btn-tiny"
            aria-label="Previous decision"
            title="Previous (k)"
            disabled={position <= 1}
            onClick={() => step(-1)}
          >
            ‹
          </button>
          <button
            type="button"
            className="btn btn-tiny"
            aria-label="Next decision"
            title="Next (j)"
            disabled={position >= visible.length}
            onClick={() => step(1)}
          >
            ›
          </button>
          <button
            type="button"
            className="btn btn-tiny aq-only-desktop"
            aria-pressed={mode === "focus"}
            title={mode === "focus" ? "Show the queue (f / Esc)" : "Focus on this decision (f)"}
            onClick={() => onModeChange?.(mode === "focus" ? "queue" : "focus")}
          >
            {mode === "focus" ? "Show queue" : "Focus"}
          </button>
          <button
            type="button"
            className="btn-link aq-open"
            title="Open in drawer (deep-linkable)"
            onClick={() => drawer?.openEntity("approvals", row.id)}
          >
            Open ↗
          </button>
        </div>
        <div
          className="aq-detail-scroll"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          key={row.id}
        >
          <h2 className="aq-title">{approvalTitle(row)}</h2>
          <div className="aq-meta">
            <span className={`chip ${d ? `chip-${d}` : ""}`}>{d || "—"}</span>
            {isPrMergeApproval(row) ? <span className="chip chip-pr">PR merge</span> : null}
            <ApprovalRankChip approval={row} />
            <ApprovalPriorityChip approval={row} />
            <span className="muted">
              {typeLabel(row.item_type)} · {desk.desk_name} ·{" "}
              <time dateTime={row.created_at} title={new Date(row.created_at).toLocaleString()}>
                {shortAge(row.created_at)} ago
              </time>
            </span>
          </div>

          {issue ? <p className="aq-question">{issue}</p> : null}
          <DecisionConsequence row={row} />

          {/* Warnings, blockers and PR targets are never clamped. */}
          {waitPrompt ? (
            <ApproveAnywayPrompt
              title={waitPrompt.title}
              message={waitPrompt.message}
              waitingOn={waitPrompt.waitingOn}
              busy={isBusy}
              onApproveAnyway={() => void verdict(waitPrompt.id, "approved", { approveAnyway: true })}
              onDismiss={() => setWaitPrompt(null)}
            />
          ) : null}
          <ApprovalDepInfo approval={row} />
          <TaskDuplicateNotice approval={row} />
          <QuestionOriginLine approval={row} />
          {prLinkFromApproval(row) || closePrs.length || skippedPrs.length ? (
            // On a PR card the link IS the evidence the operator decides on.
            <div className="aq-prs">
              {prLinkFromApproval(row) ? (
                <div className="pr-link-row">
                  <PrLinkButton approval={row} />
                </div>
              ) : null}
              {closePrs.length || skippedPrs.length ? (
                <ul className="aq-pr-list">
                  {closePrs.map((p) => (
                    <li key={`m-${p.label}`}>
                      {p.url ? (
                        <a href={p.url} target="_blank" rel="noreferrer">
                          {p.label}
                        </a>
                      ) : (
                        p.label
                      )}{" "}
                      <span className="muted">
                        {p.state === "merged" ? "already merged" : "will be merged"}
                      </span>
                    </li>
                  ))}
                  {skippedPrs.map((p) => (
                    <li key={`s-${p.label}`}>
                      {p.label} <span className="muted">closed without merging — ignored</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {typeof row.metadata?.branch === "string" ? (
                <p className="muted mono aq-small">branch {row.metadata.branch}</p>
              ) : null}
            </div>
          ) : null}

          {narrative ? (
            <ClampText key={`n-${row.id}`} className="task-desc">
              <span className="aq-prewrap">{narrative}</span>
            </ClampText>
          ) : null}

          <ApprovalKicksOff approval={row} />

          {row.status === "pending" && row.item_type === "merge_proposal" ? (
            // Side-by-side merge review — owns the approve action for merge
            // proposals (survivor pick → merge-approve route).
            <MergeReview approval={row} note={notes[row.id]} onResolved={() => void load()} />
          ) : null}

          {row.status === "pending" && TASK_SPEC_ITEM_TYPES.has(row.item_type) ? (
            // Full (editable while backlog) task description behind the card.
            <TaskSpec approval={row} onResolved={() => void load()} />
          ) : null}

          <div className="aq-evidence-list">
            {irac ? (
              <Evidence title="Reasoning">
                <CardRenderBoundary>
                  <IracBlock irac={irac} />
                </CardRenderBoundary>
              </Evidence>
            ) : null}
            {related.length ? (
              <Evidence title={`Related records (${related.length})`}>
                <RelatedChips related={related} />
              </Evidence>
            ) : null}
            {taskIds.length || approvalWorkItemsTaskId(row) ? (
              <Evidence title={`Linked task${taskIds.length === 1 ? "" : "s"}`} defaultOpen>
                {taskIds.length ? (
                  <p className="task-desc mono">
                    {taskIds.map((id, i) => (
                      <span key={id}>
                        {i > 0 ? ", " : ""}
                        <button
                          type="button"
                          className="btn-link"
                          title={id}
                          onClick={() => drawer?.openEntity("tasks", id)}
                        >
                          {taskRefLabel(row, id)}
                        </button>
                      </span>
                    ))}
                  </p>
                ) : null}
                {approvalWorkItemsTaskId(row) ? (
                  <p className="task-desc">
                    <button
                      type="button"
                      className="btn-link"
                      data-testid="approval-work-items-link"
                      onClick={() =>
                        openTaskWorkItems(drawer, approvalWorkItemsTaskId(row) as string)
                      }
                    >
                      Work items →
                    </button>
                  </p>
                ) : null}
              </Evidence>
            ) : null}
            {row.user_copy ? (
              <Evidence title="Draft text" defaultOpen>
                <div className="aq-copy">
                  <textarea
                    readOnly
                    rows={3}
                    value={row.user_copy}
                    onFocus={(e) => e.currentTarget.select()}
                    aria-label="Text to copy"
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void copyText(row.id, row.user_copy || "")}
                  >
                    {copiedId === row.id ? "Copied ✓" : "Copy text"}
                  </button>
                </div>
              </Evidence>
            ) : null}
            {sourceHref ? (
              <Evidence title="Source">
                <p className="task-desc">
                  <a href={sourceHref} target="_blank" rel="noreferrer">
                    {row.wiki_source_path} ↗
                  </a>
                </p>
              </Evidence>
            ) : null}
            <Evidence title="Recent activity">
              <ApprovalActivity approvalId={row.id} />
            </Evidence>
            {!gooseOn ? (
              <Evidence title="Ask about this card">
                <CardChat approval={row} />
              </Evidence>
            ) : null}
          </div>

          {row.status === "pending" ? (
            <textarea
              className="aq-note"
              rows={2}
              placeholder="Note (optional) — saved with this decision"
              aria-label="Decision note"
              value={notes[row.id] || ""}
              onChange={(e) =>
                setNotes((prev) => ({
                  ...prev,
                  [row.id]: e.target.value,
                }))
              }
            />
          ) : null}

          {gooseOn && row.status === "pending" && askSeen.has(row.id) ? (
            // Inline Ask panel, mounted on first use. Read-only: it never decides.
            <ApprovalAsk
              approval={{ id: row.id, item_type: row.item_type, title: approvalTitle(row) }}
              open={asking}
              onToggle={toggleAsk}
              talking={talking}
              onTalkToggle={toggleTalk}
            />
          ) : null}
        </div>
      </>
    );

    actions =
      row.status === "pending" ? (
        <div className="aq-actions" role="group" aria-label="Decision">
          {error ? (
            <p className="aq-actions-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="actions">
            {isOptionQuestion(row) ? (
              // T#######: one Approve per option on an a-b-c question card.
              <ApprovalOptionButtons
                options={approvalOptions(row) ?? []}
                disabled={isBusy}
                onPick={(option) => void verdict(row.id, "approved", undefined, option)}
              />
            ) : row.item_type === "task_close_ack" ? (
              // Merge & close goes through close-approve only (verdict()
              // redirects the approve); confirm first, it merges PRs.
              <button
                type="button"
                className="btn btn-good"
                disabled={isBusy}
                onClick={() => {
                  if (confirmVerdict(row, "close")) void verdict(row.id, "approved");
                }}
              >
                {approvalActionLabel(row)}
              </button>
            ) : row.item_type !== "merge_proposal" ? (
              <button
                type="button"
                className="btn btn-good"
                disabled={isBusy}
                onClick={() => void verdict(row.id, "approved")}
              >
                {isStart ? "Start task" : "Approve"}
              </button>
            ) : (
              <span className="muted aq-small">Approve by choosing the survivor in Merge review.</span>
            )}
            {row.item_type === "task_promote" ? (
              // T#######: Cancel task cancels the linked task (it will not
              // be worked) via reject-cancel — never Skip, never a dismissal.
              <button
                type="button"
                className="btn btn-bad"
                disabled={isBusy}
                title="Cancel the linked task — it will not be worked"
                onClick={() => {
                  if (confirmVerdict(row, "cancel"))
                    void verdict(row.id, "rejected", { cancelTask: true });
                }}
              >
                Cancel task
              </button>
            ) : row.item_type === "wiki_task_proposed" ? (
              <button
                type="button"
                className="btn btn-bad"
                disabled={isBusy}
                title="Cancel the proposed task — it will not be worked"
                onClick={() => {
                  if (confirmVerdict(row, "cancel")) void verdict(row.id, "rejected");
                }}
              >
                Cancel task
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-bad"
                disabled={isBusy}
                onClick={() => void verdict(row.id, "rejected")}
              >
                {row.item_type === "task_close_ack" ? "Send back" : "Reject"}
              </button>
            )}
            {/* T#######: Keep in backlog / Dismiss on every card — dismisses
                the card only; the linked task/entity is left untouched. */}
            <button
              type="button"
              className="btn"
              disabled={isBusy}
              title="Dismiss this card only — nothing else is changed"
              onClick={() => void verdict(row.id, "rejected", { backlog: true })}
            >
              {isStart ? "Keep in backlog" : "Dismiss"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={position >= visible.length}
              title="Skip — browse to the next card without deciding (j)"
              onClick={() => step(1)}
            >
              Skip
            </button>
            {externalLink}
            {gooseOn ? gooseIcons : null}
          </div>
        </div>
      ) : null;
  }

  const emptyText = error
    ? "Couldn't load approvals."
    : queueRows.length === 0
      ? showWaiting
        ? "Nothing is waiting on predecessors."
        : search.trim() || desk
          ? "No pending approvals match these filters."
          : "All caught up — no pending approvals."
      : "No pending approvals in this type.";

  return (
    <>
      {!embedded ? (
        <div className="panel-head">
          <h1>Approvals</h1>
        </div>
      ) : null}

      <RelFilterBanner state={relFilter} shown={visible.length} noun="Approvals" />

      {error && !row ? <div className="error">{error}</div> : null}

      {!loaded ? (
        <div className="empty" role="status">
          Loading approvals…
        </div>
      ) : (
        <div
          ref={splitRef}
          className={`aq-split${mode === "focus" ? " is-focus" : ""}`}
          data-pane={pane}
        >
          <section className="aq-queue-col" aria-label="Queue">
            {queueHeader}
            {bulkBar}
            {visible.length ? queue : <div className="empty aq-empty">{emptyText}</div>}
          </section>
          <section className="aq-detail" aria-label="Decision">
            {row ? (
              <>
                {detail}
                {actions}
              </>
            ) : (
              <div className="empty aq-empty">{emptyText}</div>
            )}
          </section>
        </div>
      )}
    </>
  );
  },
);
