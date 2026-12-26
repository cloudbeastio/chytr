"use client";

import { useEffect, useRef, useState } from "react";
import { HOUR_HEIGHT, MIN_BLOCK_HEIGHT, SCROLL_TO_HOUR } from "@/components/timeline/DayTimeline";
import type { CalendarGridEvent } from "@/lib/cbmainOps";
import { normDomain } from "@/lib/domain";
import {
  DEFAULT_EVENT_DURATION_MINUTES,
  TIMELINE_HOURS,
  hourLabel,
  isPacificToday,
  pacificDayNumber,
  pacificHourFraction,
  pacificNowFraction,
  pacificTimeLabel,
  pacificWeekdayLabel,
  pacificYMD,
} from "@/lib/timelineFormat";

/**
 * Apple-style side-by-side day columns sharing one hour axis (T#######):
 * a week-strip header for day selection, an (empty until all-day events are
 * modeled — see `(internal agent config)`/`brief.md`, neither carries one
 * today) all-day row, and the hour grid itself — same `.timeline-block`
 * accent-bar language as `DayTimeline`, so Day and Multi-day read as one
 * system. The current-time line spans the full column width whenever `days`
 * includes today, per the operator's "current-time red line across columns" note.
 */
export function MultiDayTimeline({
  days,
  eventsByDay,
  selectedDay,
  onSelectDay,
  onOpen,
}: {
  days: Date[];
  eventsByDay: Map<string, CalendarGridEvent[]>;
  selectedDay: Date;
  onSelectDay: (d: Date) => void;
  onOpen: (key: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const anyToday = days.some((d) => isPacificToday(d));
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (!anyToday) return;
    const id = setInterval(() => forceTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [anyToday]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = Math.max(0, SCROLL_TO_HOUR * HOUR_HEIGHT - HOUR_HEIGHT);
    // Re-scroll only when the visible day range changes, not on every event refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days.map((d) => pacificYMD(d)).join(",")]);

  const nowTop = anyToday ? pacificNowFraction() * HOUR_HEIGHT : null;
  const selectedYMD = pacificYMD(selectedDay);
  const cols = `repeat(${days.length}, 1fr)`;

  return (
    <div className="timeline-multiday">
      <div className="week-strip" style={{ gridTemplateColumns: cols }}>
        <div className="timeline-gutter" aria-hidden />
        {days.map((day) => {
          const ymd = pacificYMD(day);
          const today = isPacificToday(day);
          const selected = ymd === selectedYMD;
          return (
            <button
              key={ymd}
              type="button"
              className="week-strip-day"
              data-selected={selected || undefined}
              data-today={today || undefined}
              onClick={() => onSelectDay(day)}
            >
              <span className="week-strip-dow">{pacificWeekdayLabel(day)}</span>
              <span className="week-strip-num">{pacificDayNumber(day)}</span>
            </button>
          );
        })}
      </div>

      <div className="timeline-allday-row" style={{ gridTemplateColumns: cols }}>
        <div className="timeline-gutter timeline-allday-label">All-day</div>
        {days.map((day) => (
          <div key={pacificYMD(day)} className="timeline-allday-cell" />
        ))}
      </div>

      <div className="timeline-scroll" ref={scrollRef}>
        <div
          className="timeline-multiday-body"
          style={{ height: TIMELINE_HOURS.length * HOUR_HEIGHT }}
        >
          <div className="timeline-gutter-col">
            {TIMELINE_HOURS.map((h) => (
              <div key={h} className="timeline-hour-row" style={{ height: HOUR_HEIGHT }}>
                <span className="timeline-hour-label">{hourLabel(h)}</span>
              </div>
            ))}
          </div>

          <div className="timeline-multiday-columns" style={{ gridTemplateColumns: cols }}>
            {days.map((day) => {
              const ymd = pacificYMD(day);
              const dayEvents = eventsByDay.get(ymd) || [];
              return (
                <div
                  key={ymd}
                  className="timeline-multiday-col"
                  data-today={isPacificToday(day) || undefined}
                >
                  {TIMELINE_HOURS.map((h) => (
                    <div
                      key={h}
                      className="timeline-hour-gridline"
                      style={{ height: HOUR_HEIGHT }}
                    />
                  ))}
                  {dayEvents.map((e) => {
                    const domain = normDomain(e.domain);
                    const top = pacificHourFraction(e.occurred_at) * HOUR_HEIGHT;
                    const height = Math.max(
                      MIN_BLOCK_HEIGHT,
                      (DEFAULT_EVENT_DURATION_MINUTES / 60) * HOUR_HEIGHT,
                    );
                    return (
                      <button
                        key={e.key}
                        type="button"
                        className="timeline-block timeline-block-narrow"
                        data-domain={domain ?? "personal"}
                        data-gap={e.fusion_status === "gap" || undefined}
                        style={{ top, height }}
                        title={`${pacificTimeLabel(e.occurred_at)} · ${e.title}`}
                        onClick={() => onOpen(e.key)}
                      >
                        <span className="timeline-block-time">
                          {pacificTimeLabel(e.occurred_at)}
                        </span>
                        <span className="timeline-block-title">{e.title}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {nowTop !== null ? (
              <div className="timeline-now-line timeline-now-line-full" style={{ top: nowTop }} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
