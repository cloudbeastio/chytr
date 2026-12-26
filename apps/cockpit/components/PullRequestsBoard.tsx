"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useEntityDrawerOptional } from "@/components/EntityDrawer";
import { EntityRef } from "@/components/EntityRef";
import { Modal } from "@/components/Modal";
import { RelFilterBanner, useRelFilter } from "@/components/RelFilter";
import { WorkItemsList } from "@/components/WorkItemsList";
import { DataTable } from "@/components/ui/DataTable";
import { NameButton } from "@/components/ui/NameButton";
import { RowActions } from "@/components/ui/RowActions";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  agentChipClass,
  agentChipLabel,
  deriveAgent,
} from "@/lib/githubAgent";
import { type WorkItem } from "@/lib/workItems";

/** Hard-deny on the edge too — don't offer Archive for the knowledge-graph SoT. */
const NEVER_ARCHIVE = new Set(["your-org/your-repo"]);

type WorkSession = {
  work_item_id: string | null;
  repo_full_name: string | null;
  branch: string;
  session_url: string | null;
  session_kind: string | null;
  agent_id: string | null;
  kind: string;
  ref: string;
  status: string;
  last_heartbeat_at: string | null;
  lease_ttl_minutes: number | null;
};

/**
 * The task bound to a PR, resolved through the `ops.work_item_prs` junction (§7b.5).
 * `null` when the PR has no binding — normal, and the card must still render.
 */
type PrTask = {
  task_id: string | null;
  task_title: string | null;
  task_status: string | null;
  work_item_id: string | null;
  role: string | null;
};

type GitHubPr = {
  repo_full_name: string;
  number: number;
  title: string;
  author_login: string | null;
  author_is_bot: boolean;
  head_ref: string;
  base_ref: string;
  is_draft: boolean;
  state: string;
  agent: string | null;
  html_url: string;
  github_updated_at: string | null;
  synced_at: string | null;
  session?: WorkSession;
  task?: PrTask | null;
};

type GitHubBranch = {
  repo_full_name: string;
  name: string;
  is_default: boolean;
  ahead: number | null;
  behind: number | null;
  last_commit_at: string | null;
  agent: string | null;
  synced_at: string | null;
  session?: WorkSession;
};

type CheckInTask = {
  id: string;
  title: string;
  status: string;
};

type GitHubRepo = {
  full_name: string;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  default_branch: string;
  project_slug: string | null;
  html_url: string;
  synced_at: string | null;
  check_in_task?: CheckInTask | null;
  open_pr_count: number;
  branches: GitHubBranch[];
};

type PullRequestsResponse = {
  ok: boolean;
  filters: { state: PrStateFilter; repo: string; since: string | null; limit: number };
  pull_requests: GitHubPr[];
  has_more: boolean;
  repos: GitHubRepo[];
  sessions_supported?: boolean;
  junction_supported?: boolean;
};

/**
 * PR state filter — server-side (design §7b.2). Every click issues a NEW request; the
 * board never slices a preloaded set. Label is "Ready (non-draft)", not "Ready to
 * review": the cache has no head_sha/checks column, so no CI-green check is performed.
 */
type PrStateFilter = "open" | "ready" | "merged" | "closed" | "all";

const PR_STATE_TABS: Array<{ id: PrStateFilter; label: string }> = [
  { id: "open", label: "Open" },
  { id: "ready", label: "Ready (non-draft)" },
  { id: "merged", label: "Merged" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "All" },
];

const PR_TABLE_COLUMNS = [
  { key: "expand", label: "" },
  { key: "updated", label: "Updated" },
  { key: "repo", label: "Repo" },
  { key: "pr", label: "PR" },
  { key: "title", label: "Title" },
  { key: "agent", label: "Agent" },
  { key: "task", label: "Task" },
  { key: "work", label: "Work items" },
  { key: "refs", label: "Refs" },
  { key: "actions", label: "" },
];

/** merged/closed/all are `since`-bounded server-side; open/ready are unbounded worklists. */
const BOUNDED_STATES = new Set<PrStateFilter>(["merged", "closed", "all"]);

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return "—";
  const sec = Math.floor(ms / 1000);
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

