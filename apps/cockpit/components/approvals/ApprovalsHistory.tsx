"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { approvalBody, approvalIrac, approvalTitle, taskRefLabel, typeLabel } from "@/components/ApprovalsList";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { CardRenderBoundary } from "@/components/CardRenderBoundary";
import { IracBlock } from "@/components/Irac";
import { PrLinkButton } from "@/components/PrLinkButton";
import { RelatedChips } from "@/components/RelatedChips";
import { apiGet } from "@/lib/api/client";
import {
  clockTime,
  decidedAt,
  decidedAtIsFallback,
  dedupeById,
  groupByDay,
  HISTORY_RECENT_LIMIT,
  historyOutcome,
  historyOutcomeLabel,
  matchesSearch,
  recentHistory,
  sortHistory,
  type HistoryOutcome,
} from "@/lib/approvalHistory";
import type { Domain } from "@/lib/domain";
import { filterByDomainWall } from "@/lib/domain";
import { prLinkFromApproval } from "@/lib/prLink";
import type { Approval } from "@/lib/types";
import type { DeskInfo } from "@/components/approvals/deskMap";
import { deskOf } from "@/components/approvals/deskMap";

/**
 * Approvals → History (T#######, the operator's Dec 26 revision): a full-width,
 * read-only list of decided approvals, newest decision first. One compact row
 * per decision (title, desk, outcome, time); a row expands inline for the full
 * note and its supporting evidence. No detail pane, Focus, selection or verdict
 * controls here — History never decides anything.
 *
 * T####### (the operator, 2026-12-26): with an empty search the list shows only the 10
 * most recent decisions that pass the desk / outcome / domain filters; typing
 * a search looks through everything loaded and shows every match. A deep-linked
 * decision (?approval=<id>) older than the 10 is listed as well. No count is
 * shown on the tab any more.
 *
 * Reads the three decided dash buckets (`GET /cockpit/api/approvals?status=`
 * approved | backlog | rejected), each capped at 500 rows server-side. The load
 * runs the first time History is opened, not on page mount; Refresh reloads it
 * only once it has been opened.
 */

const BUCKETS: HistoryOutcome[] = ["approved", "backlog", "rejected"];
const BUCKET_CAP = 500;

export type HistoryOutcomeFilter = "all" | HistoryOutcome;

export type ApprovalsHistoryHandle = { refresh: () => Promise<void> };

type Props = {
  active: boolean;
  search: string;
  desk: string | null;
  domain: "all" | Domain;
  outcome: HistoryOutcomeFilter;
  deskMap: Map<string, DeskInfo> | null;
  /** Deep link (?approval=<id>) to a decided row: expand + scroll to it. */
  focusId?: string | null;
  /** The deep-linked id is not in the loaded history (hidden, older, or gone). */
  onFocusMiss?: (id: string) => void;
  /** Open the (phone-collapsed) filter bar and focus its search box. */
  onOpenSearch?: () => void;
};

function shortIdsOf(a: Approval): string[] {
  const ids = [
    ...(((a.metadata?.task_ids as string[] | undefined) ?? []) as string[]),
    ...(((a.on_approve?.task_ids as string[] | undefined) ?? []) as string[]),
  ].filter((id, i, arr) => typeof id === "string" && arr.indexOf(id) === i);
  return ids;
}

