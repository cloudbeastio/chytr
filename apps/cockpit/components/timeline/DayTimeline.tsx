"use client";

import { useEffect, useRef, useState } from "react";
import type { CalendarGridEvent } from "@/lib/cbmainOps";
import { normDomain } from "@/lib/domain";
import {
  DEFAULT_EVENT_DURATION_MINUTES,
  TIMELINE_HOURS,
  hourLabel,
  isPacificToday,
  pacificHourFraction,
  pacificNowFraction,
  pacificTimeLabel,
} from "@/lib/timelineFormat";

// Shared with MultiDayTimeline.tsx so both render one hour axis, not two slightly
// different ones.
export const HOUR_HEIGHT = 48; // px per hour row — TIMELINE_HOURS.length * this = total grid height
export const MIN_BLOCK_HEIGHT = 22; // px — keeps a 0-duration/short block legible + clickable
export const SCROLL_TO_HOUR = 7; // auto-scroll a fresh timeline to ~7 AM, not midnight

/**
 * One day's Apple-style hour timeline: a shared hour axis on the left, event
 * blocks positioned by time-of-day with a domain-colored left accent bar
 * (same accent convention as `.meeting-card[data-domain]`, see globals.css
 * "Domain color-coding"), and a live current-time line when `day` is today.
 *
 * Reused by both the standalone "Day" view and Month's inline day-detail
 * panel (T#######) — one component, one visual language, no second card type.
 * Real block *height* still defaults to `DEFAULT_EVENT_DURATION_MINUTES`
 * (see that constant's doc) until an end/duration field reaches the client.
 */
export function DayTimeline({
  day,
  events,
  onOpen,
  emptyLabel = "Nothing on this day.",
}: {
  day: Date;
  events: CalendarGridEvent[];
  onOpen: (key: string) => void;
  emptyLabel?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const today = isPacificToday(day);
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (!today) return;
    const id = setInterval(() => forceTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [today]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = Math.max(0, SCROLL_TO_HOUR * HOUR_HEIGHT - HOUR_HEIGHT);
  }, [day]);

  const nowTop = today ? pacificNowFraction() * HOUR_HEIGHT : null;

  return (
    <div className="timeline-day" data-empty={events.length === 0}>
      {events.length === 0 ? (
        <div className="empty timeline-day-empty">{emptyLabel}</div>
      ) : null}
      <div className="timeline-scroll" ref={scrollRef}>
        <div
          className="timeline-hour-grid"
          style={{ height: TIMELINE_HOURS.length * HOUR_HEIGHT }}
        >
          {TIMELINE_HOURS.map((h) => (
            <div
              key={h}
              className="timeline-hour-row"
              style={{ height: HOUR_HEIGHT }}
            >
              <span className="timeline-hour-label">{hourLabel(h)}</span>
            </div>
          ))}
          {nowTop !== null ? (
            <div className="timeline-now-line" style={{ top: nowTop }}>
              <span className="timeline-now-dot" />
            </div>
          ) : null}
          <div className="timeline-events-col">
            {events.map((e) => {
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
                  className="timeline-block"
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
        </div>
      </div>
    </div>
  );
}