function shortRef(ref: string, max = 28): string {
  if (ref.length <= max) return ref;
  return `${ref.slice(0, max - 1)}…`;
}

function isBranchStale(lastCommitAt: string | null): boolean {
  if (!lastCommitAt) return false;
  const days =
    (Date.now() - new Date(lastCommitAt).getTime()) / (1000 * 60 * 60 * 24);
  return days > 14;
}

function prAgent(pr: GitHubPr): string {
  return (
    pr.agent ||
    deriveAgent(pr.head_ref, pr.author_login, pr.author_is_bot)
  );
}

function branchAgent(branch: GitHubBranch): string {
  return branch.agent || deriveAgent(branch.name);
}

/** Task statuses that mean the work is NOT finished. */
const OPEN_TASK_STATUSES = new Set(["backlog", "todo", "doing", "qa", "review", "stuck"]);

/**
 * Colour the task chip by PR/task COHERENCE, not by task status alone (§7b.5 point 2).
 * The two incoherent pairs are the whole reason this join is on the filter surface:
 *   merged PR + still-open task  → the `merged_task_open` audit, made clickable
 *   open PR   + done task        → today's #436/#437 class
 */
function taskChipClass(pr: GitHubPr): string {
  const status = pr.task?.task_status;
  if (!status) return "chip-off";
  const open = OPEN_TASK_STATUSES.has(status);
  if (pr.state === "merged" && open) return "chip-warn";
  if (pr.state === "open" && status === "done") return "chip-warn";
  return "chip-ok";
}

function maxSyncedAt(repos: GitHubRepo[], prs: GitHubPr[]): string | null {
  let max: string | null = null;
  for (const iso of [
    ...repos.flatMap((repo) => [repo.synced_at, ...repo.branches.map((b) => b.synced_at)]),
    ...prs.map((p) => p.synced_at),
  ]) {
    if (!iso) continue;
    if (!max || iso > max) max = iso;
  }
  return max;
}

function prKey(pr: GitHubPr): string {
  return `${pr.repo_full_name}#${pr.number}`;
}

function AgentChip({ agent }: { agent: string }) {
  const cls = agentChipClass(agent);
  return (
    <span className={`chip ${cls}`.trim()}>{agentChipLabel(agent)}</span>
  );
}