export const ApprovalsHistory = forwardRef<ApprovalsHistoryHandle, Props>(function ApprovalsHistory(
  { active, search, desk, domain, outcome, deskMap, focusId, onFocusMiss, onOpenSearch },
  ref,
) {
  const drawer = useEntityDrawerOptional();
  const [rows, setRows] = useState<Approval[] | null>(null);
  const [capped, setCapped] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    const results = await Promise.allSettled(
      BUCKETS.map((b) => apiGet<{ approvals: Approval[] }>(`/cockpit/api/approvals?status=${b}`)),
    );
    const all: Approval[] = [];
    const errs: string[] = [];
    let hitCap = false;
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        const list = r.value.approvals || [];
        if (list.length >= BUCKET_CAP) hitCap = true;
        all.push(...list);
      } else {
        errs.push(
          `${BUCKETS[i]}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`,
        );
      }
    });
    setErrors(errs);
    setCapped(hitCap);
    setRows(sortHistory(dedupeById(all)));
  }, []);

  // Load on the first open of the History tab, never on page mount.
  const startedRef = useRef(false);
  useEffect(() => {
    if (!active || startedRef.current) return;
    startedRef.current = true;
    void load();
  }, [active, load]);

  // Refresh reloads History only once it has been opened.
  const refresh = useCallback(async () => {
    if (startedRef.current) await load();
  }, [load]);

  useImperativeHandle(ref, () => ({ refresh }), [refresh]);

  const searching = search.trim().length > 0;

  const visible = useMemo(() => {
    if (!rows) return null;
    const withDomain = rows.map((r) => ({
      ...r,
      domain: (r.metadata?.domain as string) || null,
    }));
    return filterByDomainWall(withDomain, domain).filter((r) => {
      if (outcome !== "all" && historyOutcome(r) !== outcome) return false;
      const d = deskOf(deskMap, r.id);
      if (desk && (desk === "none" ? d.project_id : d.project_id !== desk)) return false;
      if (!search.trim()) return true;
      return matchesSearch(
        [
          approvalTitle(r),
          r.summary,
          r.decision_notes,
          d.desk_name,
          historyOutcomeLabel(r),
          typeLabel(r.item_type),
          ...shortIdsOf(r).map((id) => taskRefLabel(r, id)),
        ],
        search,
      );
    });
  }, [rows, domain, outcome, desk, deskMap, search]);

  // Empty search: the last 10 (plus a deep-linked older row). Search: every match.
  const shown = useMemo(
    () => (visible ? recentHistory(visible, { searching, focusId }) : null),
    [visible, searching, focusId],
  );

  // Deep link to a decided approval: expand it and bring it into view.
  const focusDoneRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusId || !rows || !active || focusDoneRef.current === focusId) return;
    focusDoneRef.current = focusId;
    if (!rows.some((r) => r.id === focusId)) {
      onFocusMiss?.(focusId);
      return;
    }
    setOpen((prev) => (prev.has(focusId) ? prev : new Set(prev).add(focusId)));
    window.requestAnimationFrame(() => {
      document.getElementById(`aq-hist-${focusId}`)?.scrollIntoView({ block: "center" });
    });
  }, [focusId, rows, active, onFocusMiss]);

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (!active) return null;

  if (rows === null) {
    return (
      <div className="empty" role="status">
        Loading history…
      </div>
    );
  }

  const groups = groupByDay(shown ?? []);
  const trimmed = !searching && (visible?.length ?? 0) > HISTORY_RECENT_LIMIT;

  return (
    <div className="aq-history" data-testid="approvals-history">
      {errors.length ? (
        <div className="error" role="alert">
          Couldn&apos;t load part of the history — {errors.join("; ")}
        </div>
      ) : null}
      {trimmed ? (
        <p className="muted aq-history-cap">
          Showing the last {HISTORY_RECENT_LIMIT} decisions.{" "}
          {onOpenSearch ? (
            <button type="button" className="btn-link" onClick={onOpenSearch}>
              Search
            </button>
          ) : (
            "Search"
          )}{" "}
          to find older ones.
        </p>
      ) : null}
      {searching && capped ? (
        <p className="muted aq-history-cap">
          Search covers the most recent {BUCKET_CAP} decisions per outcome.
        </p>
      ) : null}
      {!shown || shown.length === 0 ? (
        <div className="empty">
          {rows.length === 0 ? "No decisions yet." : "No decisions match these filters."}
        </div>
      ) : (
        <div className="aq-history-list" role="list">
          {groups.map((g) => (
            <div key={g.day} role="presentation">
              <div className="aq-day">{g.day}</div>
              {g.rows.map((r) => {
                const isOpen = open.has(r.id);
                const d = deskOf(deskMap, r.id);
                const when = decidedAt(r);
                const outcomeLabel = historyOutcomeLabel(r);
                const bucket = historyOutcome(r);
                const irac = approvalIrac(r);
                const body = approvalBody(r);
                const taskIds = shortIdsOf(r);
                return (
                  <div
                    key={r.id}
                    id={`aq-hist-${r.id}`}
                    role="listitem"
                    className={`aq-hist${isOpen ? " is-open" : ""}`}
                  >
                    <button
                      type="button"
                      className="aq-hist-row"
                      aria-expanded={isOpen}
                      aria-controls={`aq-hist-body-${r.id}`}
                      onClick={() => toggle(r.id)}
                    >
                      <span className="aq-chev" aria-hidden>
                        {isOpen ? "⌄" : "›"}
                      </span>
                      <strong className="aq-hist-title">{approvalTitle(r)}</strong>
                      <span className="aq-hist-desk">{d.desk_name}</span>
                      <span className={`aq-outcome aq-outcome-${bucket ?? "other"}`}>
                        {outcomeLabel}
                      </span>
                      <time
                        className="aq-hist-time"
                        dateTime={when}
                        title={
                          decidedAtIsFallback(r)
                            ? `No decision time recorded — last updated ${new Date(when).toLocaleString()}`
                            : new Date(when).toLocaleString()
                        }
                      >
                        {decidedAtIsFallback(r) ? "~" : ""}
                        {clockTime(when)}
                      </time>
                    </button>
                    {isOpen ? (
                      <div className="aq-hist-body" id={`aq-hist-body-${r.id}`}>
                        <p className="aq-hist-meta muted">
                          {taskIds.length
                            ? taskIds.map((id, i) => (
                                <span key={id}>
                                  {i > 0 ? ", " : ""}
                                  <button
                                    type="button"
                                    className="btn-link mono"
                                    title={id}
                                    onClick={() => drawer?.openEntity("tasks", id)}
                                  >
                                    {taskRefLabel(r, id)}
                                  </button>
                                </span>
                              ))
                            : null}
                          {taskIds.length ? " · " : ""}
                          {typeLabel(r.item_type)} · {outcomeLabel} ·{" "}
                          {new Date(when).toLocaleString()}
                          {decidedAtIsFallback(r) ? " (no decision time recorded; last update shown)" : ""}
                        </p>
                        <div className="aq-hist-note">
                          <span className="aq-label">Note</span>
                          {r.decision_notes && r.decision_notes.trim() ? (
                            <p className="aq-prewrap">{r.decision_notes}</p>
                          ) : (
                            <p className="muted">No note.</p>
                          )}
                        </div>
                        {body ? (
                          <div className="aq-hist-note">
                            <span className="aq-label">Summary</span>
                            <p className="aq-prewrap">{body}</p>
                          </div>
                        ) : null}
                        {irac ? (
                          <CardRenderBoundary>
                            <IracBlock irac={irac} />
                          </CardRenderBoundary>
                        ) : null}
                        {r.related && r.related.length ? <RelatedChips related={r.related} /> : null}
                        <div className="aq-hist-links">
                          {prLinkFromApproval(r) ? <PrLinkButton approval={r} /> : null}
                          <button
                            type="button"
                            className="btn"
                            onClick={() => drawer?.openEntity("approvals", r.id)}
                          >
                            Open record
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
