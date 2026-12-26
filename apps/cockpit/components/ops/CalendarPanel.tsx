"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawer } from "@/components/EntityDrawer";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { DayTimeline } from "@/components/timeline/DayTimeline";
import { MultiDayTimeline } from "@/components/timeline/MultiDayTimeline";
import { fusionChipClass } from "@/components/timeline/EventCard";
import { apiGet } from "@/lib/api/client";
import type { CalendarGridEvent } from "@/lib/cbmainOps";
import { normDomain } from "@/lib/domain";
import {
  addDays,
  addMonthsPacific,
  isPacificToday,
  isSamePacificMonth,
  monthGridDays,
  monthGridStart,
  pacificDayLabel,
  pacificDayNumber,
  pacificMonthLabel,
  pacificTimeLabel,
  pacificYMD,
  startOfLocalDay,
  type DateTab,
  DATE_TABS,
  inDateTab,
} from "@/lib/timelineFormat";

type CalendarView = "month" | "day" | "multiday" | "list";

const VIEW_OPTIONS: Array<{ id: CalendarView; label: string }> = [
  { id: "month", label: "Month" },
  { id: "day", label: "Day" },
  { id: "multiday", label: "Multi-day" },
  { id: "list", label: "List" },
];

const DOW_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MULTIDAY_SPAN = 3;
const MONTH_DOT_LIMIT = 4;

/**
 * Calendar — Apple-Calendar-style rebuild (T#######, follow-up to T#######).
 *
 * the operator's UX lock (2026-09-22): grid/list chrome shows only title + time + light
 * presence — no lifecycle/approvals/brief payload in the view itself. All of
 * that stays in the event card, opened in the SAME entity drawer
 * (`CalendarEventBody`) from every view via `openEvent(key)`. This file only
 * ever renders `CalendarGridEvent` — the lean projection from
 * `/cockpit/api/calendar/grid` (`getCalendarGrid` in `lib/cbmainOps.ts`) — so
 * Month/Day/Multi-day/List no longer pay for the full timeline's per-item
 * task/comment/approval/lifecycle enrichment just to draw a grid.
 */
