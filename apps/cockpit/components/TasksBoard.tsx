"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { TaskDrawer } from "@/components/TaskDrawer";
import { useGooseOptional } from "@/components/goose/GooseProvider";
import { IconGooseChat, IconGooseTalk } from "@/components/gooseIcons";
import { legacyBareOpenId } from "@/lib/deepLink";
import {
  QuickCreateModals,
  type QuickCreateMode,
} from "@/components/QuickCreate";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { apiGet, apiSend } from "@/lib/api/client";
import type { Domain } from "@/lib/domain";
import { filterByDbDomain } from "@/lib/domain";
import { useDomains } from "@/components/DomainsProvider";
import type { AgentRuntime, CrmAccountRow, ProjectRow } from "@/lib/cbmain";
import {
  BOARD_COLUMNS,
  OWNER_USER_ID,
  type TaskStatus,
  type TaskWithMeta,
} from "@/lib/types";
import { shortIdLabel } from "@/lib/shortId";
import { taskWaitingBadge } from "@/lib/kicksOff";
import { bounceLabel, bounceTooltip } from "@/lib/bounceMarker";
import { AgentLogoStack } from "@/components/AgentLogos";
import { IconFilter, IconPlus, IconRefresh } from "@/components/gooseIcons";
import Link from "next/link";
import { useTaskFirst } from "@/components/TaskFirstProvider";
import {
  deskPageHref,
  deskPageLinkAllowed,
} from "@/lib/desk/deskViews";
import { ViewToggle } from "@/components/ui/ViewToggle";
import { TasksUpcoming } from "@/components/TasksUpcoming";
import { fetchTaskSummaries } from "@/lib/execution/fetchTaskExecution";
import {
  formatWaitingAge,
  nextActorAttentionLine,
} from "@/lib/execution/nextActor";
import {
  filterSummariesForView,
  parseTaskView,
  tasksViewSearchParams,
  TASK_VIEW_OPTIONS,
} from "@/lib/execution/views";
import type { ExecSummary, TaskViewId } from "@/lib/execution/types";

const COL_META: Record<
  TaskStatus,
  { label: string; color: string }
> = {
  backlog: { label: "Backlog", color: "var(--muted)" },
  todo: { label: "Todo", color: "var(--cb)" },
  doing: { label: "Doing", color: "var(--accent)" },
  qa: { label: "QA", color: "var(--shared)" },
  review: { label: "Review", color: "var(--shared)" },
  stuck: { label: "Stuck", color: "var(--crit)" },
  done: { label: "Done", color: "var(--muted)" },
  cancelled: { label: "Cancelled", color: "var(--muted)" },
};

const INTERNAL_ACCOUNT_ID = "__internal__";

function isOpenProject(p: ProjectRow): boolean {
  const s = (p.status || "").toLowerCase();
  // stuck is a live blocked state — keep it in the open picker.
  return s !== "completed" && s !== "cancelled" && s !== "archived";
}

function isInternalProject(p: ProjectRow): boolean {
  return !p.account_id || p.classification === "internal";
}

function prLabel(url: string): string {
  const m = url.match(/\/pull\/(\d+)/);
  return m ? `#${m[1]}` : "PR";
}

/** Splits a "type:id" assignee filter key into task_list's two RPC params. */
function splitAssigneeKey(key: string): { type: string; id: string } | null {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  return { type: key.slice(0, sep), id: key.slice(sep + 1) };
}

const TASK_VIEW_LABELS: Record<TaskViewId, string> = {
  all: "All",
  mine: "Mine",
  blocked: "Blocked",
  needs_me: "Needs me",
  upcoming: "Upcoming",
};

const EMPTY_EXEC_SUMMARIES = new Map<string, ExecSummary>();

