"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { apiGet } from "@/lib/api/client";
import type { AgentRuntime } from "@/lib/cbmain";
import { shortIdLabel } from "@/lib/shortId";
import type { TaskStatus, TaskWithMeta } from "@/lib/types";
import { fetchTaskSummaries } from "@/lib/execution/fetchTaskExecution";
import type { ExecSummary } from "@/lib/execution/types";
import {
  groupUpcoming,
  hiddenUntilLabel,
  isHiddenNow,
  UPCOMING_TIME_ZONE,
  upcomingMarkers,
} from "@/lib/execution/upcoming";
import styles from "./TasksUpcoming.module.css";

const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  qa: "QA",
  review: "Review",
  stuck: "Stuck",
  done: "Done",
  cancelled: "Cancelled",
};

/** The summaries route takes at most 200 ids per call. */
const SUMMARY_CHUNK = 200;

async function fetchSummariesChunked(ids: string[]): Promise<Map<string, ExecSummary>> {
  const out = new Map<string, ExecSummary>();
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += SUMMARY_CHUNK) parts.push(ids.slice(i, i + SUMMARY_CHUNK));
  const maps = await Promise.all(parts.map((p) => fetchTaskSummaries(p).catch(() => new Map())));
  for (const m of maps) for (const [k, v] of m) out.set(k, v);
  return out;
}

/**
 * T####### — the Tasks "Upcoming" view: open tasks (backlog included, hidden
 * included and marked) grouped by due day, in the time zone the route sends. `filterQs` carries the board's
 * desk / owner / domain / account filters; the route adds `upcoming=1`.
 */
