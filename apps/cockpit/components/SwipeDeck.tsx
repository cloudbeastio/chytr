"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { approvalTitle, SwipeCard, type SwipeDirection } from "@/components/SwipeCard";
import SwipeDetail from "@/components/SwipeDetail";
import VoiceControls, { type VoiceCard } from "@/components/VoiceControls";
import GooseCall from "@/components/GooseCall";
import { GooseAskIcons } from "@/components/ApprovalsList";
import { ApprovalAsk } from "@/components/goose/ApprovalAsk";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { GooseTalk } from "@/components/goose/GooseTalk";
import type { GooseContextRef } from "@/lib/goose/contracts";
import { apiGet, apiSend, ApiRequestError } from "@/lib/api/client";
import { ApprovalDepInfo, ApprovalsRankedHeader, ApproveAnywayPrompt } from "@/components/ApprovalDepInfo";
import { ApprovalKicksOff } from "@/components/ApprovalKicksOff";
import { depLabelWithReason, isQueueHidden, renumberQueue } from "@/lib/approvalQueueView";
import { hasSelectedPrefix, isOptionQuestion } from "@/lib/approvalOptions";
import { flushDeckEvents, logDeckEvent, type DeckInputMode } from "@/lib/deckEvents";
import type { GooseToolResult } from "@/lib/gooseCall";
import { recordApprovalNavVisit } from "@/lib/approvalNav";
import type { Approval } from "@/lib/types";

/**
 * "Goose" drive-mode card face — title + IRAC issue/conclusion as one-line
 * prose, the SAME extraction `SwipeCard.tsx` uses for the visible card (that
 * file keeps `approvalIrac`/`firstLine` private, so this is a small local
 * reimplementation rather than a cross-file import — the same pattern
 * `SwipeCard.tsx` itself documents for `IracBlock`/`iracPoints`). Read-aloud
 * only needs one line each, not the full bulleted detail-stack IRAC block.
 */
type VoiceIracText = string | string[];
function voiceFirstLine(text: VoiceIracText | undefined): string {
  if (!text) return "";
  const s = Array.isArray(text) ? text[0] : text.split(/\n+/)[0];
  return (s || "").trim();
}
function voiceCardFromApproval(a: Approval): VoiceCard {
  const irac = (a.metadata?.irac || null) as { issue?: VoiceIracText; conclusion?: VoiceIracText } | null;
  return {
    id: a.id,
    title: approvalTitle(a),
    issue: voiceFirstLine(irac?.issue),
    conclusion: voiceFirstLine(irac?.conclusion),
  };
}

/** Client-side optimistic undo delay (design doc §3 "Decision — undo is
 * client-side optimistic delay, not a server grace column"). No schema
 * change: the PATCH only fires once this window elapses. */
const UNDO_WINDOW_MS = 5000;
/** Informational ("already decided elsewhere") toasts self-dismiss. */
const INFO_TOAST_MS = 6000;

type VerdictStatus = "approved" | "rejected";

type WaitPromptState = {
  approval: Approval;
  buf: PendingVerdict | null;
  note?: string;
  message: string;
  waitingOn: Array<{ label: string }>;
};

type PendingVerdict = {
  approval: Approval;
  status: VerdictStatus;
  /** T#######: rejected-as-Backlog — card dismissed, no reject side effects. */
  backlog?: boolean;
  note: string;
  startedAt: number;
  timeoutId: number;
  /** ms from card_shown to the swipe — frozen at decision time for the
   * deck_events ledger (design §5). */
  latencyMs: number | null;
  inputMode: DeckInputMode;
  rank: number | null;
};

type ToastState = {
  id: string;
  title: string;
  status: VerdictStatus;
  backlog?: boolean;
  note: string;
  noteOpen: boolean;
  /** Toasts for a live buffered verdict show Undo/note; info toasts (e.g.
   * "already decided elsewhere") don't — distinguished by not being present
   * in pendingRef at render time. */
  info?: boolean;
};

/** Approvals API response shape from `app/cockpit/api/approvals/[id]/route.ts`
 * PATCH handler today: `jsonOk({ ok: true, id, status })`. `updated` is NOT
 * currently returned — `resolveApproval` (lib/cbmain.ts) guards the update
 * with `.eq("status","pending")` but never checks the affected row count, so
 * a second device's PATCH on an already-decided card returns success
 * regardless (REVIEW-FIX #7 in the design doc). This type/check is written
 * forward-compatible with that fix landing later; until then `updated` is
 * always undefined and the "already decided" toast never fires. See the
 * Integration TODOs in this drone's final report — that route/lib file is
 * not owned by this build lane. */