function RepoSection({
  repo,
  onError,
  onArchived,
}: {
  repo: GitHubRepo;
  onError: (msg: string) => void;
  onArchived: (fullName: string) => void;
}) {
  const drawer = useEntityDrawerOptional();
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [checkInTask, setCheckInTask] = useState<CheckInTask | null>(
    repo.check_in_task ?? null,
  );
  const [checkInBusy, setCheckInBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const canArchive = !NEVER_ARCHIVE.has(repo.full_name.toLowerCase());

  // Keep local chip in sync when parent reloads (Refresh).
  useEffect(() => {
    setCheckInTask(repo.check_in_task ?? null);
  }, [repo.check_in_task]);

  const visibleBranches = useMemo(
    () => repo.branches.filter((b) => !b.name.startsWith("dependabot/")),
    [repo.branches],
  );

  async function onCheckIn() {
    setCheckInBusy(true);
    try {
      const res = await apiSend<{
        ok: boolean;
        created: boolean;
        reason: string;
        task: CheckInTask;
      }>("/cockpit/api/pull-requests/check-in", "POST", {
        repo: repo.full_name,
      });
      setCheckInTask(res.task);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckInBusy(false);
    }
  }

  async function onConfirmArchive() {
    setArchiveBusy(true);
    try {
      await apiSend("/cockpit/api/pull-requests", "POST", {
        action: "archive",
        repo: repo.full_name,
      });
      setArchiveOpen(false);
      onArchived(repo.full_name);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setArchiveBusy(false);
    }
  }

  return (
    <section className="card">
      <div
        className="meta"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.45rem",
          alignItems: "center",
        }}
      >
        <h3 style={{ margin: 0 }}>
          <a href={repo.html_url} target="_blank" rel="noreferrer">
            {repo.full_name}
          </a>
        </h3>
        {repo.project_slug ? (
          <button
            type="button"
            className="chip chip-ok"
            onClick={() =>
              drawer?.openEntity("projects", repo.project_slug as string)
            }
          >
            {repo.project_slug}
          </button>
        ) : (
          <span className="chip chip-warn">No project — link</span>
        )}
        {checkInTask ? (
          <a
            href="/tasks"
            className="chip chip-ok"
            title={`${checkInTask.title} (${checkInTask.status})`}
          >
            Check-in queued · {checkInTask.status}
          </a>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={checkInBusy}
            onClick={() => void onCheckIn()}
            title="Queue a repo-check-in task for this repo"
          >
            {checkInBusy ? "Queuing…" : "Check in"}
          </button>
        )}
        {canArchive ? (
          <button
            type="button"
            className="btn btn-bad"
            disabled={archiveBusy}
            onClick={() => setArchiveOpen(true)}
            title="Archive this repo on GitHub (removes it from this list)"
          >
            Archive
          </button>
        ) : null}
        <span className="chip chip-off">
          {repo.open_pr_count} open PR{repo.open_pr_count === 1 ? "" : "s"}
        </span>
      </div>

      <Modal
        open={archiveOpen}
        title={`Archive ${repo.full_name}?`}
        onClose={() => !archiveBusy && setArchiveOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn"
              disabled={archiveBusy}
              onClick={() => setArchiveOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-bad"
              disabled={archiveBusy}
              onClick={() => void onConfirmArchive()}
            >
              {archiveBusy ? "Archiving…" : "Archive on GitHub"}
            </button>
          </>
        }
      >
        <p style={{ marginTop: 0 }}>
          This archives <span className="mono">{repo.full_name}</span> on GitHub
          (read-only, not deleted). It drops off Pending PRs immediately. You can
          unarchive later in GitHub Settings.
        </p>
        <p style={{ marginBottom: 0, opacity: 0.75 }}>
          Requires the GitHub App <strong>Administration: Read &amp; write</strong>{" "}
          permission on your-org. If you get a 403, grant that, Accept the
          install update, and retry.
        </p>
      </Modal>

      {visibleBranches.length > 0 ? (
        <div style={{ marginTop: "0.75rem" }}>
          <button
            type="button"
            className="btn"
            onClick={() => setBranchesOpen((v) => !v)}
            aria-expanded={branchesOpen}
          >
            Branches ({visibleBranches.length})
            <span aria-hidden style={{ marginLeft: "0.35rem" }}>
              {branchesOpen ? "▾" : "▸"}
            </span>
          </button>
          {branchesOpen ? (
            <div className="table-wrap" style={{ marginTop: "0.55rem" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Branch</th>
                    <th>Agent</th>
                    <th>Ahead / behind</th>
                    <th>Last commit</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleBranches.map((branch) => {
                    const stale = isBranchStale(branch.last_commit_at);
                    return (
                      <tr key={`${branch.repo_full_name}:${branch.name}`}>
                        <td className="mono">{branch.name}</td>
                        <td>
                          <AgentChip agent={branchAgent(branch)} />
                        </td>
                        <td className="mono">
                          {branch.ahead != null || branch.behind != null
                            ? `+${branch.ahead ?? 0} / -${branch.behind ?? 0}`
                            : "—"}
                        </td>
                        <td>
                          <span
                            className={stale ? "chip chip-warn" : undefined}
                          >
                            {timeAgo(branch.last_commit_at)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function PullRequestsBoard() {
  const drawer = useEntityDrawerOptional();
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [prs, setPrs] = useState<GitHubPr[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [appliedSince, setAppliedSince] = useState<string | null>(null);
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [reposOpen, setReposOpen] = useState(false);
  const [statusTab, setStatusTab] = useState<PrStateFilter>("open");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [expandedPrs, setExpandedPrs] = useState<Set<string>>(new Set());
  // Dashboard deep-links (?state= ?week= ?task_status=). `state=draft` maps to
  // the open tab + a client-side is_draft filter (the API has no draft state).
  const [draftOnly, setDraftOnly] = useState(false);
  const [weekStart, setWeekStart] = useState<string | null>(null); // YYYY-MM-DD
  const [taskStatusFilter, setTaskStatusFilter] = useState<string | null>(null);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const st = sp.get("state");
    if (st === "draft") {
      setStatusTab("open");
      setDraftOnly(true);
    } else if (st === "open" || st === "merged" || st === "closed") {
      setStatusTab(st);
    }
    const wk = sp.get("week");
    if (wk && /^\d{4}-\d{2}-\d{2}/.test(wk)) {
      setWeekStart(wk.slice(0, 10));
      if (st === "merged") setStatusTab("merged");
    }
    const ts = sp.get("task_status");
    if (ts) setTaskStatusFilter(ts);
  }, []);

  // The merged week window is applied on `github_updated_at` — the cache has no
  // merged_at column (same bucketing the dash uses).
  const weekRange = useMemo(() => {
    if (!weekStart || statusTab !== "merged") return null;
    const from = Date.parse(`${weekStart}T00:00:00Z`);
    if (Number.isNaN(from)) return null;
    return { from, to: from + 7 * 86_400_000 };
  }, [weekStart, statusTab]);

  // `statusTab` and `repoFilter` are in the dependency array ON PURPOSE — that is the
  // "new request per filter click" requirement (design §7b.3). Filtering is server-side;
  // dropping these deps would silently produce a page that never updates.
  const load = useCallback(async () => {
    setError(null);
    setReloading(true);
    try {
      const query = new URLSearchParams({ state: statusTab, repo: repoFilter });
      if (weekRange) {
        // Server default is a 30d window; widen it back to the week's start and
        // take the max page so the 7-day slice is complete.
        query.set("since", new Date(weekRange.from).toISOString());
        query.set("limit", "200");
      }
      const [prRes, wiRes] = await Promise.all([
        apiGet<PullRequestsResponse>(`/cockpit/api/pull-requests?${query}`),
        apiGet<{ items: WorkItem[] }>("/cockpit/api/work-items"),
      ]);
      setRepos(prRes.repos || []);
      setPrs(prRes.pull_requests || []);
      setHasMore(Boolean(prRes.has_more));
      setAppliedSince(prRes.filters?.since ?? null);
      setWorkItems(wiRes.items || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
      setReloading(false);
    }
  }, [statusTab, repoFilter, weekRange]);

  useEffect(() => {
    void load();
  }, [load]);

  // T####### §4.2 — a RelatedPanel "View all" lands here with ?rel=<host>:<id>:<edge>.
  const relFilter = useRelFilter("pull_requests");
  const { filterRows: relFilterRows, active: relActive } = relFilter;

  // The related set is what was asked for, not the default "open" slice — a
  // merged or closed PR on that edge must not be filtered out before it is seen.
  useEffect(() => {
    if (relActive) setStatusTab("all");
  }, [relActive]);

  const visiblePrs = useMemo(() => {
    // The reader addresses a PR by its DRAWER key, `repo#number` (relatedReader
    // `toRef`), not by `github_pull_requests.id`.
    return relFilterRows(prs, prKey).filter((pr) => {
      if (draftOnly && !pr.is_draft) return false;
      if (weekRange) {
        const t = pr.github_updated_at ? Date.parse(pr.github_updated_at) : NaN;
        if (Number.isNaN(t) || t < weekRange.from || t >= weekRange.to) return false;
      }
      // Approximation: the board only carries the bound task's status, so
      // task_status=done means "PR bound to a done task" (+ PR still open when on the open tab).
      if (taskStatusFilter && pr.task?.task_status !== taskStatusFilter) return false;
      return true;
    });
  }, [prs, draftOnly, weekRange, taskStatusFilter, relFilterRows]);

  const syncedLabel = useMemo(() => {
    const max = maxSyncedAt(repos, prs);
    return max ? timeAgo(max) : null;
  }, [repos, prs]);

  /** Repo dropdown options — public.github_repos where archived=false, grouped by project. */
  const repoOptionsByProject = useMemo(() => {
    const groups = new Map<string, GitHubRepo[]>();
    for (const repo of repos) {
      const key = repo.project_slug || "— no project —";
      const list = groups.get(key) ?? [];
      list.push(repo);
      groups.set(key, list);
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [repos]);

  /**
   * Work items for a PR — resolved through the `ops.work_item_prs` junction (§7b.5).
   *
   * This replaced a client-side `matchesRepoBranch(item, repo, head_ref)` inference that
   * guessed the work item from a branch name. That join was lossy in both directions
   * (deleted branches, fork PRs, two PRs off one branch); the junction knows the answer.
   * A PR with no binding resolves to an empty list, never a filtered-out row.
   */
  const workItemsForPr = useCallback(
    (pr: GitHubPr): WorkItem[] => {
      const boundId = pr.task?.work_item_id;
      if (!boundId) return [];
      return workItems.filter((item) => item.id === boundId);
    },
    [workItems],
  );

  const togglePr = (key: string) =>
    setExpandedPrs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  function openPr(pr: GitHubPr) {
    drawer?.openEntity("pull_requests", prKey(pr));
  }

  async function onRefresh() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("/cockpit/api/pull-requests", "POST", {
        action: "refresh",
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const showGlobalEmpty = !loading && repos.length === 0;

  return (
    <>
      <div className="panel-head">
        <div>
          <h1>Pending PRs</h1>
          <p>
            PRs newest-first, filtered server-side. Expand a row for work items on
            that repo/branch.
            {syncedLabel ? (
              <>
                {" "}
                Synced <span className="mono">{syncedLabel}</span>.
              </>
            ) : null}
            {BOUNDED_STATES.has(statusTab) && appliedSince ? (
              <>
                {" "}
                Showing updates since{" "}
                <span className="mono">{appliedSince.slice(0, 10)}</span>.
              </>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => void onRefresh()}
        >
          {busy ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <div className="type-tabs" role="tablist" aria-label="PR state">
        {PR_STATE_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={statusTab === t.id}
            className={statusTab === t.id ? "active" : undefined}
            onClick={() => {
              setStatusTab(t.id);
              setDraftOnly(false);
            }}
          >
            {t.label}
            {statusTab === t.id ? (
              <>
                {" "}
                <span className="tab-count">
                  {visiblePrs.length}
                  {hasMore ? "+" : ""}
                </span>
              </>
            ) : null}
          </button>
        ))}
      </div>

      <div className="tb-filters" style={{ marginTop: "0.6rem" }}>
        <div className="tb-fld">
          <label htmlFor="pr-repo">Repo</label>
          <select
            id="pr-repo"
            value={repoFilter}
            onChange={(e) => setRepoFilter(e.target.value)}
          >
            <option value="all">All repos ({repos.length})</option>
            {repoOptionsByProject.map(([project, group]) => (
              <optgroup key={project} label={project}>
                {group.map((repo) => (
                  <option key={repo.full_name} value={repo.full_name}>
                    {repo.full_name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        {reloading && !loading ? (
          <span className="chip chip-off" style={{ alignSelf: "flex-end" }}>
            Loading…
          </span>
        ) : null}
      </div>

      {error ? <div className="error">{error}</div> : null}

      <RelFilterBanner
        state={relFilter}
        shown={visiblePrs.length}
        noun="Pull requests"
      />

      {loading ? (
        <div className="empty">Loading…</div>
      ) : showGlobalEmpty ? (
        <div className="empty">
          No cached GitHub data yet. Click Refresh to run the first reconcile —
          the cache fills after sync completes.
        </div>
      ) : (
        <>
          {visiblePrs.length === 0 ? (
            <div className="empty">
              No pull requests match this filter
              {repoFilter === "all" ? "" : ` in ${repoFilter}`}.
            </div>
          ) : (
            <DataTable columns={PR_TABLE_COLUMNS}>
              {visiblePrs.map((pr) => {
                const key = prKey(pr);
                const open = expandedPrs.has(key);
                const prWorkItems = workItemsForPr(pr);
                const wiCount = prWorkItems.length;
                return (
                  <Fragment key={key}>
                    <tr
                      className="row-clickable"
                      onClick={() => openPr(pr)}
                    >
                      <td
                        className="td-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="btn"
                          aria-expanded={open}
                          onClick={() => togglePr(key)}
                          title={
                            wiCount
                              ? `Show ${wiCount} work item${wiCount === 1 ? "" : "s"} for this branch`
                              : "Show work items for this branch"
                          }
                        >
                          {open ? "▾" : "▸"}
                        </button>
                      </td>
                      <td>{timeAgo(pr.github_updated_at)}</td>
                      <td
                        className="mono"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <a
                          href={`https://github.com/${pr.repo_full_name}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {pr.repo_full_name}
                        </a>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <a
                          href={pr.html_url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          #{pr.number}
                        </a>
                      </td>
                      <td>
                        <NameButton onOpen={() => openPr(pr)}>
                          {pr.title}
                        </NameButton>
                        {pr.is_draft ? (
                          <>
                            {" "}
                            <span className="chip chip-off">draft</span>
                          </>
                        ) : null}
                        {pr.state !== "open" ? (
                          <>
                            {" "}
                            <span
                              className={`chip ${pr.state === "merged" ? "chip-ok" : "chip-warn"}`}
                            >
                              {pr.state}
                            </span>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <AgentChip agent={prAgent(pr)} />
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {pr.task?.task_id ? (
                          /* T####### §2 — this chip used to point at the generic
                             `/tasks` list. It now opens the actual task. */
                          <span
                            className={`chip ${taskChipClass(pr)}`}
                            title={`${pr.task.task_title ?? pr.task.task_id} (${
                              pr.task.task_status ?? "—"
                            })${pr.task.role && pr.task.role !== "primary" ? ` · ${pr.task.role}` : ""}`}
                          >
                            <EntityRef
                              table="tasks"
                              id={pr.task.task_id}
                              label={pr.task.task_status ?? "linked"}
                              noGlyph
                            />
                          </span>
                        ) : (
                          <span className="chip chip-off" title="No task bound to this PR">
                            —
                          </span>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className={`chip ${wiCount ? "chip-ok" : "chip-off"}`}
                          onClick={() => togglePr(key)}
                          style={{ cursor: "pointer", border: "none" }}
                        >
                          {wiCount}
                        </button>
                      </td>
                      <td className="mono">
                        {shortRef(pr.base_ref)}←{shortRef(pr.head_ref)}
                      </td>
                      <td className="td-actions">
                        <RowActions
                          primaryLabel="Open"
                          onPrimary={() => openPr(pr)}
                          more={[
                            {
                              label: "GitHub",
                              onClick: () => {
                                window.open(pr.html_url);
                              },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                    {open ? (
                      <tr onClick={(e) => e.stopPropagation()}>
                        <td colSpan={10}>
                          <div
                            className="card"
                            style={{ padding: 12, margin: "0.25rem 0" }}
                          >
                            <div
                              className="meta"
                              style={{ marginBottom: "0.55rem" }}
                            >
                              Work items bound to{" "}
                              <span className="mono">
                                {pr.repo_full_name}#{pr.number}
                              </span>
                              {pr.task?.task_id ? (
                                <>
                                  {" "}
                                  ·{" "}
                                  <EntityRef
                                    table="tasks"
                                    id={pr.task.task_id}
                                    label={pr.task.task_title || undefined}
                                  />
                                </>
                              ) : null}
                            </div>
                            <WorkItemsList
                              items={prWorkItems}
                              compact
                              emptyMessage="No work item bound to this PR (no ops.work_item_prs row)."
                            />
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </DataTable>
          )}

          {hasMore ? (
            <div className="meta" style={{ marginTop: "0.55rem" }}>
              Showing the first {prs.length} — more match this filter. Narrow by repo
              or state to see the rest.
            </div>
          ) : null}

          <div style={{ marginTop: "1.25rem" }}>
            <button
              type="button"
              className="btn"
              onClick={() => setReposOpen((v) => !v)}
              aria-expanded={reposOpen}
            >
              Repos &amp; branches ({repos.length})
              <span aria-hidden style={{ marginLeft: "0.35rem" }}>
                {reposOpen ? "▾" : "▸"}
              </span>
            </button>
            {reposOpen ? (
              <div className="list" style={{ marginTop: "0.75rem" }}>
                {repos.map((repo) => (
                  <RepoSection
                    key={repo.full_name}
                    repo={repo}
                    onError={(msg) => setError(msg)}
                    onArchived={(fullName) =>
                      setRepos((prev) =>
                        prev.filter((r) => r.full_name !== fullName),
                      )
                    }
                  />
                ))}
              </div>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