export function TasksUpcoming({
  filterQs,
  reloadKey,
  runtimes,
  userId,
  domainColor,
  onOpenTask,
  onError,
}: {
  filterQs: string;
  reloadKey: number;
  runtimes: AgentRuntime[];
  userId: string;
  domainColor: (code: string) => string;
  onOpenTask: (id: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [tasks, setTasks] = useState<TaskWithMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [summaries, setSummaries] = useState<Map<string, ExecSummary>>(() => new Map());
  const [overdueOpen, setOverdueOpen] = useState(false);
  const [noDueOpen, setNoDueOpen] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [timeZone, setTimeZone] = useState(UPCOMING_TIME_ZONE);
  // Bumped on every load: fresh rows get fresh markers.
  const [epoch, setEpoch] = useState(0);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    // No synchronous setState here (react-hooks/set-state-in-effect): rows
    // already on screen stay until the reload lands.
    try {
      const qs = new URLSearchParams(filterQs);
      qs.set("upcoming", "1");
      const res = await apiGet<{ tasks: TaskWithMeta[]; timeZone?: string }>(`/cockpit/api/tasks?${qs.toString()}`);
      if (mine !== seq.current) return;
      onError(null);
      setTasks(res.tasks || []);
      setTimeZone(res.timeZone || UPCOMING_TIME_ZONE);
      setSummaries(new Map());
      setEpoch((e) => e + 1);
      setNow(new Date());
    } catch (e) {
      if (mine !== seq.current) return;
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [filterQs, onError]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  useEffect(() => {
    const onChanged = () => void load();
    window.addEventListener("cockpit:task-changed", onChanged);
    return () => window.removeEventListener("cockpit:task-changed", onChanged);
  }, [load]);

  // Grouping first without summaries (row signals catch routine tasks), then
  // again once summaries land (their origin is the authoritative routine check).
  const groups = useMemo(
    () => groupUpcoming(tasks, now, { summaries, timeZone }),
    [tasks, now, summaries, timeZone],
  );

  // Markers are read for the rows on screen: the day groups, plus Overdue /
  // No due date only once opened.
  const visibleIds = useMemo(() => {
    const ids: string[] = [];
    for (const d of groups.days) for (const t of d.tasks) ids.push(t.id);
    if (overdueOpen) for (const t of groups.overdue) ids.push(t.id);
    if (noDueOpen) for (const t of groups.noDue) ids.push(t.id);
    return ids;
  }, [groups, overdueOpen, noDueOpen]);
  const visibleKey = visibleIds.join(",");

  useEffect(() => {
    if (!visibleKey) return;
    let cancelled = false;
    const missing = visibleKey.split(",").filter((id) => !summaries.has(id));
    if (missing.length === 0) return;
    void fetchSummariesChunked(missing).then((m) => {
      if (cancelled || m.size === 0) return;
      setSummaries((prev) => {
        const next = new Map(prev);
        for (const [k, v] of m) next.set(k, v);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
    // summaries is read, not a trigger: a landed batch must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, epoch]);

  function ownerLabel(t: TaskWithMeta, s: ExecSummary | undefined): string {
    if (s?.assignee?.label) return s.assignee.label;
    if (t.assignee_type === "user") return t.assignee_id === userId ? "Me" : "Person";
    return runtimes.find((r) => r.id === t.assignee_id)?.name || "Agent";
  }

  function renderRow(t: TaskWithMeta) {
    const s = summaries.get(t.id);
    const m = upcomingMarkers(s);
    const hidden = isHiddenNow(t, now) && t.hidden_until;
    const desk = t.project_name || s?.project?.name || null;
    return (
      <li key={t.id}>
        <button
          type="button"
          className={styles.row}
          style={{ "--row-bar": domainColor(t.domain) } as CSSProperties}
          onClick={() => onOpenTask(t.id)}
          data-testid="upcoming-row"
        >
          <span className={styles.titleLine}>
            {shortIdLabel(t.short_id) ? (
              <span className={styles.sid}>{shortIdLabel(t.short_id)}</span>
            ) : null}
            <span className={styles.title}>{t.title}</span>
          </span>
          <span className={styles.meta}>
            {desk ? <span>{desk}</span> : null}
            <span>{ownerLabel(t, s)}</span>
            <span>{STATUS_LABEL[t.status] ?? t.status}</span>
            {m.blocked ? <span className={styles.markerBlocked}>Blocked</span> : null}
            {m.cardWaiting ? <span className={styles.markerCard}>Card waiting</span> : null}
            {hidden ? (
              <span className={styles.markerHidden}>{hiddenUntilLabel(t.hidden_until as string, timeZone)}</span>
            ) : null}
          </span>
        </button>
      </li>
    );
  }

  if (loading && tasks.length === 0) {
    return <p className={styles.note}>Loading upcoming tasks…</p>;
  }

  return (
    <div className={styles.wrap} data-testid="tasks-upcoming">
      <section className={styles.group}>
        <button
          type="button"
          className={groups.overdue.length ? styles.toggleCrit : styles.toggle}
          aria-expanded={overdueOpen}
          onClick={() => setOverdueOpen((v) => !v)}
          data-testid="upcoming-overdue"
        >
          Overdue <span className={styles.count}>{groups.overdue.length}</span>
          <span className={styles.chev}>{overdueOpen ? "Hide" : "Show"}</span>
        </button>
        {overdueOpen && groups.overdue.length ? (
          <ul className={styles.list}>{groups.overdue.map(renderRow)}</ul>
        ) : null}
      </section>

      {groups.days.map((d) => (
        <section key={d.key} className={styles.group} data-day={d.key}>
          <h2 className={d.tasks.length ? styles.head : styles.headEmpty}>
            {d.label} <span className={styles.count}>{d.tasks.length}</span>
          </h2>
          {d.tasks.length ? <ul className={styles.list}>{d.tasks.map(renderRow)}</ul> : null}
        </section>
      ))}

      {groups.later.length ? (
        <p className={styles.note}>
          {groups.later.length} more due after {groups.days[groups.days.length - 1]?.label}.
        </p>
      ) : null}

      <section className={styles.group}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={noDueOpen}
          onClick={() => setNoDueOpen((v) => !v)}
          data-testid="upcoming-no-due"
        >
          No due date <span className={styles.count}>{groups.noDue.length}</span>
          <span className={styles.chev}>{noDueOpen ? "Hide" : "Show"}</span>
        </button>
        {noDueOpen && groups.noDue.length ? (
          <ul className={styles.list}>{groups.noDue.map(renderRow)}</ul>
        ) : null}
      </section>
    </div>
  );
}