type PatchResponse = { ok: boolean; id: string; status: string; updated?: number };

function recordDeckVerdict(buf: PendingVerdict) {
  logDeckEvent({
    event_type: "verdict",
    approval_id: buf.approval.id,
    item_type: buf.approval.item_type,
    verdict: buf.status,
    latency_ms: buf.latencyMs,
    input_mode: buf.inputMode,
    rank: buf.rank,
    text: buf.note || null,
  });
}

/** Imperative refresh handle (the operator, 2026-09-23 — Approvals page Refresh button):
 * lets the shared `ApprovalsWorkspace` toolbar re-trigger this component's own
 * `load()` instead of forking a one-off fetch path. */
export type SwipeDeckHandle = { refresh: () => Promise<void> };

type SwipeDeckProps = {
  /** Seam for the P2 detail stack (entity drawers, fused timeline, evidence
   * links). Default renders a placeholder sheet — see design doc §7-P1:
   * "P1: renders a placeholder sheet saying detail arrives in P2 — keep the
   * seam clean". */
  renderDetail?: (approval: Approval, close: () => void) => React.ReactNode;
};

export const SwipeDeck = forwardRef<SwipeDeckHandle, SwipeDeckProps>(
  function SwipeDeck({ renderDetail }, ref) {
  const [queue, setQueue] = useState<Approval[] | null>(null); // null = loading
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastState[]>([]);
  const [detailApproval, setDetailApproval] = useState<Approval | null>(null);
  // T#######: cards held on predecessors are not in the deck; approve that the
  // server refuses as `waiting` surfaces here with an explicit override.
  const [waitingCount, setWaitingCount] = useState(0);
  /** T#######: visible server rows — the "Ranked by CoS as of" header reads them. */
  const [allRows, setAllRows] = useState<Approval[]>([]);
  // Per-card prompts keyed by approval id — a second 409 must not overwrite
  // the first.
  const [waitPrompts, setWaitPrompts] = useState<Record<string, WaitPromptState>>({});
  const [waitBusy, setWaitBusy] = useState<Record<string, boolean>>({});
  /** Deep link target (?approval=<id>) — opened once, even when waiting. */
  const deepLinkRef = useRef<string | null>(null);
  const deepLinkDoneRef = useRef(false);

  const pendingRef = useRef<Map<string, PendingVerdict>>(new Map());
  /** When (and at what deck position) the current top card was shown — the
   * base for verdict latency_ms and rank in the deck_events ledger. */
  const shownAtRef = useRef<{ id: string; at: number; rank: number } | null>(null);
  /** Ids flushed (PATCHed) this session — excluded from a later refetch merge
   * so a buffered-then-flushed card can't reappear before the server has
   * caught up (REVIEW-FIX #7 "refetch reconciliation"). */
  const decidedRef = useRef<Set<string>>(new Set());
  const initialTotalRef = useRef<number | null>(null);
  /** Last full server list (incl. waiting) — deep links resolve against it. */
  const allRef = useRef<Approval[]>([]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await apiGet<{ approvals: Approval[] }>("/cockpit/api/approvals");
      const all = res.approvals || [];
      allRef.current = all;
      // T#######: hidden = waiting AND unranked; ranked waiting cards stay in
      // the deck at their CoS slot (locked — approve asks to override).
      setWaitingCount(all.filter((a) => isQueueHidden(a)).length);
      setAllRows(all.filter((a) => !isQueueHidden(a)));
      const filtered = all
        // T#######: server order IS the deck order (dependency order, then
        // priority, due, age — `queue_rank`); waiting cards are hidden until
        // their predecessors are done. With no dependency data the server
        // falls back to its original order, so re-sort oldest-first then
        // (REVIEW-FIX #3 age-recall proxy) only when no card carries a rank.
        .filter((a) => !isQueueHidden(a))
        .slice()
        .sort((a, b) =>
          typeof a.queue_rank === "number" && typeof b.queue_rank === "number"
            ? 0
            : new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
        )
        // Exclude anything buffered-but-unflushed or already flushed this
        // session so a refetch can't resurrect a card mid-decision.
        .filter((a) => !pendingRef.current.has(a.id) && !decidedRef.current.has(a.id));
      // Re-apply dependency order + renumber so a card released by a verdict
      // takes its ranked slot and the #labels read 1..N in deck order.
      const rows = renumberQueue(filtered);
      if (!deepLinkDoneRef.current && deepLinkRef.current) {
        deepLinkDoneRef.current = true;
        const target = all.find((a) => a.id === deepLinkRef.current);
        if (target) {
          recordApprovalNavVisit(target.id, approvalTitle(target));
          logDeckEvent({
            event_type: "detail_opened",
            approval_id: target.id,
            item_type: target.item_type,
          });
          setDetailApproval(target);
        } else {
          setError("That approval was not found — it may already be decided.");
        }
      }
      if (initialTotalRef.current === null) {
        initialTotalRef.current = rows.length;
      }
      setQueue(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setQueue((prev) => prev ?? []);
    }
  }, []);

  useImperativeHandle(ref, () => ({ refresh: load }), [load]);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    deepLinkRef.current = sp.get("approval") || sp.get("card") || null;
    void load();
  }, [load]);

  const clearToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Declared before commitVerdict so the merge_proposal approve-guard there can
  // route into the detail stack (same function the ⋯ button / ↑ key call).
  const expand = useCallback((approval: Approval) => {
    recordApprovalNavVisit(approval.id, approvalTitle(approval));
    logDeckEvent({
      event_type: "detail_opened",
      approval_id: approval.id,
      item_type: approval.item_type,
    });
    setDetailApproval(approval);
  }, []);

  const firePatch = useCallback(
    async (id: string) => {
      const buf = pendingRef.current.get(id);
      if (!buf) return;
      pendingRef.current.delete(id);
      decidedRef.current.add(id);
      clearToast(id);
      // The durable verdict event is logged only AFTER the PATCH succeeds
      // (design §5 undo-netting + T####### follow-up): a refused/failed write
      // must leave no verdict in the ledger.
      const recordVerdict = () => recordDeckVerdict(buf);
      try {
        // task_close_ack cards must never be approved via the generic PATCH
        // (a bare status='approved' UPDATE) — that skips the linked PR
        // merge-readiness gate entirely. Route the approve through
        // close-approve instead; reject (and every other item_type's
        // approve) keeps the plain PATCH. close-approve's response shape
        // differs from PatchResponse (no `updated` count), so the
        // "already decided elsewhere" toast — which only makes sense for the
        // PATCH's `{updated:0}` contract — is skipped on this branch; a
        // failed gate/merge still surfaces via the catch below, same as any
        // other error on this path.
        if (buf.status === "approved" && buf.approval.item_type === "task_close_ack") {
          await apiSend(`/cockpit/api/approvals/${id}/close-approve`, "POST", {
            note: buf.note || undefined,
          });
          recordVerdict();
        } else {
          const res = await apiSend<PatchResponse>(
            buf.backlog
              ? `/cockpit/api/approvals/${id}/backlog`
              : `/cockpit/api/approvals/${id}`,
            buf.backlog ? "POST" : "PATCH",
            {
              ...(buf.backlog ? {} : { status: buf.status }),
              note: buf.note || undefined,
            },
          );
          recordVerdict();
          if (typeof res.updated === "number" && res.updated === 0) {
            const infoId = `already-decided:${id}:${Date.now()}`;
            setToasts((prev) => [
              ...prev,
              {
                id: infoId,
                title: `"${approvalTitle(buf.approval)}" was already decided elsewhere`,
                status: buf.status,
                note: "",
                noteOpen: false,
                info: true,
              },
            ]);
            window.setTimeout(() => clearToast(infoId), INFO_TOAST_MS);
          }
        }
        // Re-fetch dependency state: a released successor takes its ranked slot.
        void load();
      } catch (e) {
        // Nothing was recorded: the card is still pending server-side.
        decidedRef.current.delete(id);
        if (e instanceof ApiRequestError && e.status === 409 && e.waitingOn) {
          // Server refused: unmet predecessors. Keyed per card (T#######); the
          // refetch decides whether the card belongs in the deck (waiting ones
          // do not) while the prompt offers the explicit override.
          setWaitPrompts((prev) => ({
            ...prev,
            [id]: {
              approval: buf.approval,
              buf,
              note: buf.note || undefined,
              message: e.message,
              waitingOn: e.waitingOn!.map((w) => ({ label: depLabelWithReason(w) })),
            },
          }));
          void load();
          return;
        }
        setQueue((prev) =>
          prev && !prev.some((a) => a.id === id) ? [buf.approval, ...prev] : prev,
        );
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [clearToast, load],
  );

  const commitVerdict = useCallback(
    (
      approval: Approval,
      status: VerdictStatus,
      inputMode: DeckInputMode = "swipe",
      // a-b-c question-card selection (§6.3, SwipeCard.onOption) pre-fills
      // the note as "selected: <option text>" — the chosen encoding channel
      // for open design-doc question #8 (see SwipeCard.approvalOptions doc
      // comment). Every other caller omits this and keeps today's behavior.
      initialNote = "",
      backlog = false,
    ) => {
      // A merge proposal can't be plain-approved: approving one must carry a
      // chosen survivor (metadata.merge_decision + on_approve, written by the
      // merge-approve route) or the DB-side merge silently never executes.
      // Redirect every approve input (swipe/button/keyboard/voice) into the
      // detail stack's merge review instead. Reject flows through unchanged.
      if (status === "approved" && approval.item_type === "merge_proposal") {
        expand(approval);
        return;
      }
      // T#######: an a-b-c question card is answered by picking an option
      // (the server refuses a bare approve with 422). A swipe/keyboard/voice
      // approve without a pick opens the card so the operator chooses one.
      if (status === "approved" && isOptionQuestion(approval) && !hasSelectedPrefix(initialNote)) {
        expand(approval);
        return;
      }
      setQueue((prev) => (prev ? prev.filter((a) => a.id !== approval.id) : prev));
      const startedAt = Date.now();
      const shown = shownAtRef.current;
      const onTop = shown && shown.id === approval.id;
      const timeoutId = window.setTimeout(() => void firePatch(approval.id), UNDO_WINDOW_MS);
      pendingRef.current.set(approval.id, {
        approval,
        status,
        backlog,
        note: initialNote,
        startedAt,
        timeoutId,
        latencyMs: onTop ? startedAt - shown.at : null,
        inputMode,
        rank: onTop ? shown.rank : null,
      });
      setToasts((prev) => [
        ...prev,
        {
          id: approval.id,
          title: approvalTitle(approval),
          status,
          backlog,
          note: initialNote,
          // Open the note field immediately when pre-filled so the operator sees
          // exactly what was recorded (still editable before the 5s undo
          // window elapses).
          noteOpen: Boolean(initialNote),
        },
      ]);
    },
    [firePatch, expand],
  );

  // a-b-c question-card option tap (§6.3) — always an "approved" verdict
  // (the option itself IS the answer), swipe input mode, note pre-filled.
  const commitOption = useCallback(
    (approval: Approval, optionText: string) => {
      commitVerdict(approval, "approved", "swipe", `selected: ${optionText}`);
    },
    [commitVerdict],
  );

  const undo = useCallback(
    (id: string) => {
      const buf = pendingRef.current.get(id);
      if (!buf) return;
      window.clearTimeout(buf.timeoutId);
      pendingRef.current.delete(id);
      clearToast(id);
      logDeckEvent({
        event_type: "undo",
        approval_id: id,
        item_type: buf.approval.item_type,
        verdict: buf.status,
        input_mode: buf.inputMode,
      });
      setQueue((prev) => (prev ? [buf.approval, ...prev] : [buf.approval]));
    },
    [clearToast],
  );

  const setToastNote = useCallback((id: string, note: string) => {
    const buf = pendingRef.current.get(id);
    if (buf) buf.note = note;
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, note } : t)));
  }, []);

  const toggleToastNote = useCallback((id: string) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, noteOpen: !t.noteOpen } : t)));
  }, []);

  const skip = useCallback(() => {
    setQueue((prev) => {
      if (!prev || prev.length < 2) return prev;
      const [top, ...rest] = prev;
      // A scroll-past skip logs as event_type=verdict, verdict=skipped
      // (deck_events has no separate `skip` member by design — §5).
      logDeckEvent({
        event_type: "verdict",
        approval_id: top.id,
        item_type: top.item_type,
        verdict: "skipped",
      });
      return [...rest, top];
    });
  }, []);

  const closeDetail = useCallback(() => setDetailApproval(null), []);

  /** A detail surface resolved the approval itself (merge-approve) — remove
   * the card and refetch, same end-state as a flushed swiped verdict. */
  const detailResolved = useCallback(
    (approval: Approval) => {
      decidedRef.current.add(approval.id);
      setQueue((prev) => (prev ? prev.filter((a) => a.id !== approval.id) : prev));
      setDetailApproval(null);
      void load();
    },
    [load],
  );

  // ---- pagehide / visibility flush (REVIEW-FIX #7 undo-buffer hardening) ----
  useEffect(() => {
    function flush() {
      const now = Date.now();
      for (const [id, buf] of pendingRef.current.entries()) {
        // Still inside the 5s undo window — intentionally dropped, the card
        // stays pending server-side (the safe default per the design doc).
        if (now - buf.startedAt < UNDO_WINDOW_MS) continue;
        pendingRef.current.delete(id);
        // `navigator.sendBeacon` only supports POST, and the approvals route
        // (`app/cockpit/api/approvals/[id]/route.ts`) exports PATCH only —
        // no POST handler to beacon to. `fetch(..., {keepalive:true})` is
        // the serverless-safe equivalent that preserves the PATCH verb and
        // still survives page unload. Fire-and-forget: we're unloading, so
        // there's nothing to await or react to.
        //
        // Same task_close_ack redirect as firePatch above: this flush is
        // the same undo-window commit, just fired from the unload path
        // instead of the setTimeout — it must never bypass the merge gate
        // via the generic PATCH either.
        if (buf.status === "approved" && buf.approval.item_type === "task_close_ack") {
          fetch(`/cockpit/api/approvals/${id}/close-approve`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note: buf.note || undefined }),
            keepalive: true,
          }).catch(() => {});
        } else {
          fetch(`/cockpit/api/approvals/${id}`, {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: buf.status, note: buf.note || undefined }),
            keepalive: true,
          }).catch(() => {});
        }
      }
      // Ship any buffered deck_events too (beacon path — we may be unloading).
      void flushDeckEvents(true);
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") flush();
    }
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Clear any live undo timers on unmount (route change away from the deck).
  useEffect(() => {
    return () => {
      for (const buf of pendingRef.current.values()) window.clearTimeout(buf.timeoutId);
    };
  }, []);

  /** Explicit override for one waiting card (`approve_anyway: true`). */
  const approveAnyway = useCallback(
    async (approval: Approval, note?: string, buf?: PendingVerdict | null) => {
      const id = approval.id;
      setWaitBusy((prev) => ({ ...prev, [id]: true }));
      try {
        const isClose = approval.item_type === "task_close_ack";
        await apiSend(
          isClose
            ? `/cockpit/api/approvals/${id}/close-approve`
            : `/cockpit/api/approvals/${id}`,
          isClose ? "POST" : "PATCH",
          {
            ...(isClose ? {} : { status: "approved" }),
            note,
            approve_anyway: true,
          },
        );
        if (buf) recordDeckVerdict(buf);
        else
          logDeckEvent({
            event_type: "verdict",
            approval_id: id,
            item_type: approval.item_type,
            verdict: "approved",
            input_mode: "keyboard",
            text: note || null,
          });
        decidedRef.current.add(id);
        setQueue((prev) => (prev ? prev.filter((a) => a.id !== id) : prev));
        setWaitPrompts((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setDetailApproval((cur) => (cur?.id === id ? null : cur));
        void load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setWaitBusy((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [load],
  );

  const top = queue && queue.length ? queue[0] : null;

  // T####### §7.7 — Goose Ask / Talk for the top card, New UI only. Both are
  // read-only (GooseTalk starts with no verdict tools); the verdict buttons
  // and the existing GooseCall below are untouched. State is keyed to the
  // card id, so it falls away when the top card changes.
  const goose = useGooseOptional();
  const gooseOn = !!goose?.enabled;
  const [deckGoose, setDeckGoose] = useState<{ id: string; ask: boolean; talk: boolean } | null>(
    null,
  );
  const topId = top?.id ?? null;
  const topTitle = top ? approvalTitle(top) : "";
  const deckAsking = !!topId && deckGoose?.id === topId && deckGoose.ask;
  const deckTalking = !!topId && deckGoose?.id === topId && deckGoose.talk;
  const toggleDeckGoose = useCallback(
    (key: "ask" | "talk") => {
      if (!topId) return;
      setDeckGoose((prev) => {
        const cur = prev && prev.id === topId ? prev : { id: topId, ask: false, talk: false };
        return { ...cur, [key]: !cur[key] };
      });
    },
    [topId],
  );
  const deckGooseContext = useMemo<GooseContextRef | null>(
    () => (topId ? { kind: "record", table: "approvals", id: topId, label: topTitle } : null),
    [topId, topTitle],
  );
  const next = queue && queue.length > 1 ? queue[1] : null;

  // ---- "Goose" voice callbacks (design doc §6.4/§7 P4-voice) ----
  // approve/reject ride the identical commitVerdict path every other input
  // mode uses, tagged input_mode: "voice" so deck_events / the approvals
  // PATCH note carry the same 5s-undo discipline and provenance as a swipe
  // or a keyboard press — a spoken verdict has no separate authority.
  const voiceApprove = useCallback(() => {
    if (top) commitVerdict(top, "approved", "voice");
  }, [top, commitVerdict]);
  const voiceReject = useCallback(() => {
    if (top) commitVerdict(top, "rejected", "voice");
  }, [top, commitVerdict]);
  // skip/detail reuse the exact same functions the buttons/keyboard call —
  // VoiceControls never touches the approvals API directly.
  const voiceSkip = skip;
  const voiceDetail = useCallback(() => {
    if (top) expand(top);
  }, [top, expand]);
  // A recognized "note ..." utterance (or the fallback "approve with this
  // note" button on an unrecognized transcript — see VoiceControls.tsx):
  //  - starts with an approval verb ("approve"/"yes ...")  → a fresh
  //    approve-with-note verdict, same as commitOption's a-b-c convention.
  //  - a verdict is already buffered (mid-undo-window)      → attach/append
  //    the note to that pending toast instead of minting a second verdict.
  //  - otherwise (no pending verdict, no leading approval verb) → the
  //    simplest correct default is to treat the note itself as an
  //    approve-with-note, same as the first case — "note: ship it, looks
  //    fine" on a card with nothing else pending is the operator deciding, not just
  //    annotating.
  const voiceNote = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (!top) return;
      const startsWithApprove = /^(approve|yes)\b/i.test(trimmed);
      if (!startsWithApprove) {
        const pendingIds = [...pendingRef.current.keys()];
        const lastPendingId = pendingIds[pendingIds.length - 1];
        if (lastPendingId) {
          const buf = pendingRef.current.get(lastPendingId);
          const merged = buf?.note ? `${buf.note} / ${trimmed}` : trimmed;
          setToastNote(lastPendingId, merged);
          return;
        }
      }
      commitVerdict(top, "approved", "voice", trimmed);
    },
    [top, commitVerdict, setToastNote],
  );

  // ---- "Goose" LIVE CALL tool handlers (wave 6 / P5, design doc §6.4/§7-P5) ----
  // The realtime model proposes; these execute. Each one routes to the SAME
  // function the buttons/keyboard/swipe use, so a spoken verdict has no separate
  // authority: `commitVerdict(..., "voice")` keeps the 5s undo window, the
  // optimistic queue removal, and the identical guarded
  // `PATCH /cockpit/api/approvals/[id]`. `components/GooseCall.tsx` never
  // touches the approvals API itself, and neither does the model.
  //
  // GUARDRAIL — every handler acts ONLY on the CURRENT top card (`top`), and
  // returns `{ok:false}` when the deck is empty rather than falling through to
  // a stale card. The returned `message` is spoken back by Goose, so it is
  // phrased for the ear.
  const gooseRecordVerdict = useCallback(
    ({ status, note }: { status: VerdictStatus; note?: string }): GooseToolResult => {
      if (!top) return { ok: false, message: "no card is selected right now" };
      commitVerdict(top, status, "voice", note?.trim() || "");
      return {
        ok: true,
        message: `recorded as ${status}; five seconds to undo`,
      };
    },
    [top, commitVerdict],
  );
  const gooseSkipCard = useCallback((): GooseToolResult => {
    if (!top) return { ok: false, message: "no card is selected right now" };
    skip();
    return { ok: true, message: "skipped for now" };
  }, [top, skip]);
  const gooseOpenDetail = useCallback((): GooseToolResult => {
    if (!top) return { ok: false, message: "no card is selected right now" };
    expand(top);
    return { ok: true, message: "detail opened" };
  }, [top, expand]);

  // card_shown — once per distinct top card, stamping the latency/rank base.
  useEffect(() => {
    if (!top) return;
    if (shownAtRef.current?.id === top.id) return;
    const rank = Math.max(1, (initialTotalRef.current ?? queue?.length ?? 1) - (queue?.length ?? 1) + 1);
    shownAtRef.current = { id: top.id, at: Date.now(), rank };
    logDeckEvent({
      event_type: "card_shown",
      approval_id: top.id,
      item_type: top.item_type,
      rank,
      session_pos: rank,
    });
  }, [top, queue]);

  const handleSwipe = useCallback(
    (dir: SwipeDirection) => {
      if (!top) return;
      if (dir === "right") commitVerdict(top, "approved");
      else if (dir === "left") commitVerdict(top, "rejected");
      else if (dir === "up") expand(top);
      else if (dir === "down") skip();
    },
    [top, commitVerdict, expand, skip],
  );

  // ---- keyboard fallback (design §3: → approve, ← reject, ↑/space detail/
  // skip, u/z undo, / chat — the deck must be fully operable without
  // gestures) ----
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (top) commitVerdict(top, "approved", "keyboard");
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (top) commitVerdict(top, "rejected", "keyboard");
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (top) expand(top);
      } else if (e.key === " ") {
        e.preventDefault();
        skip();
      } else if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        // `pendingRef` only ever holds live buffered verdicts (info toasts
        // never enter it) and Map preserves insertion order, so the last key
        // is the most recently buffered verdict — undo it.
        const keys = [...pendingRef.current.keys()];
        const lastId = keys[keys.length - 1];
        if (lastId) undo(lastId);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [top, commitVerdict, expand, skip, undo]);

  const initialTotal = initialTotalRef.current ?? (queue ? queue.length : 0);
  const position = queue ? Math.max(1, initialTotal - queue.length + 1) : 1;

  if (queue === null) {
    return (
      <div className="deck-page">
        <div className="empty">Loading your deck…</div>
      </div>
    );
  }

  return (
    <div className="deck-page">
      {error ? <div className="error">{error}</div> : null}

      {Object.values(waitPrompts).map((wp) => (
        <ApproveAnywayPrompt
          key={wp.approval.id}
          title={approvalTitle(wp.approval)}
          message={wp.message}
          waitingOn={wp.waitingOn}
          busy={!!waitBusy[wp.approval.id]}
          onApproveAnyway={() => void approveAnyway(wp.approval, wp.note, wp.buf)}
          onDismiss={() =>
            setWaitPrompts((prev) => {
              const next = { ...prev };
              delete next[wp.approval.id];
              return next;
            })
          }
        />
      ))}

      <ApprovalsRankedHeader rows={allRows} />

      {waitingCount ? (
        <p className="muted">
          {waitingCount} unranked card{waitingCount === 1 ? "" : "s"} waiting on predecessors —
          hidden here; see List → Waiting.
        </p>
      ) : null}

      {!top ? (
        <div className="deck-empty">
          <h2>Deck clear</h2>
          <p>Nothing pending — nice work.</p>
          <div className="deck-empty-actions">
            <Link className="btn btn-primary" href="/tasks">
              Go to Tasks
            </Link>
            <Link className="btn" href="/chat">
              Ask the graph
            </Link>
            <button type="button" className="btn" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="deck-stack">
            {next ? (
              <SwipeCard
                key={next.id}
                approval={next}
                interactive={false}
                stackDepth={1}
                onSwipe={() => {}}
                onExpand={() => {}}
              />
            ) : null}
            <SwipeCard
              key={top.id}
              approval={top}
              interactive
              stackDepth={0}
              position={position}
              total={initialTotal}
              onSwipe={handleSwipe}
              onExpand={() => expand(top)}
              onOption={(optionText) => commitOption(top, optionText)}
            />
          </div>

          <div className="deck-controls">
            <button
              type="button"
              className="btn btn-bad deck-btn"
              onClick={() => commitVerdict(top, "rejected")}
              aria-label="Reject"
              title="Reject (←)"
            >
              ✕
            </button>
            <button
              type="button"
              className="btn deck-btn deck-btn-label"
              onClick={() => commitVerdict(top, "rejected", "swipe", "", true)}
              aria-label="Backlog"
              title="Backlog — dismiss this card only, nothing else changes"
            >
              Backlog
            </button>
            <button
              type="button"
              className="btn deck-btn"
              onClick={skip}
              aria-label="Skip"
              title="Skip for now (space)"
            >
              ⤵
            </button>
            <button
              type="button"
              className="btn deck-btn"
              onClick={() => expand(top)}
              aria-label="Detail"
              title="Detail (↑)"
            >
              ⋯
            </button>
            <button
              type="button"
              className="btn btn-good deck-btn"
              onClick={() => commitVerdict(top, "approved")}
              aria-label="Approve"
              title="Approve (→)"
            >
              ✓
            </button>
            <button
              type="button"
              className="btn-link deck-refresh"
              onClick={() => void load()}
              title="Pull the latest queue from the server"
            >
              ↻ refresh
            </button>
            {gooseOn ? (
              <GooseAskIcons
                asking={deckAsking}
                talking={deckTalking}
                onAsk={() => toggleDeckGoose("ask")}
                onTalk={() => toggleDeckGoose("talk")}
              />
            ) : null}
          </div>

          {gooseOn && deckTalking && deckGooseContext ? (
            // Read-only voice about this card. It explains; the buttons above
            // are the only way to decide.
            <GooseTalk
              key={top.id}
              context={deckGooseContext}
              surface="approval"
              approvalId={top.id}
              onEnd={() => toggleDeckGoose("talk")}
            />
          ) : null}
          {gooseOn ? (
            // Ask panel under the card. `talking` stays false here: the deck
            // mounts the one GooseTalk itself, just above.
            <ApprovalAsk
              key={top.id}
              approval={{ id: top.id, item_type: top.item_type, title: topTitle }}
              open={deckAsking}
              onToggle={() => toggleDeckGoose("ask")}
              talking={false}
              onTalkToggle={() => toggleDeckGoose("talk")}
            />
          ) : null}

          {/* Wave 6 / P5 — the live speech-to-speech call, now the ONLY voice
              surface (the operator, 2026-07-25: "remove the old buttons"). The
              turn-based tier (`components/VoiceControls.tsx` — push-to-talk +
              read-aloud) is intact but unmounted; remount it here with the
              voice* callbacks below if the live call ever needs a fallback.
              GooseCall re-briefs itself on every `approvalId` change, so Goose
              is always already briefed on the card in front of the operator. */}
          <GooseCall
            approvalId={top.id}
            itemType={top.item_type}
            onRecordVerdict={gooseRecordVerdict}
            onSkipCard={gooseSkipCard}
            onOpenDetail={gooseOpenDetail}
          />
        </>
      )}

      <div className="deck-toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`deck-toast deck-toast-${t.status}`}>
            <div className="deck-toast-body">
              <span className="deck-toast-title">
                {t.info
                  ? t.title
                  : `${t.status === "approved" ? "Approved" : t.backlog ? "Backlogged" : "Rejected"} "${t.title}"`}
              </span>
              {t.noteOpen ? (
                <input
                  className="deck-toast-note"
                  type="text"
                  placeholder="Add a note…"
                  value={t.note}
                  onChange={(e) => setToastNote(t.id, e.target.value)}
                  autoFocus
                />
              ) : null}
            </div>
            {!t.info ? (
              <div className="deck-toast-actions">
                {!t.noteOpen ? (
                  <button type="button" className="btn-link" onClick={() => toggleToastNote(t.id)}>
                    note
                  </button>
                ) : null}
                <button type="button" className="btn btn-tiny" onClick={() => undo(t.id)}>
                  Undo
                </button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {detailApproval ? (
        renderDetail ? (
          renderDetail(detailApproval, closeDetail)
        ) : (
          <SwipeDetail
            approval={detailApproval}
            depSlot={
              detailApproval.dep_state === "waiting" ? (
                <div className="dep-detail" data-testid="deck-waiting-detail">
                  <ApprovalDepInfo approval={detailApproval} />
                  <ApprovalKicksOff approval={detailApproval} />
                  {detailApproval.item_type === "merge_proposal" ? (
                    <p className="muted">
                      Approve via the merge review below — it will ask before overriding the
                      wait.
                    </p>
                  ) : (
                    <div className="actions">
                      <button
                        type="button"
                        className="btn btn-bad"
                        disabled={!!waitBusy[detailApproval.id]}
                        onClick={() => void approveAnyway(detailApproval)}
                      >
                        Approve anyway
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                // Ready / flagged cards: still show what approving sets in motion
                // (item 15). Renders nothing when the list is empty.
                <ApprovalKicksOff approval={detailApproval} />
              )
            }
            onClose={closeDetail}
            onResolved={() => detailResolved(detailApproval)}
            onSectionView={(section, dwellMs) =>
              logDeckEvent({
                event_type: "section_view",
                approval_id: detailApproval.id,
                item_type: detailApproval.item_type,
                detail: { section, dwell_ms: dwellMs },
              })
            }
          />
        )
      ) : null}
    </div>
  );
  },
);
