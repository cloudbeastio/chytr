import { NextResponse } from "next/server";
import { listTasks } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  applyPullRequestFilters,
  parsePullRequestFilters,
  splitPage,
} from "@/lib/pullRequestFilters";

type GitHubRepoRow = {
  full_name: string;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  default_branch: string;
  project_slug: string | null;
  html_url: string;
  synced_at: string | null;
};

type CheckInTask = {
  id: string;
  title: string;
  status: string;
};

type GitHubPrRow = {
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
};

type GitHubBranchRow = {
  repo_full_name: string;
  name: string;
  is_default: boolean;
  ahead: number | null;
  behind: number | null;
  last_commit_at: string | null;
  agent: string | null;
  synced_at: string | null;
};

type ActiveWorkSessionRow = {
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

/** One task↔PR binding from `public.task_prs_list` (design §7b.5). */
type TaskPrRow = {
  task_id: string | null;
  task_status: string | null;
  task_title: string | null;
  work_item_id: string | null;
  repo_full_name: string;
  pr_number: number;
  pr_url: string;
  role: string | null;
  head_branch: string | null;
};

/** The bound task shown on a PR card. Null throughout when a PR has no junction row. */
type PrTask = {
  task_id: string | null;
  task_title: string | null;
  task_status: string | null;
  work_item_id: string | null;
  role: string | null;
};

type GitHubPrWithSession = GitHubPrRow & {
  session?: WorkSession;
  task?: PrTask | null;
};
type GitHubBranchWithSession = GitHubBranchRow & { session?: WorkSession };

const REPO_SELECT =
  "full_name,owner,name,private,archived,default_branch,project_slug,html_url,synced_at";
const PR_SELECT =
  "repo_full_name,number,title,author_login,author_is_bot,head_ref,base_ref,is_draft,state,agent,html_url,github_updated_at,synced_at";
const BRANCH_SELECT =
  "repo_full_name,name,is_default,ahead,behind,last_commit_at,agent,synced_at";

/**
 * GET /cockpit/api/pull-requests — cached GitHub PR/branch snapshot.
 *
 * Query params (design §7b.3). Every filter click re-requests; nothing is sliced client-side.
 *   state — open | ready | merged | closed | all   (default open; unknown → 400)
 *   repo  — a github_repos.full_name, or `all`      (default all; unknown → 400)
 *   since — ISO date, filters github_updated_at     (default 30d for merged/closed/all)
 *   limit — 1..200                                  (default 100, hard cap 200)
 *
 * Reads a cache `github-repo-status` already populates — this route makes zero GitHub calls.
 */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const parsed = parsePullRequestFilters(new URL(request.url).searchParams);
  if (!parsed.ok) return jsonErr(parsed.error, 400);
  const filters = parsed.filters;
  const { repo: repoParam, limit } = filters;

  try {
    // Repos are page chrome — fetched INDEPENDENTLY of `state`. Re-filtering them by PR
    // state would empty the repo dropdown the moment the operator picks `merged` (§7b.3).
    const { data: repos, error: reposErr } = await auth.sb
      .from("github_repos")
      .select(REPO_SELECT)
      .eq("archived", false)
      .order("full_name");
    if (reposErr) throw new Error(reposErr.message);

    const repoRows = (repos ?? []) as GitHubRepoRow[];

    // Validate `repo` against the cached list — never filter on an unchecked value.
    if (repoParam !== "all" && !repoRows.some((r) => r.full_name === repoParam)) {
      return jsonErr(`unknown repo "${repoParam}"`, 400);
    }

    const { data: prs, error: prsErr } = await applyPullRequestFilters(
      auth.sb.from("github_pull_requests").select(PR_SELECT),
      filters,
    )
      .order("github_updated_at", { ascending: false })
      .limit(limit + 1); // +1 row → has_more without a second count query
    if (prsErr) throw new Error(prsErr.message);

    const { page: pagePrs, hasMore } = splitPage((prs ?? []) as GitHubPrRow[], limit);

    const { data: branches, error: branchesErr } = await auth.sb
      .from("github_branches")
      .select(BRANCH_SELECT)
      .eq("is_default", false)
      .order("last_commit_at", { ascending: false, nullsFirst: false });
    if (branchesErr) throw new Error(branchesErr.message);

    // Per-repo OPEN count for the repo section chip. Deliberately independent of `state`
    // so the chip keeps meaning "open PRs" no matter which filter is showing.
    const openPrCountByRepo = new Map<string, number>();
    {
      const { data: openRows, error: openErr } = await auth.sb
        .from("github_pull_requests")
        .select("repo_full_name")
        .eq("state", "open");
      if (openErr) throw new Error(openErr.message);
      for (const row of (openRows ?? []) as Array<{ repo_full_name: string }>) {
        openPrCountByRepo.set(
          row.repo_full_name,
          (openPrCountByRepo.get(row.repo_full_name) ?? 0) + 1,
        );
      }
    }

    const branchesByRepo = new Map<string, GitHubBranchRow[]>();
    for (const branch of (branches ?? []) as GitHubBranchRow[]) {
      const list = branchesByRepo.get(branch.repo_full_name) ?? [];
      list.push(branch);
      branchesByRepo.set(branch.repo_full_name, list);
    }

    let sessionsSupported = false;
    // Keyed by "repo\nbranch" for multi-repo child rows; branch-only fallback for
    // legacy rows whose repo is unknown (repo_full_name null).
    const sessionByRepoBranch = new Map<string, WorkSession>();
    const sessionByBranchOnly = new Map<string, WorkSession>();
    const repoBranchKey = (repo: string, branch: string) => `${repo}\n${branch}`;
    try {
      const { data: sessions, error: sessionsErr } = await auth.sb.rpc(
        "active_work_sessions",
      );
      if (!sessionsErr && sessions?.length) {
        sessionsSupported = true;
        for (const row of sessions as ActiveWorkSessionRow[]) {
          if (!row.branch) continue;
          const session: WorkSession = {
            work_item_id: row.work_item_id,
            repo_full_name: row.repo_full_name,
            branch: row.branch,
            session_url: row.session_url,
            session_kind: row.session_kind,
            agent_id: row.agent_id,
            kind: row.kind,
            ref: row.ref,
            status: row.status,
            last_heartbeat_at: row.last_heartbeat_at,
            lease_ttl_minutes: row.lease_ttl_minutes,
          };
          if (row.repo_full_name) {
            sessionByRepoBranch.set(repoBranchKey(row.repo_full_name, row.branch), session);
          } else if (!sessionByBranchOnly.has(row.branch)) {
            sessionByBranchOnly.set(row.branch, session);
          }
        }
      }
    } catch {
      // RPC may not exist yet — omit sessions, never fail the page
    }

    const attachSession = <T extends { session?: WorkSession }>(
      row: T,
      repoFullName: string,
      branch: string,
    ): T => {
      const session =
        sessionByRepoBranch.get(repoBranchKey(repoFullName, branch)) ??
        sessionByBranchOnly.get(branch);
      return session ? { ...row, session } : row;
    };

    // Open repo-check-in tasks (Part C) — keyed by repo full_name for the Check-in chip.
    const checkInByRepo = new Map<string, CheckInTask>();
    const openStatuses = new Set(["backlog", "todo", "doing", "qa", "review", "stuck"]);
    try {
      const openTasks = (await listTasks(auth.sb, { limit: 500 })).filter((t) =>
        openStatuses.has(t.status),
      );
      for (const t of openTasks) {
        if (!/^repo-check-in:\s*/i.test(t.title)) continue;
        const repoName = t.title.replace(/^repo-check-in:\s*/i, "").trim();
        if (repoName && !checkInByRepo.has(repoName)) {
          checkInByRepo.set(repoName, {
            id: t.id,
            title: t.title,
            status: t.status,
          });
        }
      }
      // Also resolve via task_links (github_repo) for titles that drift.
      const { data: linkRows } = await auth.sb
        .from("task_links")
        .select("task_id,link_id")
        .eq("link_type", "github_repo");
      if (linkRows?.length) {
        const byId = new Map(openTasks.map((t) => [t.id, t]));
        for (const r of linkRows) {
          const repoName = r.link_id as string;
          if (!repoName || checkInByRepo.has(repoName)) continue;
          const t = byId.get(r.task_id as string);
          if (t) {
            checkInByRepo.set(repoName, {
              id: t.id,
              title: t.title,
              status: t.status,
            });
          }
        }
      }
    } catch {
      // tasks/task_links may be unavailable — omit check-in state, never fail the page
    }

    const grouped = repoRows.map((repo) => ({
      ...repo,
      check_in_task: checkInByRepo.get(repo.full_name) ?? null,
      open_pr_count: openPrCountByRepo.get(repo.full_name) ?? 0,
      branches: (branchesByRepo.get(repo.full_name) ?? []).map((branch) =>
        attachSession(branch as GitHubBranchWithSession, repo.full_name, branch.name),
      ),
    }));

    // Task↔PR junction (§7b.5). Read through public.task_prs_list — a SECURITY DEFINER
    // RPC mirroring active_work_sessions, because public.task_prs_v is security_invoker
    // over a service_role-only ops table and raises "permission denied" for this caller.
    // Owner-scoped, since a definer function bypasses the owner RLS on tasks/work_items.
    //
    // The junction REPLACES the old client-side (repo, head_ref) branch inference: that
    // guessed the task from a branch name, this knows it. A PR with NO binding is normal
    // (620 of ~708 cached PRs predate the junction) and renders with task null — the page
    // must never require one, so a failure here degrades instead of throwing.
    const taskByPr = new Map<string, PrTask>();
    let junctionSupported = false;
    try {
      const { data: bindings, error: bindingsErr } = await auth.sb.rpc("task_prs_list", {
        p_owner_user_id: auth.user.id,
      });
      if (!bindingsErr) {
        junctionSupported = true;
        for (const row of (bindings ?? []) as TaskPrRow[]) {
          const key = `${row.repo_full_name}#${row.pr_number}`;
          // A work unit can bind many PRs, AND two work units may bind the same PR — 6 do
          // today, each with two role='primary' rows. First-wins is safe only because the
          // RPC returns a deterministic order (primary, then most-recent binding, then
          // work_item_id); without it the same PR could show a different task on refresh.
          if (taskByPr.has(key)) continue;
          taskByPr.set(key, {
            task_id: row.task_id,
            task_title: row.task_title,
            task_status: row.task_status,
            work_item_id: row.work_item_id,
            role: row.role,
          });
        }
      }
    } catch {
      // RPC may not be deployed yet — omit bindings, never fail the page.
    }

    const pullRequests = pagePrs.map((pr) => {
      const withSession = attachSession(
        pr as GitHubPrWithSession,
        pr.repo_full_name,
        pr.head_ref,
      );
      return { ...withSession, task: taskByPr.get(`${pr.repo_full_name}#${pr.number}`) ?? null };
    });

    return jsonOk({
      ok: true,
      filters,
      pull_requests: pullRequests,
      has_more: hasMore,
      repos: grouped,
      sessions_supported: sessionsSupported,
      junction_supported: junctionSupported,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

/**
 * POST /cockpit/api/pull-requests
 *   { action: "refresh", repo?: "owner/name" }  → reconcile
 *   { action: "archive", repo: "owner/name" }   → archive on GitHub + drop from cache
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<{ action?: string; repo?: string }>(request);
  const action = body?.action;
  if (action !== "refresh" && action !== "archive") {
    return jsonErr("invalid action", 400);
  }
  if (action === "archive" && !body?.repo?.trim()) {
    return jsonErr("repo required for archive", 400);
  }

  const {
    data: { session },
  } = await auth.sb.auth.getSession();
  const token = session?.access_token;
  if (!token) return jsonErr("no session", 401);

  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  if (!base) return jsonErr("NEXT_PUBLIC_SUPABASE_URL missing", 500);

  const edgeAction = action === "archive" ? "archive" : "reconcile";
  const timeoutMs = action === "archive" ? 30_000 : 60_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/functions/v1/github-repo-status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        apikey: anon,
      },
      body: JSON.stringify({ action: edgeAction, repo: body?.repo }),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }
    if (!res.ok) {
      const msg =
        typeof parsed === "object" && parsed && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : text.slice(0, 200);
      return jsonErr(`github-repo-status ${res.status}: ${msg}`, res.status);
    }
    return NextResponse.json(parsed, { status: 200 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(
      msg.includes("abort")
        ? `${action} timed out`
        : msg,
      500,
    );
  } finally {
    clearTimeout(timer);
  }
}