// `userId` is accepted (callers pass the signed-in user) but unused here now that
// the panel no longer owns QuickCreate — every create action lives in the event
// drawer (`CalendarEventBody`), which has its own `userId` wiring.
export function CalendarPanel(_props: { userId: string }) {
  const drawer = useEntityDrawer();
  const [view, setView] = useState<CalendarView>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() =>
    startOfLocalDay(new Date()),
  );
  const [selectedDay, setSelectedDay] = useState<Date>(() =>
    startOfLocalDay(new Date()),
  );
  const [dateTab, setDateTab] = useState<DateTab>("today");
  const [events, setEvents] = useState<CalendarGridEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Month-scoped query (T#######): scope the grid fetch to what's actually visible
  // instead of always pulling cockpit_data's full unbounded history. Month uses the
  // grid's own start/end (42 days, Monday-first) — that already covers the spillover
  // cells from the adjacent months a 6-week grid shows, so no separate pad is needed.
  // Day/Multi-day scope to their own visible span. List's date tabs (`past`, `all`)
  // reach arbitrarily far outside any single window, so it deliberately stays
  // unbounded — same fetch it always had — rather than truncating those tabs' data.
  const fetchRange = useMemo<{ from: string; to: string } | null>(() => {
    if (view === "month") {
      const start = monthGridStart(anchorDate);
      return { from: start.toISOString(), to: addDays(start, 42).toISOString() };
    }
    if (view === "day") {
      return {
        from: anchorDate.toISOString(),
        to: addDays(anchorDate, 1).toISOString(),
      };
    }
    if (view === "multiday") {
      return {
        from: anchorDate.toISOString(),
        to: addDays(anchorDate, MULTIDAY_SPAN).toISOString(),
      };
    }
    return null;
  }, [view, anchorDate]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (fetchRange) {
        params.set("from", fetchRange.from);
        params.set("to", fetchRange.to);
      }
      const qs = params.toString();
      const res = await apiGet<{ events: CalendarGridEvent[] }>(
        `/cockpit/api/calendar/grid${qs ? `?${qs}` : ""}`,
      );
      setEvents(res.events || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [fetchRange]);

  useEffect(() => {
    void load();
  }, [load]);

  const sorted = useMemo(
    () =>
      [...events].sort((a, b) => {
        const ta = a.occurred_at ? Date.parse(a.occurred_at) : 0;
        const tb = b.occurred_at ? Date.parse(b.occurred_at) : 0;
        return ta - tb;
      }),
    [events],
  );

  const eventsByDay = useMemo(() => {
    const m = new Map<string, CalendarGridEvent[]>();
    for (const e of sorted) {
      if (!e.occurred_at) continue;
      const key = pacificYMD(e.occurred_at);
      const arr = m.get(key);
      if (arr) arr.push(e);
      else m.set(key, [e]);
    }
    return m;
  }, [sorted]);

  const counts = useMemo(() => {
    const out: Record<DateTab, number> = {
      past: 0,
      today: 0,
      tomorrow: 0,
      this_week: 0,
      this_month: 0,
      next_week: 0,
      all: sorted.length,
    };
    for (const r of sorted) {
      if (inDateTab(r.occurred_at, "past")) out.past += 1;
      if (inDateTab(r.occurred_at, "today")) out.today += 1;
      if (inDateTab(r.occurred_at, "tomorrow")) out.tomorrow += 1;
      if (inDateTab(r.occurred_at, "this_week")) out.this_week += 1;
      if (inDateTab(r.occurred_at, "next_week")) out.next_week += 1;
    }
    return out;
  }, [sorted]);

  const listRows = useMemo(() => {
    const filtered = sorted.filter((r) => inDateTab(r.occurred_at, dateTab));
    if (dateTab !== "past") return filtered;
    return [...filtered].reverse();
  }, [sorted, dateTab]);

  function goToday() {
    const t = startOfLocalDay(new Date());
    setAnchorDate(t);
    setSelectedDay(t);
    setDateTab("today");
  }

  function goPrev() {
    if (view === "month") setAnchorDate((d) => addMonthsPacific(d, -1));
    else if (view === "multiday") setAnchorDate((d) => addDays(d, -MULTIDAY_SPAN));
    else setAnchorDate((d) => addDays(d, -1));
  }

  function goNext() {
    if (view === "month") setAnchorDate((d) => addMonthsPacific(d, 1));
    else if (view === "multiday") setAnchorDate((d) => addDays(d, MULTIDAY_SPAN));
    else setAnchorDate((d) => addDays(d, 1));
  }

  const navLabel =
    view === "month"
      ? pacificMonthLabel(anchorDate)
      : view === "multiday"
        ? `${pacificDayLabel(anchorDate)} – ${pacificDayLabel(addDays(anchorDate, MULTIDAY_SPAN - 1))}`
        : pacificDayLabel(anchorDate);

  function openEvent(key: string) {
    drawer.openEntity("calendar_events", key);
  }

  function selectDay(day: Date) {
    setSelectedDay(day);
    if (view === "multiday") setAnchorDate(day);
  }

  const multidayDays = useMemo(
    () => Array.from({ length: MULTIDAY_SPAN }, (_, i) => addDays(anchorDate, i)),
    [anchorDate],
  );

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Calendar</h1>
          <p>Month, Day, Multi-day and List — one shared event card on open.</p>
        </div>
        <ViewToggle value={view} onChange={setView} options={VIEW_OPTIONS} />
      </div>

      {error ? <div className="error">{error}</div> : null}

      {view !== "list" ? (
        <div className="calendar-nav">
          <button type="button" className="btn btn-tiny" onClick={goPrev} aria-label="Previous">
            ‹
          </button>
          <div className="calendar-nav-label">{navLabel}</div>
          <button type="button" className="btn btn-tiny" onClick={goNext} aria-label="Next">
            ›
          </button>
        </div>
      ) : null}

      {view === "month" ? (
        <>
          <div className="calendar-month-grid">
            {DOW_LABELS.map((d) => (
              <div key={d} className="calendar-month-dow">
                {d}
              </div>
            ))}
            {monthGridDays(anchorDate).map((day) => {
              const key = pacificYMD(day);
              const dayEvents = eventsByDay.get(key) || [];
              const inMonth = isSamePacificMonth(day, anchorDate);
              const today = isPacificToday(day);
              const selected = key === pacificYMD(selectedDay);
              const shown = dayEvents.slice(0, MONTH_DOT_LIMIT);
              const overflow = dayEvents.length - shown.length;
              return (
                <button
                  key={key}
                  type="button"
                  className={
                    "calendar-month-cell" +
                    (inMonth ? "" : " calendar-month-cell-outside") +
                    (selected ? " calendar-month-cell-selected" : "")
                  }
                  onClick={() => selectDay(day)}
                >
                  <span
                    className={
                      "calendar-month-daynum" +
                      (today ? " calendar-month-daynum-today" : "") +
                      (selected && !today ? " calendar-month-daynum-selected" : "")
                    }
                  >
                    {pacificDayNumber(day)}
                  </span>
                  {dayEvents.length > 0 ? (
                    <div className="calendar-month-dots" aria-label={`${dayEvents.length} events`}>
                      {shown.map((e) => (
                        <span
                          key={e.key}
                          className="calendar-dot"
                          data-domain={normDomain(e.domain) ?? "personal"}
                          data-gap={e.fusion_status === "gap" || undefined}
                          title={e.title}
                        />
                      ))}
                      {overflow > 0 ? (
                        <span className="calendar-dot-more">+{overflow}</span>
                      ) : null}
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="calendar-day-panel">
            <h2 className="calendar-day-heading">
              {pacificDayLabel(selectedDay)}
              {isPacificToday(selectedDay) ? " · Today" : ""}
            </h2>
            <DayTimeline
              day={selectedDay}
              events={eventsByDay.get(pacificYMD(selectedDay)) || []}
              onOpen={openEvent}
            />
          </div>
        </>
      ) : null}

      {view === "day" ? (
        <div className="calendar-day-view">
          <h2 className="calendar-day-heading">
            {pacificDayLabel(anchorDate)}
            {isPacificToday(anchorDate) ? " · Today" : ""}
          </h2>
          <DayTimeline
            day={anchorDate}
            events={eventsByDay.get(pacificYMD(anchorDate)) || []}
            onOpen={openEvent}
          />
        </div>
      ) : null}

      {view === "multiday" ? (
        <MultiDayTimeline
          days={multidayDays}
          eventsByDay={eventsByDay}
          selectedDay={anchorDate}
          onSelectDay={(d) => setAnchorDate(d)}
          onOpen={openEvent}
        />
      ) : null}

      {view === "list" ? (
        <>
          <div className="type-tabs" role="tablist" aria-label="Date range">
            {DATE_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={dateTab === t.id}
                className={dateTab === t.id ? "active" : undefined}
                onClick={() => setDateTab(t.id)}
              >
                {t.label} <span className="tab-count">{counts[t.id]}</span>
              </button>
            ))}
          </div>

          {listRows.length === 0 ? (
            <div className="empty">Nothing in this window.</div>
          ) : (
            <div className="calendar-list-lean">
              {listRows.map((e) => {
                const domain = normDomain(e.domain);
                return (
                  <button
                    key={e.key}
                    type="button"
                    className="calendar-list-row"
                    data-domain={domain ?? "personal"}
                    onClick={() => openEvent(e.key)}
                  >
                    <span className="calendar-event-time">
                      {pacificTimeLabel(e.occurred_at)}
                    </span>
                    <span className="calendar-event-title">{e.title}</span>
                    {e.fusion_status ? (
                      <span className={`chip ${fusionChipClass(e.fusion_status)}`}>
                        {e.fusion_status}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : null}

      <button
        type="button"
        className="btn btn-primary calendar-today-btn"
        onClick={goToday}
      >
        Today
      </button>
    </>
  );
}
