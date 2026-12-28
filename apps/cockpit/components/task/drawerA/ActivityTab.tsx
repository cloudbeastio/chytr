"use client";

import { useMemo, useState } from "react";
import { Icon, type IconName } from "@/components/task/drawerA/icons";
import {
  TIMELINE_FILTERS,
  filterTimeline,
  groupByPtDay,
  ptTime,
  type TimelineEntry,
  type TimelineFilter,
  type UpNextRow,
} from "@/lib/task/drawerTimeline";

type Props = {
  entries: TimelineEntry[];
  upNext: UpNextRow[];
  loading: boolean;
  historyIncomplete: boolean;
  errors: string[];
  onLoadMore?: () => void;
  loadingMore?: boolean;
  onOpenThread: (threadId: string) => void;
  onOpenMessage: (messageId: string) => void;
  onOpenActivity: (activityId: string) => void;
  onOpenSession: (url: string) => void;
  onOpenFile: (fileId: string) => void;
  /** T#######: open a record by table + id (the task's source entry). */
  onOpenRecord?: (table: string, id: string) => void;
};

const UP_NEXT_ICON: Record<UpNextRow["gate"], IconName> = {
  qa: "qa",
  review: "review",
  final_review: "review",
  human_close: "check",
};

/** Activity — dated, newest-first, expandable timeline with grayed Up next gates. */
export function ActivityTab({
  entries,
  upNext,
  loading,
  historyIncomplete,
  errors,
  onLoadMore,
  loadingMore,
  onOpenThread,
  onOpenMessage,
  onOpenActivity,
  onOpenSession,
  onOpenFile,
  onOpenRecord,
}: Props) {
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [pendingOpen, setPendingOpen] = useState(true);

  const visible = useMemo(() => filterTimeline(entries, filter), [entries, filter]);
  const days = useMemo(() => groupByPtDay(visible), [visible]);
  const firstId = entries[0]?.id;

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filterSelect = (
    <label className="tda-line">
      <Icon name="filter" size={14} />
      <select
        aria-label="Filter activity by source"
        value={filter}
        onChange={(e) => setFilter(e.target.value as TimelineFilter)}
        data-testid="tda-filter"
      >
        {TIMELINE_FILTERS.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div data-testid="tda-activity">
      {upNext.length > 0 ? (
        <div className="tda-next" data-testid="tda-up-next">
          <button
            type="button"
            className="tda-apart"
            aria-expanded={pendingOpen}
            onClick={() => setPendingOpen((v) => !v)}
          >
            <span className="tda-label">Up next · {upNext.length}</span>
            <Icon name={pendingOpen ? "down" : "right"} size={14} />
          </button>
          {pendingOpen
            ? upNext.map((row) => (
                <div className="tda-future" key={row.gate}>
                  <span className="tda-ghost">
                    <Icon name={UP_NEXT_ICON[row.gate]} size={14} />
                  </span>
                  {row.title}
                  <small>{row.when}</small>
                </div>
              ))
            : null}
        </div>
      ) : null}

      <div className="tda-timeline">
        {historyIncomplete ? (
          <p className="tda-hint" role="status">
            History incomplete — some sources could not be read. Refresh before acting.
          </p>
        ) : null}
        {errors.map((e) => (
          <p className="tda-error" key={e}>
            {e}
          </p>
        ))}
        {days.length === 0 ? (
          <>
            <div className="tda-day">
              <span>Activity</span>
              <span className="tda-rule" />
              {filterSelect}
            </div>
            <p className="tda-hint">
              {loading ? "Loading activity…" : "Nothing recorded for this filter yet."}
            </p>
          </>
        ) : null}
        {days.map((day, di) => (
          <div key={day.key}>
            <div className="tda-day">
              <span>{day.day === "unknown" ? day.label : `${day.label} · PT`}</span>
              <span className="tda-rule" />
              {di === 0 ? filterSelect : null}
            </div>
            {day.entries.map((e, j) => {
              const expanded = open.has(e.id);
              const last = j === day.entries.length - 1;
              return (
                <div
                  className={`tda-event${last ? " is-last" : ""}`}
                  key={e.id}
                  data-category={e.category}
                  data-source={e.isSource ? "true" : undefined}
                  data-testid={e.isSource ? "tda-source" : undefined}
                >
                  <span className={`tda-node${e.id === firstId ? " is-active" : ""}`}>
                    <Icon name={e.icon as IconName} />
                  </span>
                  <div>
                    <button
                      type="button"
                      className="tda-headline"
                      aria-expanded={expanded}
                      onClick={() => toggle(e.id)}
                    >
                      <span>{e.title}</span>
                      <time dateTime={e.at}>{ptTime(e.at)}</time>
                      <Icon name={expanded ? "down" : "right"} size={14} />
                    </button>
                    <div className="tda-links">
                      {e.actor}
                      {e.threadId ? (
                        <>
                          {" · "}
                          <button type="button" className="tda-link" onClick={() => onOpenThread(e.threadId!)}>
                            Open thread <Icon name="right" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.messageId ? (
                        <>
                          {" · "}
                          <button type="button" className="tda-link" onClick={() => onOpenMessage(e.messageId!)}>
                            View message <Icon name="right" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.activityId ? (
                        <>
                          {" · "}
                          <button type="button" className="tda-link" onClick={() => onOpenActivity(e.activityId!)}>
                            {e.category === "email"
                              ? "Open email"
                              : e.category === "calendar"
                                ? "Open event"
                                : "Open activity"}{" "}
                            <Icon name="arrow" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.session ? (
                        <>
                          {" · "}
                          <button type="button" className="tda-link" onClick={() => onOpenSession(e.session!.url)}>
                            {e.session.label} <Icon name="arrow" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.fileId ? (
                        <>
                          {" · "}
                          <button type="button" className="tda-link" onClick={() => onOpenFile(e.fileId!)}>
                            {e.fileName ?? "File"} <Icon name="arrow" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.prUrl ? (
                        <>
                          {" · "}
                          <a className="tda-link" href={e.prUrl} target="_blank" rel="noreferrer">
                            View PR <Icon name="arrow" size={13} />
                          </a>
                        </>
                      ) : null}
                      {e.openRecord && onOpenRecord ? (
                        <>
                          {" · "}
                          <button
                            type="button"
                            className="tda-link"
                            onClick={() => onOpenRecord(e.openRecord!.table, e.openRecord!.id)}
                          >
                            {e.openRecord.label} <Icon name="arrow" size={13} />
                          </button>
                        </>
                      ) : null}
                      {e.approvalId ? (
                        <>
                          {" · "}
                          <a className="tda-link" href={`/approvals?open=approvals:${e.approvalId}`}>
                            Open approval <Icon name="arrow" size={13} />
                          </a>
                        </>
                      ) : null}
                    </div>
                    {expanded ? (
                      <div className="tda-note">
                        {e.detail || e.title}
                        {e.workItemLabel ? <div className="tda-meta">{e.workItemLabel}</div> : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
        {onLoadMore ? (
          <button type="button" className="tda-btn" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? "Loading…" : "Load older work history"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