export function TasksBoard({ userId }: { userId: string }) {
  const drawer = useEntityDrawerOptional();
  const taskFirst = useTaskFirst();
  // T####### §7.8: the Chat / Talk icons exist only with the New UI on.
  const gooseOn = !!useGooseOptional()?.enabled;
  const { domainColor, domainLabel, allDomainOptions } = useDomains();
  const domainOptions: Array<{ value: "all" | Domain; label: string; color?: string }> = [
    { value: "all", label: "All" },
    ...allDomainOptions().map((c) => ({
      value: c,
      label: domainLabel(c),
      color: domainColor(c),
    })),
  ];
  const [tasks, setTasks] = useState<TaskWithMeta[]>([]);
  const [runtimes, setRuntimes] = useState<AgentRuntime[]>([]);
  const [accounts, setAccounts] = useState<CrmAccountRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [createMode, setCreateMode] = useState<QuickCreateMode>(null);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [taskView, setTaskView] = useState<TaskViewId>("all");
  // T#######: the Upcoming list reloads on Refresh via this key.
  const [upcomingReload, setUpcomingReload] = useState(0);
  const isUpcoming = taskView === "upcoming";
  const [execSummaries, setExecSummaries] = useState<Map<string, ExecSummary>>(
    () => new Map(),
  );

  const [domain, setDomain] = useState<"all" | Domain>("all");
  const [accountId, setAccountId] = useState<string>("all");
  const [projectId, setProjectId] = useState<string>("all");
  const [assigneeKey, setAssigneeKey] = useState<string>("all");
  // New UI off = legacy unchanged (review finding 4, PR #2732): the board-local
  // TaskDrawer still opens a task. Only with Goose on does a task open in the
  // shared EntityDrawer, which carries the docked Chat / Talk bar.
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const openTask = (id: string) => {
    if (gooseOn && drawer) drawer.openEntity("tasks", id);
    else setSelectedTaskId(id);
  };
  // Dashboard deep-link filters (?status= / ?due= / ?closed_on=). Default = all.
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
  const [dueFilter, setDueFilter] = useState<"all" | "overdue" | "due14" | "none">("all");
  const [closedOn, setClosedOn] = useState<string | null>(null);

  // T####### — the default window excludes backlog now (server-side
  // excludeBacklog: true); the Backlog column loads on demand instead.
  const [showHidden, setShowHidden] = useState(false);
  // Filters live behind the Filter button; the header shows only
  // Refresh / New / Filter (the operator, 2026-12-18).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [backlogCount, setBacklogCount] = useState(0);
  const [backlogOpen, setBacklogOpen] = useState(false);
  // T####### — done/cancelled collapse to a narrow rail by default so every
  // active stage (todo → stuck) fits at laptop width without sideways hunting.
  const [closedOpen, setClosedOpen] = useState<Record<"done" | "cancelled", boolean>>({
    done: false,
    cancelled: false,
  });
  const [backlogTasks, setBacklogTasks] = useState<TaskWithMeta[]>([]);
  const [backlogOffset, setBacklogOffset] = useState(0);
  const [backlogHasMore, setBacklogHasMore] = useState(true);
  const [backlogLoadingMore, setBacklogLoadingMore] = useState(false);

  // Deep-link target from ?open=<taskId> — e.g. the "Open task" affordance on a
  // task_close_ack / task_promote approval card (deck + /approvals). Mirrors
  // WorkItemsBoard's `?item=` deep-link pattern: a client-only read on mount so
  // this page avoids a useSearchParams Suspense bailout. Works regardless of
  // the board's own domain/account/project filters, since TaskDrawer fetches
  // the task directly by id rather than looking it up in the filtered list.
  useEffect(() => {
    // Only a legacy bare `?open=<uuid>`: a `tasks:<id>` link (Copy link, a
    // pinned task) is opened by EntityDrawerProvider, not this board.
    const id = legacyBareOpenId(window.location.search);
    if (id) openTask(id);
    // One-shot on mount, like the deep-link read it replaces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dashboard deep-links: ?project= ?status= ?due= ?closed_on= — client-only
  // read on mount (no useSearchParams Suspense bailout), applied to filter state.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const proj = sp.get("project");
    if (proj) setProjectId(proj);
    const st = sp.get("status");
    if (st && (BOARD_COLUMNS as string[]).includes(st)) {
      setStatusFilter(st as TaskStatus);
      if (st === "backlog") setBacklogOpen(true);
      if (st === "done" || st === "cancelled") {
        setClosedOpen((prev) => ({ ...prev, [st]: true }));
      }
    }
    const due = sp.get("due");
    if (due === "overdue" || due === "due14" || due === "none") setDueFilter(due);
    const co = sp.get("closed_on");
    if (co && /^\d{4}-\d{2}-\d{2}$/.test(co)) {
      setClosedOn(co);
      setStatusFilter("done");
    }
    setTaskView(parseTaskView(sp.get("view")));
  }, []);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("tasks");
  const { filterRows: relFilterRows, active: relActive } = relFilter;

  // The board's collapse defaults (Backlog idle, done/cancelled railed) would
  // silently drop related tasks the panel counted, so a rel filter widens the
  // board to every status column.
  const backlogExpanded = backlogOpen || relActive;

  const createDefaultDomain: Domain = domain === "all" ? "shared" : domain;

  // Reference data (runtimes/accounts/projects) is fetched once — it backs the
  // filter dropdowns and card metadata, and none of it is scoped by the
  // board's own filters, so it never needs to re-fetch when they change.
  const loadRefData = useCallback(async () => {
    try {
      const [rtRes, acctRes, projRes] = await Promise.all([
        apiGet<{ runtimes: AgentRuntime[] }>("/cockpit/api/runtimes"),
        apiGet<{ accounts: CrmAccountRow[] }>("/cockpit/api/accounts"),
        apiGet<{ projects: ProjectRow[] }>("/cockpit/api/projects"),
      ]);
      setRuntimes(rtRes.runtimes || []);
      setAccounts(
        [...(acctRes.accounts || [])].sort((a, b) =>
          (a.name || "").localeCompare(b.name || ""),
        ),
      );
      setProjects(projRes.projects || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadRefData();
  }, [loadRefData]);

  const projectOptions = useMemo(() => {
    const open = projects.filter(isOpenProject);
    if (accountId === "all") return open;
    if (accountId === INTERNAL_ACCOUNT_ID) return open.filter(isInternalProject);
    return open.filter((p) => p.account_id === accountId);
  }, [projects, accountId]);

  // Derived, not stateful: when the account filter changes, a previously
  // selected project that no longer belongs to it is dropped back to "all"
  // WITHOUT an extra render+refetch cycle (a stateful reset effect would fire
  // a stale-project fetch, then a second corrected one). The <select> below
  // binds to this value, so it visually resets in the same paint.
  const effectiveProjectId = useMemo(() => {
    if (projectId === "all") return "all";
    // Reference data not loaded yet (deep-link on mount): trust the id rather
    // than flashing an unfiltered fetch.
    if (projects.length === 0) return projectId;
    // Deep-linked project may be closed (not in the open picker) — still valid
    // when no account filter narrows the list.
    if (accountId === "all" && projects.some((p) => p.id === projectId)) return projectId;
    return projectOptions.some((p) => p.id === projectId) ? projectId : "all";
  }, [projectId, projectOptions, projects, accountId]);

  // Guards against out-of-order responses: if filters flip twice in quick
  // succession, a slower first request landing after a faster second one
  // must not clobber the (correct, newer) result already on screen.
  const taskReqSeq = useRef(0);

  // The board's own filtered query — every active filter (domain, account/
  // internal, project, assignee) is pushed server-side via task_list RPC
  // params (see T#######) so the DB returns only matching rows, instead of
  // fetching a fixed window and filtering it client-side.
  const loadTasks = useCallback(async () => {
    const seq = ++taskReqSeq.current;
    setError(null);
    setLoadingTasks(true);
    try {
      const qs = new URLSearchParams();
      // No status filter → the route loads every open stage on its own query
      // (T#######), so `limit` only sizes the closed (done/cancelled) slice.
      if (statusFilter !== "all") qs.set("limit", "200");
      if (domain !== "all") qs.set("domain", domain);
      if (effectiveProjectId !== "all") qs.set("projectId", effectiveProjectId);
      if (accountId === INTERNAL_ACCOUNT_ID) {
        qs.set("internal", "1");
      } else if (accountId !== "all") {
        qs.set("accountId", accountId);
      }
      if (assigneeKey !== "all") {
        const split = splitAssigneeKey(assigneeKey);
        if (split) {
          qs.set("assigneeType", split.type);
          qs.set("assigneeId", split.id);
        }
      }
      if (showHidden) qs.set("includeHidden", "1");
      // Push a status / closed-day filter server-side so done tasks (which can
      // fall outside the default 200-row window) are actually loaded.
      if (statusFilter !== "all" && statusFilter !== "backlog") {
        qs.set("status", statusFilter);
      }
      if (closedOn) qs.set("limit", "1000");
      const taskRes = await apiGet<{
        tasks: TaskWithMeta[];
        backlogCount?: number | null;
      }>(`/cockpit/api/tasks?${qs.toString()}`);
      if (seq !== taskReqSeq.current) return; // superseded by a newer request
      // The route now excludes backlog rows from `tasks` server-side
      // (excludeBacklog: true) — the Backlog column reads backlogCount/
      // backlogTasks instead, never this array.
      setTasks(taskRes.tasks || []);
      setBacklogCount(taskRes.backlogCount ?? 0);
    } catch (e) {
      if (seq !== taskReqSeq.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === taskReqSeq.current) setLoadingTasks(false);
    }
  }, [domain, accountId, effectiveProjectId, assigneeKey, showHidden, statusFilter, closedOn]);

  // Re-query whenever any filter changes — this is what makes a filter change
  // (or a task created/updated elsewhere) show up without a hard refresh.
  // T#######: the Upcoming view loads its own window (TasksUpcoming); the
  // board query is skipped while it is showing.
  useEffect(() => {
    if (isUpcoming) return;
    void loadTasks();
  }, [loadTasks, isUpcoming]);

  // The filters the Upcoming view applies: desk (project), owner (assignee),
  // domain, account / internal — same params the board sends.
  const upcomingFilterQs = useMemo(() => {
    const qs = new URLSearchParams();
    if (domain !== "all") qs.set("domain", domain);
    if (effectiveProjectId !== "all") qs.set("projectId", effectiveProjectId);
    if (accountId === INTERNAL_ACCOUNT_ID) {
      qs.set("internal", "1");
    } else if (accountId !== "all") {
      qs.set("accountId", accountId);
    }
    if (assigneeKey !== "all") {
      const split = splitAssigneeKey(assigneeKey);
      if (split) {
        qs.set("assigneeType", split.type);
        qs.set("assigneeId", split.id);
      }
    }
    return qs.toString();
  }, [domain, effectiveProjectId, accountId, assigneeKey]);

  // The Backlog column's own paginated query — same filter shape as loadTasks,
  // fetched only on demand (backlogOpen) since the default window no longer
  // carries backlog rows (T#######).
  const backlogReqSeq = useRef(0);
  const buildBacklogQs = useCallback(
    (offset: number) => {
      const qs = new URLSearchParams();
      qs.set("backlog", "1");
      qs.set("offset", String(offset));
      qs.set("limit", "50");
      if (domain !== "all") qs.set("domain", domain);
      if (effectiveProjectId !== "all") qs.set("projectId", effectiveProjectId);
      if (accountId === INTERNAL_ACCOUNT_ID) {
        qs.set("internal", "1");
      } else if (accountId !== "all") {
        qs.set("accountId", accountId);
      }
      if (assigneeKey !== "all") {
        const split = splitAssigneeKey(assigneeKey);
        if (split) {
          qs.set("assigneeType", split.type);
          qs.set("assigneeId", split.id);
        }
      }
      if (showHidden) qs.set("includeHidden", "1");
      return qs;
    },
    [domain, accountId, effectiveProjectId, assigneeKey, showHidden],
  );

  const loadBacklogPage = useCallback(
    async (offset: number, append: boolean) => {
      const seq = ++backlogReqSeq.current;
      setBacklogLoadingMore(true);
      try {
        const qs = buildBacklogQs(offset);
        const res = await apiGet<{ tasks: TaskWithMeta[] }>(
          `/cockpit/api/tasks?${qs.toString()}`,
        );
        if (seq !== backlogReqSeq.current) return; // superseded
        const page = res.tasks || [];
        setBacklogTasks((prev) => (append ? [...prev, ...page] : page));
        setBacklogOffset(offset + page.length);
        setBacklogHasMore(page.length === 50);
      } catch (e) {
        if (seq !== backlogReqSeq.current) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === backlogReqSeq.current) setBacklogLoadingMore(false);
      }
    },
    [buildBacklogQs],
  );

  // Opening the column, or any filter changing while it's open (buildBacklogQs
  // — and therefore loadBacklogPage — gets a new identity), re-fetches page 0.
  useEffect(() => {
    if (!backlogExpanded) return;
    void loadBacklogPage(0, false);
  }, [backlogExpanded, loadBacklogPage]);

  // T####### §7.8: with Goose on, tasks open in the shared EntityDrawer, which
  // announces an edit with `cockpit:task-changed` (with Goose off the
  // board-local TaskDrawer's onChanged does this). Reload what is on screen.
  useEffect(() => {
    const onTaskChanged = () => {
      if (isUpcoming) return; // TasksUpcoming listens for itself
      void loadTasks();
      if (backlogExpanded) void loadBacklogPage(0, false);
    };
    window.addEventListener("cockpit:task-changed", onTaskChanged);
    return () => window.removeEventListener("cockpit:task-changed", onTaskChanged);
  }, [loadTasks, loadBacklogPage, backlogExpanded, isUpcoming]);

  function toggleBacklogOpen() {
    setBacklogOpen((prev) => {
      const next = !prev;
      if (!next) {
        // Collapsing drops the loaded page so re-opening never shows a stale
        // filtered snapshot next to a freshly-changed filter bar.
        setBacklogTasks([]);
        setBacklogOffset(0);
        setBacklogHasMore(true);
      }
      return next;
    });
  }

  async function hideBacklogCard(taskId: string, e: MouseEvent) {
    e.stopPropagation();
    try {
      const in7Days = new Date(
        Date.now() + 7 * 24 * 60 * 60 * 1000,
      ).toISOString();
      await apiSend(`/cockpit/api/tasks/${taskId}`, "PATCH", {
        hidden_until: in7Days,
      });
      setBacklogTasks((prev) => prev.filter((t) => t.id !== taskId));
      setBacklogCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const assigneeOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: "all", label: "All assignees" },
    ];
    for (const r of runtimes) {
      opts.push({ value: `agent_runtime:${r.id}`, label: r.name });
    }
    const meKey = `user:${OWNER_USER_ID}`;
    opts.push({ value: meKey, label: "Me" });
    const seenUsers = new Set<string>([OWNER_USER_ID]);
    for (const t of tasks) {
      if (t.assignee_type !== "user") continue;
      if (seenUsers.has(t.assignee_id)) continue;
      seenUsers.add(t.assignee_id);
      opts.push({ value: `user:${t.assignee_id}`, label: "User" });
    }
    return opts;
  }, [tasks, runtimes]);

  // `tasks` is now the server-filtered result — task_list applied domain,
  // account/internal, project, and assignee already (see loadTasks above).
  // filterByDomainWall stays as a cheap client-side belt-and-suspenders check
  // (defends against a stale response landing after a fast filter flip), not
  // as the primary filter.
  const byCol = useMemo(() => {
    const map: Record<TaskStatus, TaskWithMeta[]> = {
      backlog: [],
      todo: [],
      doing: [],
      qa: [],
      review: [],
      stuck: [],
      done: [],
      cancelled: [],
    };
    const now = new Date();
    const today0 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const day = 86_400_000;
    for (const t of relFilterRows(filterByDbDomain(tasks, domain), (t) => t.id)) {
      if (closedOn) {
        const done = (t as { completed_at?: string | null }).completed_at ?? t.updated_at;
        if (t.status !== "done" || !done || done.slice(0, 10) !== closedOn) continue;
      }
      if (dueFilter !== "all") {
        if (t.status === "done" || t.status === "cancelled") continue;
        const d = t.due_date ? Date.parse(t.due_date) : NaN;
        if (dueFilter === "none") {
          if (t.due_date) continue;
        } else if (Number.isNaN(d)) {
          continue;
        } else if (dueFilter === "overdue") {
          if (!(d < today0)) continue;
        } else if (!(d >= today0 && d < today0 + 15 * day)) {
          continue;
        }
      }
      map[t.status]?.push(t);
    }
    return map;
  }, [tasks, domain, dueFilter, closedOn, relFilterRows]);

  async function archiveFromCard(taskId: string, e: MouseEvent) {
    e.stopPropagation();
    try {
      await apiSend(`/cockpit/api/tasks/${taskId}/archive`, "POST", {});
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function assigneeShort(t: TaskWithMeta): { label: string; kind: "me" | "bot" } {
    if (t.assignee_type === "user") {
      return t.assignee_id === userId || t.assignee_id === OWNER_USER_ID
        ? { label: "Me", kind: "me" }
        : { label: "U", kind: "me" };
    }
    const rt = runtimes.find((r) => r.id === t.assignee_id);
    const name = rt?.name || "Agent";
    const initials = name
      .split(/\s+/)
      .map((w) => w[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
    return { label: initials || "AG", kind: "bot" };
  }

  // Same domain-wall belt-and-suspenders as byCol above — the backlog page
  // fetch already sends `domain` server-side, this just guards a stale
  // response landing after a fast filter flip.
  const backlogItems = useMemo(
    () =>
      relFilterRows(filterByDbDomain(backlogTasks, domain), (t) => t.id).filter((t) => {
        if (dueFilter === "all") return true;
        if (dueFilter === "none") return !t.due_date;
        if (!t.due_date) return false;
        const d = Date.parse(t.due_date);
        const n = new Date();
        const t0 = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
        return dueFilter === "overdue" ? d < t0 : d >= t0 && d < t0 + 15 * 86_400_000;
      }),
    [backlogTasks, domain, dueFilter, relFilterRows],
  );

  // Everything the board actually renders, across the live columns and the
  // backlog — what the banner's honest-count line compares against.
  const renderedColumns = useMemo(
    () => BOARD_COLUMNS.filter((c) => statusFilter === "all" || c === statusFilter),
    [statusFilter],
  );
  const summaryFetchIds = useMemo(() => {
    if (!taskFirst) return [];
    const ids = new Set<string>();
    for (const col of renderedColumns) {
      const list = col === "backlog" ? backlogItems : byCol[col];
      for (const t of list) ids.add(t.id);
    }
    return [...ids].slice(0, 200);
  }, [taskFirst, renderedColumns, byCol, backlogItems]);

  const summaryFetchKey = summaryFetchIds.join(",");
  const displayExecSummaries = useMemo(() => {
    if (!taskFirst || summaryFetchIds.length === 0) return EMPTY_EXEC_SUMMARIES;
    return execSummaries;
  }, [taskFirst, summaryFetchIds.length, execSummaries]);

  useEffect(() => {
    if (!taskFirst || summaryFetchKey === "") return;
    let cancelled = false;
    // Keyed on the id list, not the array identity, so a re-render with the same ids does not refetch.
    void fetchTaskSummaries(summaryFetchKey.split(",")).then((m) => {
      if (!cancelled) setExecSummaries(m);
    });
    return () => {
      cancelled = true;
    };
  }, [taskFirst, summaryFetchKey]);

  function summaryVisible(taskId: string): boolean {
    if (!taskFirst || taskView === "all") return true;
    const s = displayExecSummaries.get(taskId);
    if (!s) return true;
    return (
      filterSummariesForView([s], taskView, { userId }).length > 0
    );
  }

  const shownCount = useMemo(
    () =>
      renderedColumns.reduce(
        (n, c) => n + (c === "backlog" ? backlogItems.length : byCol[c].length),
        0,
      ),
    [renderedColumns, byCol, backlogItems],
  );

  // One card renderer for every column, including the on-demand Backlog
  // column, so the JSX isn't duplicated — `isBacklog` only adds the Hide
  // affordance; everything else renders exactly as before.
  function renderCard(t: TaskWithMeta, col: TaskStatus, isBacklog: boolean) {
    if (!summaryVisible(t.id)) return null;
    const av = assigneeShort(t);
    const gooseRef = shortIdLabel(t.short_id) || t.title;
    const exec = taskFirst ? displayExecSummaries.get(t.id) : undefined;
    return (
      <article
        key={t.id}
        className="tb-card"
        style={
          {
            "--tb-barc": domainColor(t.domain),
          } as CSSProperties
        }
      >
        {gooseOn ? (
          // T####### §7.8: Chat / Talk about this task, always visible. The
          // row renders even without a short id. Both open the SHARED drawer.
          <div
            className="tb-card-head"
            style={{ display: "flex", alignItems: "center", gap: 4, marginBottom: 2, minHeight: 24 }}
          >
            {shortIdLabel(t.short_id) ? (
              <div
                className="mono tb-card-sid"
                style={{ opacity: 0.55, fontSize: "0.72em", lineHeight: 1 }}
              >
                {shortIdLabel(t.short_id)}
              </div>
            ) : null}
            <span style={{ marginLeft: "auto", display: "inline-flex", gap: 2, flex: "0 0 auto" }}>
              <button
                type="button"
                className="goose-ask-icon tb-goose-icon"
                style={{ width: 26, height: 24, padding: 0, lineHeight: 1 }}
                aria-label={`Chat about ${gooseRef}`}
                title={`Chat about ${gooseRef}`}
                onClick={(e) => {
                  e.stopPropagation();
                  drawer?.openEntity("tasks", t.id, { goose: "chat" });
                }}
              >
                <IconGooseChat size={16} />
              </button>
              <button
                type="button"
                className="goose-ask-icon tb-goose-icon"
                style={{ width: 26, height: 24, padding: 0, lineHeight: 1 }}
                aria-label={`Talk about ${gooseRef}`}
                title={`Talk about ${gooseRef}`}
                onClick={(e) => {
                  e.stopPropagation();
                  drawer?.openEntity("tasks", t.id, { goose: "talk" });
                }}
              >
                <IconGooseTalk size={16} />
              </button>
            </span>
          </div>
        ) : shortIdLabel(t.short_id) ? (
          <div
            className="mono tb-card-sid"
            style={{
              opacity: 0.55,
              fontSize: "0.72em",
              lineHeight: 1,
              marginBottom: 2,
            }}
          >
            {shortIdLabel(t.short_id)}
          </div>
        ) : null}
        <button
          type="button"
          className="tb-tname"
          onClick={(e) => {
            e.stopPropagation();
            openTask(t.id);
          }}
        >
          {t.title}
        </button>
        {taskFirst && exec ? (
          <p className="task-desc muted" style={{ marginTop: 4, marginBottom: 0 }}>
            {exec.project?.name ? (
              <>
                {deskPageLinkAllowed(exec.project.type) ? (
                  <Link href={deskPageHref(exec.project.id)}>
                    <strong>{exec.project.name}</strong>
                  </Link>
                ) : (
                  <strong>{exec.project.name}</strong>
                )}
                {" · "}
              </>
            ) : null}
            {exec.delivery_owner?.label ?? exec.assignee?.label ?? "Unassigned"}
            {" · "}
            {nextActorAttentionLine(exec) || "—"}
            {exec.blockers[0] ? (
              <>
                {" · "}
                blocked
              </>
            ) : null}
            {formatWaitingAge(exec) ? (
              <>
                {" · "}
                {formatWaitingAge(exec)} waiting
              </>
            ) : null}
          </p>
        ) : null}
        {(t.project_id ||
          projects.find((p) => p.id === t.project_id)?.account_id) ? (
          <div className="related-chips" style={{ marginTop: 4 }}>
            {t.project_id ? (
              taskFirst &&
              deskPageLinkAllowed(
                exec?.project?.type ??
                  (projects.find((p) => p.id === t.project_id) as
                    | { project_type?: string | null }
                    | undefined)?.project_type ??
                  null,
              ) ? (
                <Link
                  href={deskPageHref(t.project_id)}
                  className="entity-chip"
                  title="Open desk"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="etype">project</span>
                  <span>{t.project_name || "project"}</span>
                </Link>
              ) : (
                <span
                  className="entity-chip entity-chip-open"
                  role="button"
                  tabIndex={0}
                  title="Open project"
                  onClick={(e) => {
                    e.stopPropagation();
                    drawer?.openEntity("projects", t.project_id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      drawer?.openEntity("projects", t.project_id);
                    }
                  }}
                >
                  <span className="etype">project</span>
                  <span>{t.project_name || "project"}</span>
                </span>
              )
            ) : null}
            {(() => {
              const proj = projects.find((p) => p.id === t.project_id);
              const acctId = proj?.account_id;
              if (!acctId) return null;
              return (
                <span
                  className="entity-chip entity-chip-open"
                  role="button"
                  tabIndex={0}
                  title="Open account"
                  onClick={(e) => {
                    e.stopPropagation();
                    drawer?.openEntity("accounts", acctId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      drawer?.openEntity("accounts", acctId);
                    }
                  }}
                >
                  <span className="etype">account</span>
                  <span>{proj?.account_name || "account"}</span>
                </span>
              );
            })()}
          </div>
        ) : null}
        {taskWaitingBadge(t) ? (
          <div className="tb-waiting-badge">{taskWaitingBadge(t)}</div>
        ) : null}
        {bounceLabel(t) ? (
          <div className="tb-bounce-badge" title={bounceTooltip(t)}>
            {bounceLabel(t)}
          </div>
        ) : null}
        <div className="tb-cfoot">
          {t.status === "doing" && t.session_live ? (
            <span className="tb-live">
              <span className="tb-pulse" />
              session live
            </span>
          ) : t.status === "stuck" ? (
            <span className="tb-live tb-crit">needs you</span>
          ) : t.pr_url ? (
            <span className="tb-prlink">{prLabel(t.pr_url)}</span>
          ) : null}
          {av.kind === "bot" && t.dispatch_mode ? (
            <span
              className={`tb-route tb-route-${t.dispatch_mode}`}
              title={
                t.dispatch_mode === "instant"
                  ? `${t.project_name || "This project"} dispatches on approval — approving runs it on the click`
                  : `${t.project_name || "This project"} drains — the agent claims this on its next scheduled wake`
              }
            >
              {t.dispatch_mode}
            </span>
          ) : null}
          {t.workers && t.workers.length ? (
            <AgentLogoStack workers={t.workers} max={3} />
          ) : (
            <span className={`tb-ava tb-${av.kind}`}>{av.label}</span>
          )}
        </div>
        {col === "done" || col === "cancelled" ? (
          <button
            type="button"
            className="tb-arch"
            title="Archive"
            onClick={(e) => void archiveFromCard(t.id, e)}
          >
            Archive ⤵
          </button>
        ) : null}
        {isBacklog ? (
          <button
            type="button"
            className="tb-arch"
            title="Hide this task for 1 week (set a longer hide from the task drawer)"
            onClick={(e) => void hideBacklogCard(t.id, e)}
          >
            Hide
          </button>
        ) : null}
      </article>
    );
  }

  const activeFilterCount =
    (domain !== "all" ? 1 : 0) +
    (accountId !== "all" ? 1 : 0) +
    (effectiveProjectId !== "all" ? 1 : 0) +
    (assigneeKey !== "all" ? 1 : 0) +
    (statusFilter !== "all" ? 1 : 0) +
    (dueFilter !== "all" ? 1 : 0) +
    (closedOn ? 1 : 0) +
    (showHidden ? 1 : 0);

  return (
    <div className="tb-wrap">
      <div className="tb-header">
        <div className="tb-title">
          <h1>Tasks</h1>
          <p>Open a task to see everything and move its stage — automation runs on the move.</p>
        </div>
        <div className="tb-spacer" />
        {taskFirst || isUpcoming ? (
          <ViewToggle
            value={taskView}
            onChange={(v) => {
              setTaskView(v);
              const url = new URL(window.location.href);
              const next = tasksViewSearchParams(url.searchParams, v);
              const q = next.toString();
              window.history.replaceState(
                null,
                "",
                q ? `${url.pathname}?${q}` : url.pathname,
              );
            }}
            options={TASK_VIEW_OPTIONS.map((id) => ({
              id,
              label: TASK_VIEW_LABELS[id],
            }))}
            label="Task view"
          />
        ) : null}
        <div className="tb-actions">
          <button
            type="button"
            className="btn tb-act"
            onClick={() =>
              isUpcoming ? setUpcomingReload((n) => n + 1) : void loadTasks()
            }
            disabled={loadingTasks}
            title="Re-run the current filtered query"
          >
            <IconRefresh size={15} className={loadingTasks ? "tb-spin" : undefined} />
            <span>{loadingTasks ? "Refreshing…" : "Refresh"}</span>
          </button>
          <button
            type="button"
            className="btn btn-primary tb-act"
            onClick={() => setCreateMode("task")}
          >
            <IconPlus size={15} />
            <span>New</span>
          </button>
          <button
            type="button"
            className="btn tb-act"
            aria-expanded={filtersOpen}
            aria-controls="tb-filter-panel"
            onClick={() => setFiltersOpen((v) => !v)}
            data-testid="task-filter-toggle"
          >
            <IconFilter size={15} />
            <span>Filter</span>
            {activeFilterCount > 0 ? (
              <span className="tb-fcount" aria-label={`${activeFilterCount} active`}>
                {activeFilterCount}
              </span>
            ) : null}
          </button>
        </div>
        {filtersOpen ? (
        <div className="tb-filters" id="tb-filter-panel" data-testid="task-filters">
          <div className="tb-fld tb-dom">
            <label>Domain</label>
            <div className="tb-seg" role="group" aria-label="Domain filter">
              {domainOptions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={domain === opt.value}
                  onClick={() => setDomain(opt.value)}
                >
                  {opt.color ? (
                    <span className="dot" style={{ background: opt.color }} />
                  ) : null}
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="tb-fld">
            <label htmlFor="tb-fa">Account</label>
            <select
              id="tb-fa"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="all">All accounts</option>
              <option value={INTERNAL_ACCOUNT_ID}>Internal</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name || a.id}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="tb-fp">Project</label>
            <select
              id="tb-fp"
              value={effectiveProjectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="all">
                {accountId === "all" ? "All projects" : "All open projects"}
              </option>
              {projectOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {accountId === "all"
                    ? `${p.name || p.id} · ${p.account_name || (isInternalProject(p) ? "Internal" : "—")}`
                    : p.name || p.id}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="tb-fas">Assignee</label>
            <select
              id="tb-fas"
              value={assigneeKey}
              onChange={(e) => setAssigneeKey(e.target.value)}
            >
              {assigneeOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="tb-fst">Status</label>
            <select
              id="tb-fst"
              value={statusFilter}
              onChange={(e) => {
                const v = e.target.value as TaskStatus | "all";
                setStatusFilter(v);
                if (v === "backlog") setBacklogOpen(true);
                if (v !== "done") setClosedOn(null);
              }}
            >
              <option value="all">All statuses</option>
              {BOARD_COLUMNS.map((c) => (
                <option key={c} value={c}>
                  {COL_META[c].label}
                </option>
              ))}
            </select>
          </div>
          <div className="tb-fld">
            <label htmlFor="tb-fdue">Due</label>
            <select
              id="tb-fdue"
              value={dueFilter}
              onChange={(e) => setDueFilter(e.target.value as typeof dueFilter)}
            >
              <option value="all">Any due date</option>
              <option value="overdue">Overdue</option>
              <option value="due14">Due in 14d</option>
              <option value="none">No due date</option>
            </select>
          </div>
          {closedOn ? (
            <div className="tb-fld">
              <label>&nbsp;</label>
              <button type="button" className="btn" onClick={() => setClosedOn(null)}>
                Closed {closedOn} ✕
              </button>
            </div>
          ) : null}
          <div className="tb-fld">
            <label htmlFor="tb-fhidden">&nbsp;</label>
            <label className="tb-check" htmlFor="tb-fhidden">
              <input
                id="tb-fhidden"
                type="checkbox"
                checked={showHidden}
                onChange={(e) => setShowHidden(e.target.checked)}
              />
              Show hidden
            </label>
          </div>
        </div>
        ) : null}
      </div>

      {error ? <div className="error">{error}</div> : null}

      <QuickCreateModals
        userId={userId}
        mode={createMode}
        defaultDomain={createDefaultDomain}
        onClose={() => {
          setCreateMode(null);
          void loadTasks();
        }}
      />

      {isUpcoming ? (
        <TasksUpcoming
          filterQs={upcomingFilterQs}
          reloadKey={upcomingReload}
          runtimes={runtimes}
          userId={userId}
          domainColor={domainColor}
          onOpenTask={openTask}
          onError={setError}
        />
      ) : (
      <>
      <RelFilterBanner state={relFilter} shown={shownCount} noun="Tasks" />

      <div className="tb-board">
        {renderedColumns.map((col) => {
          const meta = COL_META[col];
          const isBacklog = col === "backlog";
          const items = isBacklog ? backlogItems : byCol[col];
          const count = isBacklog && !relActive ? backlogCount : items.length;
          const isClosed = col === "done" || col === "cancelled";
          // A closed column is a recent slice, not the full history.
          const countLabel = isClosed && count >= 50 && !closedOn ? `${count}+` : String(count);
          // Collapsed rail: backlog while hidden (as before — idle, loads on
          // demand), done/cancelled until expanded. A status deep-link that
          // isolates one column always shows it expanded.
          const collapsed =
            statusFilter === "all" &&
            !relActive &&
            (isBacklog ? !backlogOpen : isClosed && !closedOn ? !closedOpen[col] : false);
          if (collapsed) {
            return (
              <button
                key={col}
                type="button"
                className="tb-rail"
                data-col={col}
                aria-label={`Show ${meta.label} (${countLabel})`}
                title={`Show ${meta.label}`}
                onClick={() =>
                  isBacklog
                    ? toggleBacklogOpen()
                    : setClosedOpen((prev) => ({ ...prev, [col]: true }))
                }
              >
                <span className="tb-stripe" style={{ background: meta.color }} />
                <span className="tb-count">{countLabel}</span>
                <h2>{meta.label}</h2>
              </button>
            );
          }
          return (
            <section key={col} className="tb-col" data-col={col}>
              <div className="tb-colhead">
                <span className="tb-stripe" style={{ background: meta.color }} />
                <h2>{meta.label}</h2>
                <span className="tb-count">{countLabel}</span>
                {isBacklog && !relActive ? (
                  <button
                    type="button"
                    className="tb-btn-s"
                    onClick={toggleBacklogOpen}
                  >
                    {backlogOpen ? "Hide" : "Show"}
                  </button>
                ) : isClosed && statusFilter === "all" && !relActive && !closedOn ? (
                  <button
                    type="button"
                    className="tb-btn-s"
                    onClick={() => setClosedOpen((prev) => ({ ...prev, [col]: false }))}
                  >
                    Hide
                  </button>
                ) : null}
              </div>
              <div className="tb-cards">
                {isBacklog && !backlogExpanded ? (
                  <div className="tb-empty">
                    {backlogCount} idle — click Show to load
                  </div>
                ) : items.length === 0 ? (
                  <div className="tb-empty">
                    {isBacklog && backlogLoadingMore ? "Loading…" : "Nothing here"}
                  </div>
                ) : (
                  items.map((t) => renderCard(t, col, isBacklog))
                )}
                {isBacklog && backlogExpanded && items.length > 0 && backlogHasMore ? (
                  <button
                    type="button"
                    className="tb-btn-s"
                    style={{ width: "100%", marginTop: 8 }}
                    disabled={backlogLoadingMore}
                    onClick={() => void loadBacklogPage(backlogOffset, true)}
                  >
                    {backlogLoadingMore ? "Loading…" : "Load more"}
                  </button>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      </>
      )}

      {gooseOn ? null : (
        <TaskDrawer
          taskId={selectedTaskId}
          runtimes={runtimes}
          onClose={() => setSelectedTaskId(null)}
          onChanged={() =>
            isUpcoming ? setUpcomingReload((n) => n + 1) : void loadTasks()
          }
        />
      )}
    </div>
  );
}
