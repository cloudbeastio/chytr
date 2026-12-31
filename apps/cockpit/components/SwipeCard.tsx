"use client";

import { approvalWorkItemsTaskId, openTaskWorkItems } from "@/lib/taskFocus";
import { useCallback, useRef, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { PrLinkButton } from "@/components/PrLinkButton";
import { RelatedChips } from "@/components/RelatedChips";
import { normDomain } from "@/lib/domain";
import { isPrMergeApproval, PR_MERGE_ITEM_TYPE, prLinkFromApproval } from "@/lib/prLink";
import { ApprovalConsequence } from "@/components/ApprovalConsequence";
import { ApprovalDepInfo, ApprovalPriorityChip, ApprovalRankChip } from "@/components/ApprovalDepInfo";
import { ApprovalKicksOff } from "@/components/ApprovalKicksOff";
import { TaskDuplicateNotice } from "@/components/TaskDuplicateNotice";
import { iracFirstLine } from "@/lib/irac";
import { approvalOptions } from "@/lib/approvalOptions";
import type { Approval } from "@/lib/types";

export type SwipeDirection = "left" | "right" | "up" | "down";

/**
 * Card face vocabulary — reimplemented locally per drone file-ownership scope
 * (see (internal design doc) §2).
 * Deliberately NOT imported from ApprovalsList.tsx (a different drone's lane;
 * that file also keeps `IracBlock`/`iracPoints` private today — lifting them
 * into a shared module is a named P2 prerequisite, not P1 scope).
 */
const TYPE_LABELS: Record<string, string> = {
  merge_proposal: "Entity merge",
  scorecard_action: "Scorecard",
  wiki_stage2_flag: "Stage-2 flag",
  wiki_recommendation: "Recommendation",
  wiki_task_open: "Open task",
  wiki_commitment: "Commitment",
  task_promote: "Promote task",
  task_close_ack: "Close ack",
  cockpit_question: "Question",
  sdr_draft: "SDR draft",
  sdr_x_reply: "X reply draft",
  // Typed graph cards (2026-08-05_strategic-meeting-approvals.md §4.3). The
  // card body already names both endpoints — the producer resolves them at mint
  // per the card_display contract — so only the type chip needs a label here.
  graph_entity_create: "Entity create",
  graph_entity_update: "Entity update",
  graph_entity_merge: "Entity merge",
  graph_entity_link: "Entity link",
  project_create: "New project",
  content_publish: "Send content",
  // PR-merge cards (the operator, 2026-08-09) — visually distinct from the generic
  // `manual` card so a merge decision is recognisable at a glance in the deck.
  [PR_MERGE_ITEM_TYPE]: "PR merge",
};

function humanizedTypeLabel(itemType: string): string {
  return TYPE_LABELS[itemType] || itemType.replace(/_/g, " ");
}

function approvalDomainValue(a: Approval): string | null {
  const meta = a.metadata || {};
  return (meta.domain as string) || null;
}

/** Mirrors `approvalTitle()` in ApprovalsList.tsx (reimplemented, not shared —
 * see file-header note). Exported so SwipeDeck doesn't need its own copy. */
export function approvalTitle(a: Approval): string {
  if (a.title) return a.title;
  const snap = a.item_snapshot || {};
  const name =
    (typeof snap.new_contact_name === "string" && snap.new_contact_name) ||
    (typeof snap.candidate_canonical_name === "string" &&
      snap.candidate_canonical_name) ||
    null;
  if (a.item_type === "merge_proposal" && name) return `Merge: ${name}`;
  if (a.item_type === "scorecard_action" && typeof snap.action === "string") {
    return snap.action;
  }
  return a.item_type;
}

type IracText = string | string[];
type Irac = {
  issue?: IracText;
  conclusion?: IracText;
  confidence?: string;
};

/** metadata.irac — card face only needs Issue + Conclusion as one-line prose
 * (the operator, 2026-07-24 IRAC convention: Issue/Conclusion stay prose, Rules/
 * Analysis are bulleted). The full bulleted block lives in the P2 detail
 * stack via the (to-be-lifted) shared `IracBlock`. */
function approvalIrac(a: Approval): Irac | null {
  const raw = a.metadata?.irac;
  if (!raw || typeof raw !== "object") return null;
  const irac = raw as Irac;
  return irac.issue || irac.conclusion ? irac : null;
}

function firstLine(text: IracText | undefined): string {
  return iracFirstLine(text);
}

/** Fallback body when no IRAC — mirrors `approvalBody()` in ApprovalsList.tsx
 * (reimplemented locally, see file-header note). */
function approvalBody(a: Approval): string | null {
  if (a.summary) return a.summary;
  const snap = a.item_snapshot || {};
  if (typeof snap.reason === "string" && snap.reason.trim()) return snap.reason;
  if (typeof snap.heard_as === "string" && snap.heard_as.trim()) return snap.heard_as;
  if (typeof snap.description === "string" && snap.description.trim()) {
    return snap.description;
  }
  return null;
}

/**
 * Agent question-card options convention (design doc §6.3 "Agent-asks-you
 * question cards" — the review-queue forced-yes / a-b-c / clarify convention,
 * `(internal review queue)` "How to present decisions to the reviewer").
 *
 * A `cockpit_question` approval is an **a-b-c** card when it carries a
 * non-empty string array of options, ranked best-first (mirrors the
 * review-queue "a/b/c on recommendations" convention). Convention (this
 * drone, 2026-07-24 — open question #8 in the design doc was left
 * unresolved; the toast `note` / PATCH `decision_notes` is the chosen
 * selection-encoding channel, see SwipeDeck.commitVerdict):
 *   - **Primary:** `metadata.options: string[]`.
 *   - **Fallback:** `item_snapshot.options: string[]` — for producers that
 *     only populate the snapshot (e.g. a Stage-2-style flag payload).
 * A `cockpit_question` with neither renders as a **forced-yes** card (plain
 * swipe, gesture hint only) with a "clarify" escape hatch that opens the
 * detail stack for a free-text answer via `CardChat` — the **clarify** leg
 * of the same convention.
 */
// T#######: approvalOptions() moved to lib/approvalOptions.ts so every approve
// surface (and the server guard) reads options the same way.

/** `task_promote` / `task_close_ack` cards front one (or more) `public.tasks`
 * rows in `metadata.task_ids` (see `(internal agent config)` — both minting RPCs
 * always write this array). the operator wants to open the real task in the Tasks-board
 * drawer before swiping, not just read the ~80-char summary — so the card face
 * itself carries a link, not only the tap-to-expand detail stack. */
const TASK_LINK_ITEM_TYPES = new Set([
  "task_promote",
  "task_close_ack",
  "wiki_task_proposed",
]);

function approvalTaskIds(a: Approval): string[] {
  const fromMeta = a.metadata?.task_ids;
  const fromOa = a.on_approve?.task_ids;
  const out: string[] = [];
  for (const raw of [fromMeta, fromOa]) {
    if (!Array.isArray(raw)) continue;
    for (const v of raw) {
      if (typeof v === "string" && v.trim()) out.push(v);
    }
  }
  return out;
}

const OPTION_LABELS = "abcdefghijklmnopqrstuvwxyz";

/** Drag-threshold + velocity fling — hand-rolled Pointer Events, no gesture
 * library (design doc §7-P1: "the interaction is simple ... a dependency is
 * weight for behavior we fully control"). Tuned for thumb-speed swipes. */
const DRAG_THRESHOLD_PX = 110;
const VELOCITY_FLING = 0.55; // px/ms
const TAP_SLOP_PX = 6;

export function SwipeCard({
  approval,
  interactive,
  stackDepth = 0,
  position,
  total,
  onSwipe,
  onExpand,
  onOption,
}: {
  approval: Approval;
  /** Only the top card is interactive (draggable/tappable); cards further
   * back in the stack render as an inert visual peek. */
  interactive: boolean;
  /** 0 = top card; 1 = the next card peeking behind it, etc. */
  stackDepth?: number;
  position?: number;
  total?: number;
  onSwipe: (dir: SwipeDirection) => void;
  onExpand: () => void;
  /** a-b-c question cards only (§6.3) — fires with the tapped option's exact
   * text. Optional: only the top interactive card wires it (SwipeDeck). */
  onOption?: (optionText: string) => void;
}) {
  const [drag, setDrag] = useState({ x: 0, y: 0, dragging: false });
  const pointerIdRef = useRef<number | null>(null);
  const drawer = useEntityDrawerOptional();
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const lastMoveRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const velocityRef = useRef({ vx: 0, vy: 0 });

  const resetDrag = useCallback(() => setDrag({ x: 0, y: 0, dragging: false }), []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pointerIdRef.current = e.pointerId;
      startRef.current = { x: e.clientX, y: e.clientY };
      lastMoveRef.current = { x: e.clientX, y: e.clientY, t: performance.now() };
      velocityRef.current = { vx: 0, vy: 0 };
      setDrag({ x: 0, y: 0, dragging: true });
    },
    [interactive],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || pointerIdRef.current !== e.pointerId || !startRef.current) {
        return;
      }
      const dx = e.clientX - startRef.current.x;
      const dy = e.clientY - startRef.current.y;
      const now = performance.now();
      if (lastMoveRef.current) {
        const dt = Math.max(1, now - lastMoveRef.current.t);
        velocityRef.current = {
          vx: (e.clientX - lastMoveRef.current.x) / dt,
          vy: (e.clientY - lastMoveRef.current.y) / dt,
        };
      }
      lastMoveRef.current = { x: e.clientX, y: e.clientY, t: now };
      setDrag({ x: dx, y: dy, dragging: true });
    },
    [interactive],
  );

  const endDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || pointerIdRef.current !== e.pointerId) return;
      pointerIdRef.current = null;
      const { x, y } = drag;
      const { vx, vy } = velocityRef.current;
      const absX = Math.abs(x);
      const absY = Math.abs(y);
      startRef.current = null;
      lastMoveRef.current = null;

      // A near-zero-movement pointer-up is a tap → open the detail stack
      // (design §3: "Swipe up / tap → Open detail stack").
      if (absX < TAP_SLOP_PX && absY < TAP_SLOP_PX) {
        resetDrag();
        onExpand();
        return;
      }

      if (absX >= absY) {
        if (x > DRAG_THRESHOLD_PX || vx > VELOCITY_FLING) {
          resetDrag();
          onSwipe("right");
          return;
        }
        if (x < -DRAG_THRESHOLD_PX || vx < -VELOCITY_FLING) {
          resetDrag();
          onSwipe("left");
          return;
        }
      } else {
        if (y < -DRAG_THRESHOLD_PX || vy < -VELOCITY_FLING) {
          resetDrag();
          onSwipe("up");
          return;
        }
        if (y > DRAG_THRESHOLD_PX || vy > VELOCITY_FLING) {
          resetDrag();
          onSwipe("down");
          return;
        }
      }
      // Below threshold — snap back.
      resetDrag();
    },
    [interactive, drag, onSwipe, onExpand, resetDrag],
  );

  const domain = normDomain(approvalDomainValue(approval));
  const irac = approvalIrac(approval);
  const body = irac ? null : approvalBody(approval);
  const related = approval.related || [];

  // §6.3 question-card face: only the top interactive card gets the
  // gesture-meaning hint / option buttons / clarify escape hatch — a peek
  // card behind it can't be swiped or tapped yet.
  const isQuestion = approval.item_type === "cockpit_question";
  const options = isQuestion ? approvalOptions(approval) : null;
  const stopCardGesture = (e: React.PointerEvent | React.MouseEvent) => e.stopPropagation();

  // task_promote / task_close_ack: an "Open task" link straight on the card
  // face — the operator can review the real task in the Tasks-board drawer before
  // swiping, without first tapping through to the detail stack.
  const taskIds = TASK_LINK_ITEM_TYPES.has(approval.item_type)
    ? approvalTaskIds(approval)
    : [];
  // T#######: close acks and review / CoS needs_joe questions link straight to
  // the drawer's Work items section (sessions, PRs, Message agent).
  const workItemsTaskId = approvalWorkItemsTaskId(approval);

  // Any card carrying metadata.pr_url gets the link on its face — not only
  // `pr_merge` ones. The live cards that motivated this (e.g. "Merge PR #501")
  // were minted as `manual`, so gating on item_type would miss them.
  const hasPrLink = prLinkFromApproval(approval) != null;
  const isPrMerge = isPrMergeApproval(approval);

  const rotate = drag.x / 14;
  const rightOpacity = Math.max(0, Math.min(1, drag.x / DRAG_THRESHOLD_PX));
  const leftOpacity = Math.max(0, Math.min(1, -drag.x / DRAG_THRESHOLD_PX));

  const style: React.CSSProperties = stackDepth
    ? {
        transform: `translateY(${stackDepth * 10}px) scale(${1 - stackDepth * 0.035})`,
        opacity: Math.max(0.4, 1 - stackDepth * 0.35),
        zIndex: 10 - stackDepth,
      }
    : {
        transform: `translate(${drag.x}px, ${drag.y}px) rotate(${rotate}deg)`,
        transition: drag.dragging ? "none" : "transform 0.28s ease",
        zIndex: 10,
        cursor: drag.dragging ? "grabbing" : "grab",
      };

  return (
    <div
      className={stackDepth === 0 ? "swipe-card swipe-card-top" : "swipe-card"}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role={interactive ? "group" : undefined}
      aria-label={interactive ? approvalTitle(approval) : undefined}
    >
      {interactive ? (
        <>
          <div className="swipe-stamp swipe-stamp-approve" style={{ opacity: rightOpacity }}>
            APPROVE
          </div>
          <div className="swipe-stamp swipe-stamp-reject" style={{ opacity: leftOpacity }}>
            REJECT
          </div>
        </>
      ) : null}

      <div className="swipe-card-head">
        <span className={`chip ${domain ? `chip-${domain}` : ""}`}>{domain || "—"}</span>
        {isPrMerge ? <span className="chip chip-pr">PR merge</span> : null}
        <ApprovalRankChip approval={approval} />
        <ApprovalPriorityChip approval={approval} />
        <span className="swipe-card-type">{humanizedTypeLabel(approval.item_type)}</span>
        {typeof position === "number" && typeof total === "number" && total > 0 ? (
          <span className="swipe-card-pos mono">
            {position} of {total}
          </span>
        ) : null}
      </div>

      <h2 className="swipe-card-title">{approvalTitle(approval)}</h2>
      <ApprovalDepInfo approval={approval} />
      <ApprovalKicksOff approval={approval} />
      <ApprovalConsequence approval={approval} />

      {interactive && isQuestion && !(options && options.length) ? (
        // Forced-yes card face (§6.3): no options — plain swipe, gesture
        // meaning spelled out since APPROVE/REJECT stamps only appear
        // mid-drag.
        <p className="swipe-card-question-hint">→ yes &nbsp;·&nbsp; ← no</p>
      ) : null}

      {irac ? (
        <div className="swipe-card-irac">
          {firstLine(irac.issue) ? (
            <p className="swipe-card-irac-line">
              <span className="swipe-card-irac-label">Issue</span>
              {firstLine(irac.issue)}
            </p>
          ) : null}
          {firstLine(irac.conclusion) ? (
            <p className="swipe-card-irac-line">
              <span className="swipe-card-irac-label">Conclusion</span>
              {firstLine(irac.conclusion)}
              {irac.confidence ? (
                <span className="chip swipe-card-conf">{irac.confidence}</span>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : body ? (
        <p className="task-desc swipe-card-body">{body}</p>
      ) : null}

      <TaskDuplicateNotice approval={approval} />

      {interactive && isQuestion && options && options.length ? (
        // a-b-c card face (§6.3): one button per ranked option. Selecting an
        // option commits an "approved" verdict with the choice pre-filled
        // into the note (SwipeDeck.commitVerdict / onOption) — never swiped,
        // so pointer events here must not fall through to the drag/tap
        // handlers on the outer card div.
        <div className="swipe-card-options" onPointerDown={stopCardGesture}>
          {options.map((opt, i) => (
            <button
              key={`${i}-${opt}`}
              type="button"
              className="btn swipe-card-option-btn"
              onClick={(e) => {
                stopCardGesture(e);
                onOption?.(opt);
              }}
            >
              <span className="swipe-card-option-label">
                {OPTION_LABELS[i] || i + 1}.
              </span>{" "}
              {opt}
            </button>
          ))}
        </div>
      ) : null}

      {interactive && isQuestion ? (
        <button
          type="button"
          className="btn-link swipe-card-clarify"
          onPointerDown={stopCardGesture}
          onClick={(e) => {
            stopCardGesture(e);
            onExpand();
          }}
        >
          {options && options.length ? "None of these — clarify" : "Need to explain — clarify"}
        </button>
      ) : null}

      {interactive && hasPrLink ? (
        // The link must not fall through to the drag/tap handlers on the outer
        // card div — same stopCardGesture discipline as the option buttons.
        <div className="swipe-card-prlink" onPointerDown={stopCardGesture}>
          <PrLinkButton
            approval={approval}
            onClick={stopCardGesture}
            onPointerDown={stopCardGesture}
          />
        </div>
      ) : null}

      {interactive && workItemsTaskId ? (
        <div className="swipe-card-tasklinks" onPointerDown={stopCardGesture}>
          <button
            type="button"
            className="btn-link"
            data-testid="approval-work-items-link"
            onClick={(e) => {
              stopCardGesture(e);
              openTaskWorkItems(drawer, workItemsTaskId);
            }}
            title="Open the task's work items: sessions, PRs, message an agent"
          >
            Work items →
          </button>
        </div>
      ) : null}

      {interactive && taskIds.length ? (
        <div className="swipe-card-tasklinks" onPointerDown={stopCardGesture}>
          {taskIds.map((id, i) => (
            <button
              key={id}
              type="button"
              className="btn-link"
              onClick={(e) => {
                stopCardGesture(e);
                drawer?.openEntity("tasks", id);
              }}
              title={id}
            >
              {/* Prefer the task's short id (T#######) — on a deck card that
                  the operator swipes without expanding, the short id is what he can
                  quote later. Falls back to the positional label when
                  the short-id enrichment was unavailable. */}
              {approval.task_short_ids?.[id]
                ? `Open ${approval.task_short_ids[id]}`
                : taskIds.length > 1
                  ? `Open task ${i + 1}`
                  : "Open task"}
            </button>
          ))}
        </div>
      ) : null}

      {related.length ? <RelatedChips related={related} /> : null}

      <style>{QUESTION_CARD_STYLE}</style>
    </div>
  );
}

const QUESTION_CARD_STYLE = `
.swipe-card-prlink {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  margin: 0.1rem 0 0.35rem;
}
.swipe-card-tasklinks {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  margin: 0.1rem 0 0.3rem;
}
.swipe-card-question-hint {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--muted);
}
.swipe-card-options {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  max-height: 12rem;
  overflow-y: auto;
  padding-right: 0.1rem;
}
.swipe-card-option-btn {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
  width: 100%;
  text-align: left;
  white-space: normal;
}
.swipe-card-option-label {
  flex: 0 0 auto;
  font-weight: 700;
  color: var(--muted);
}
.swipe-card-clarify {
  align-self: flex-start;
  margin-top: 0.1rem;
}
`;
