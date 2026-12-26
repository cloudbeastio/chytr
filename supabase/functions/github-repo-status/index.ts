/**
 * github-repo-status — reconcile / refresh GitHub repo + PR + branch cache,
 * plus user-gated archive.
 *
 * POST { action: "reconcile", repo?: "owner/name" }
 * POST { action: "archive", repo: "owner/name" }  — requires user JWT
 *
 * Auth: valid user JWT, OR x-cron-secret / service bearer (pg_cron) for reconcile.
 * Archive ALWAYS requires a valid user JWT (never cron).
 * Deploy: --no-verify-jwt
 */

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  getInstallationToken,
  githubApiGet,
  githubApiPatch,
} from "../_shared/githubAppInstallation.ts";
import { deriveAgent } from "../_shared/githubAgentAttribution.ts";
import { mergeCommitSha, upsertPrCacheRow, type PrCacheClient } from "../_shared/prCacheUpsert.ts";
import { deployConfig } from "../_shared/integrationSecret.ts";
import { requireCronOrService } from "../_shared/cronAuth.ts";
import {
  isOAuthClientToken,
  OAUTH_CLIENT_TOKEN_REJECTED,
  userIsAdmin,
} from "../_shared/userAuth.ts";

const DEFAULT_ORG = deployConfig("GITHUB_ORG", "your-org");
/**
 * Never archive the private repo from Cockpit — hard deny. Since the DB-SoT
 * redesign (2026-07-26 repo/db-boundary plan) cb-main is the graph source
 * of truth; the private repo holds the system's code/migrations/docs, agent
 * proof-of-work, and the one-way DB→git export — still load-bearing, still
 * never archivable from the UI.
 */
const NEVER_ARCHIVE = new Set([`${DEFAULT_ORG.toLowerCase()}/the private repo`]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SOFT_BUDGET_MS = 110_000; // under the cron's 120s invoke timeout
const COMPARE_CAP_PER_REPO = 30;
const PER_PAGE = 100;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

type GhRepo = {
  full_name: string;
  name: string;
  private?: boolean;
  archived?: boolean;
  default_branch?: string;
  html_url?: string;
  owner?: { login?: string };
};

type GhPr = {
  number: number;
  title: string;
  user?: { login?: string; type?: string };
  head?: { ref?: string };
  base?: { ref?: string };
  draft?: boolean;
  state?: string;
  html_url?: string;
  updated_at?: string;
  created_at?: string;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
};

type GhBranch = {
  name: string;
  commit?: { sha?: string; commit?: { committer?: { date?: string }; author?: { date?: string } } };
};

type ProjectRow = {
  id: string;
  name: string | null;
  repo_url: string | null;
  repos: unknown;
  agent_state: Record<string, unknown> | null;
};

function slugFromWikiPath(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "").toLowerCase();
}

function projectSlugFromRow(row: ProjectRow): string | null {
  const wikiSync = row.agent_state?.wiki_sync as Record<string, unknown> | undefined;
  const path = wikiSync?.source_path;
  if (typeof path === "string" && path.trim()) {
    return slugFromWikiPath(path.trim());
  }
  return null;
}

/** Extract owner/repo from a github.com URL (null if not parseable). */
function githubFullNameFromUrl(url: string): string | null {
  const m = url.match(
    /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/|$)/i,
  );
  if (!m) return null;
  return `${m[1]}/${m[2]}`.toLowerCase();
}

/**
 * Exact repo keys for a project: repos[].name + owner/repo parsed from
 * repo_url / repos[].url. Substring matching is banned — it falsely linked
 * your-org/your-repo → the private repoknowledge-graph because the URL contained
 * your-org/your-repo
 */
function repoKeysForProject(row: ProjectRow): string[] {
  const keys = new Set<string>();
  if (row.repo_url?.trim()) {
    const n = githubFullNameFromUrl(row.repo_url.trim());
    if (n) keys.add(n);
  }
  if (Array.isArray(row.repos)) {
    for (const item of row.repos) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { url?: unknown; name?: unknown };
      if (typeof rec.name === "string" && rec.name.includes("/")) {
        keys.add(rec.name.trim().toLowerCase());
      }
      if (typeof rec.url === "string" && rec.url.trim()) {
        const n = githubFullNameFromUrl(rec.url.trim());
        if (n) keys.add(n);
      }
    }
  }
  return [...keys];
}

/** Match github full_name against projects.repo_url / projects.repos[] (exact). */
function matchProjectSlug(
  fullName: string,
  projects: ProjectRow[],
): string | null {
  const needle = fullName.toLowerCase();
  for (const p of projects) {
    if (repoKeysForProject(p).includes(needle)) {
      return projectSlugFromRow(p);
    }
  }
  return null;
}

async function loadProjects(svc: SupabaseClient): Promise<ProjectRow[]> {
  const { data, error } = await svc
    .from("projects")
    .select("id,name,repo_url,repos,agent_state");
  if (error) {
    console.error(JSON.stringify({ evt: "projects_load_failed", error: error.message }));
    return [];
  }
  return (data ?? []) as ProjectRow[];
}

async function listInstallationRepos(token: string): Promise<GhRepo[]> {
  const out: GhRepo[] = [];
  let page = 1;
  for (;;) {
    const res = await githubApiGet(
      `/installation/repositories?per_page=${PER_PAGE}&page=${page}`,
      token,
    );
    if (!res.ok) {
      throw new Error(`github_list_repos_${res.status}:${res.text.slice(0, 300)}`);
    }
    const body = res.json as { repositories?: GhRepo[] };
    const batch = body.repositories ?? [];
    out.push(...batch);
    if (batch.length < PER_PAGE) break;
    page++;
  }
  return out;
}

async function listOpenPulls(
  token: string,
  owner: string,
  name: string,
): Promise<GhPr[]> {
  const out: GhPr[] = [];
  let page = 1;
  for (;;) {
    const res = await githubApiGet(
      `/repos/${owner}/${name}/pulls?state=open&per_page=${PER_PAGE}&page=${page}`,
      token,
    );
    if (!res.ok) {
      throw new Error(`github_list_pulls_${res.status}:${owner}/${name}:${res.text.slice(0, 200)}`);
    }
    const batch = (res.json as GhPr[]) ?? [];
    out.push(...batch);
    if (batch.length < PER_PAGE) break;
    page++;
  }
  return out;
}

/** Recent closed/merged pulls — powers Closed/Merged filters on Pending PRs. */
const CLOSED_PULL_PAGES = 2;

async function listRecentClosedPulls(
  token: string,
  owner: string,
  name: string,
): Promise<GhPr[]> {
  const out: GhPr[] = [];
  for (let page = 1; page <= CLOSED_PULL_PAGES; page++) {
    const res = await githubApiGet(
      `/repos/${owner}/${name}/pulls?state=closed&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`,
      token,
    );
    if (!res.ok) {
      throw new Error(
        `github_list_closed_pulls_${res.status}:${owner}/${name}:${res.text.slice(0, 200)}`,
      );
    }
    const batch = (res.json as GhPr[]) ?? [];
    out.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return out;
}

function prCacheRow(
  repoFullName: string,
  pr: GhPr,
  state: "open" | "closed" | "merged",
  syncedAt: string,
) {
  const authorLogin = pr.user?.login ?? null;
  const authorIsBot = pr.user?.type === "Bot";
  const headRef = pr.head?.ref ?? "";
  return {
    repo_full_name: repoFullName,
    number: pr.number,
    title: pr.title ?? "",
    author_login: authorLogin,
    author_is_bot: authorIsBot,
    head_ref: headRef,
    base_ref: pr.base?.ref ?? "main",
    is_draft: pr.draft === true,
    state,
    agent: deriveAgent(headRef, authorLogin, authorIsBot),
    html_url: pr.html_url ?? `https://github.com/${repoFullName}/pull/${pr.number}`,
    github_updated_at: pr.updated_at ? new Date(pr.updated_at).toISOString() : null,
    created_at: pr.created_at ? new Date(pr.created_at).toISOString() : null,
    merged_at: pr.merged_at ? new Date(pr.merged_at).toISOString() : null,
    // T####### B6: carried to the task's PR-gate facts by a DB trigger.
    merge_commit_sha: mergeCommitSha(state, pr),
    synced_at: syncedAt,
  };
}

async function listBranches(
  token: string,
  owner: string,
  name: string,
): Promise<GhBranch[]> {
  const out: GhBranch[] = [];
  let page = 1;
  for (;;) {
    const res = await githubApiGet(
      `/repos/${owner}/${name}/branches?per_page=${PER_PAGE}&page=${page}`,
      token,
    );
    if (!res.ok) {
      throw new Error(
        `github_list_branches_${res.status}:${owner}/${name}:${res.text.slice(0, 200)}`,
      );
    }
    const batch = (res.json as GhBranch[]) ?? [];
    out.push(...batch);
    if (batch.length < PER_PAGE) break;
    page++;
  }
  return out;
}

async function compareBranch(
  token: string,
  owner: string,
  name: string,
  defaultBranch: string,
  branch: string,
): Promise<{ ahead: number | null; behind: number | null; last_commit_at: string | null }> {
  try {
    const res = await githubApiGet(
      `/repos/${owner}/${name}/compare/${encodeURIComponent(defaultBranch)}...${encodeURIComponent(branch)}`,
      token,
    );
    if (!res.ok) {
      return { ahead: null, behind: null, last_commit_at: null };
    }
    const body = res.json as {
      ahead_by?: number;
      behind_by?: number;
      commits?: Array<{ commit?: { committer?: { date?: string }; author?: { date?: string } } }>;
    };
    const last = body.commits?.length
      ? body.commits[body.commits.length - 1]
      : undefined;
    const date =
      last?.commit?.committer?.date ?? last?.commit?.author?.date ?? null;
    return {
      ahead: typeof body.ahead_by === "number" ? body.ahead_by : null,
      behind: typeof body.behind_by === "number" ? body.behind_by : null,
      last_commit_at: date ? new Date(date).toISOString() : null,
    };
  } catch {
    return { ahead: null, behind: null, last_commit_at: null };
  }
}

function budgetExceeded(started: number): boolean {
  return Date.now() - started >= SOFT_BUDGET_MS;
}

async function upsertRepoRow(
  svc: SupabaseClient,
  repo: GhRepo,
  projectSlug: string | null,
): Promise<void> {
  const owner = repo.owner?.login ?? repo.full_name.split("/")[0] ?? "";
  const row = {
    full_name: repo.full_name,
    owner,
    name: repo.name,
    private: repo.private ?? true,
    archived: repo.archived ?? false,
    default_branch: repo.default_branch ?? "main",
    project_slug: projectSlug,
    html_url: repo.html_url ?? `https://github.com/${repo.full_name}`,
    synced_at: new Date().toISOString(),
  };
  const { error } = await svc.from("github_repos").upsert(row, { onConflict: "full_name" });
  if (error) throw new Error(`upsert_repo:${error.message}`);
}

async function reconcileOneRepo(
  svc: SupabaseClient,
  token: string,
  repo: GhRepo,
  projects: ProjectRow[],
  started: number,
  counts: { prs: number; branches: number },
): Promise<"ok" | "budget"> {
  const [owner, name] = repo.full_name.split("/");
  if (!owner || !name) return "ok";

  const projectSlug = matchProjectSlug(repo.full_name, projects);
  await upsertRepoRow(svc, repo, projectSlug);

  if (budgetExceeded(started)) return "budget";

  // Open + recent closed/merged PRs (Closed/Merged filters on Pending PRs)
  const pulls = await listOpenPulls(token, owner, name);
  const openNumbers = new Set<number>();
  const nowIso = new Date().toISOString();
  for (const pr of pulls) {
    openNumbers.add(pr.number);
    const { error } = await upsertPrCacheRow(
      svc as unknown as PrCacheClient,
      prCacheRow(repo.full_name, pr, "open", nowIso),
    );
    if (error) throw new Error(`upsert_pr:${error.message}`);
    counts.prs++;
  }

  if (budgetExceeded(started)) return "budget";

  const closedPulls = await listRecentClosedPulls(token, owner, name);
  const closedOrMergedNumbers = new Set<number>();
  for (const pr of closedPulls) {
    closedOrMergedNumbers.add(pr.number);
    const state = pr.merged_at ? "merged" : "closed";
    const { error } = await upsertPrCacheRow(
      svc as unknown as PrCacheClient,
      prCacheRow(repo.full_name, pr, state, nowIso),
    );
    if (error) throw new Error(`upsert_closed_pr:${error.message}`);
    counts.prs++;
  }

  // Mark cached open PRs not in open list as closed (merged if seen above)
  const { data: cachedOpen, error: cachedErr } = await svc
    .from("github_pull_requests")
    .select("number")
    .eq("repo_full_name", repo.full_name)
    .eq("state", "open");
  if (cachedErr) throw new Error(`list_cached_prs:${cachedErr.message}`);
  for (const row of cachedOpen ?? []) {
    if (openNumbers.has(row.number as number)) continue;
    if (closedOrMergedNumbers.has(row.number as number)) continue; // already upserted
    const { error } = await svc
      .from("github_pull_requests")
      .update({ state: "closed", synced_at: nowIso })
      .eq("repo_full_name", repo.full_name)
      .eq("number", row.number);
    if (error) throw new Error(`close_pr:${error.message}`);
  }

  if (budgetExceeded(started)) return "budget";

  // Branches
  const branches = await listBranches(token, owner, name);
  const liveNames = new Set(branches.map((b) => b.name));
  const defaultBranch = repo.default_branch ?? "main";
  let compares = 0;

  for (const b of branches) {
    if (budgetExceeded(started)) return "budget";
    let ahead: number | null = null;
    let behind: number | null = null;
    let lastCommitAt: string | null =
      b.commit?.commit?.committer?.date ??
      b.commit?.commit?.author?.date ??
      null;
    if (lastCommitAt) lastCommitAt = new Date(lastCommitAt).toISOString();

    if (b.name !== defaultBranch && compares < COMPARE_CAP_PER_REPO) {
      compares++;
      const cmp = await compareBranch(token, owner, name, defaultBranch, b.name);
      ahead = cmp.ahead;
      behind = cmp.behind;
      if (cmp.last_commit_at) lastCommitAt = cmp.last_commit_at;
    }

    const row = {
      repo_full_name: repo.full_name,
      name: b.name,
      is_default: b.name === defaultBranch,
      ahead,
      behind,
      last_commit_at: lastCommitAt,
      agent: deriveAgent(b.name),
      synced_at: nowIso,
    };
    const { error } = await svc.from("github_branches").upsert(row, {
      onConflict: "repo_full_name,name",
    });
    if (error) throw new Error(`upsert_branch:${error.message}`);
    counts.branches++;
  }

  // Delete cached branches that no longer exist
  const { data: cachedBranches, error: cbErr } = await svc
    .from("github_branches")
    .select("name")
    .eq("repo_full_name", repo.full_name);
  if (cbErr) throw new Error(`list_cached_branches:${cbErr.message}`);
  for (const row of cachedBranches ?? []) {
    if (!liveNames.has(row.name as string)) {
      const { error } = await svc
        .from("github_branches")
        .delete()
        .eq("repo_full_name", repo.full_name)
        .eq("name", row.name);
      if (error) throw new Error(`delete_branch:${error.message}`);
    }
  }

  return "ok";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ??
    Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";

  if (!SUPABASE_URL || !SERVICE_ROLE) {
    return json({ error: "missing_env" }, 500);
  }

  let body: { action?: string; repo?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const action = (body.action ?? "").trim();
  if (action !== "reconcile" && action !== "archive") {
    return json({ error: "unsupported_action" }, 400);
  }

  // Auth: reconcile allows cron (no header) OR valid user JWT.
  // Archive ALWAYS requires a valid user JWT — never cron / unauthenticated.
  const authHeader = req.headers.get("authorization");
  let actorUserId: string | null = null;
  if (authHeader) {
    const userToken = authHeader.replace(/^bearer\s+/i, "").trim();
    if (!userToken) return json({ error: "unauthorized" }, 401);
    if (!ANON_KEY) return json({ error: "missing_anon_key" }, 500);
    const anon = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userErr } = await anon.auth.getUser(userToken);
    if (userErr || !userData?.user?.id) {
      return json({ error: "unauthorized" }, 401);
    }
    // H8: OAuth-client (MCP connector) tokens are valid user JWTs but must not
    // be honoured as a first-party Cockpit session — see ../_shared/userAuth.ts.
    if (isOAuthClientToken(userToken)) return json(OAUTH_CLIENT_TOKEN_REJECTED, 403);
    actorUserId = userData.user.id;
  } else if (action === "archive") {
    return json({ error: "unauthorized_archive_requires_user" }, 401);
  } else {
    // Security review 2026-11-18: header-less reconcile is the pg_cron path. It must
    // now prove itself with x-cron-secret (sent by util.invoke_edge_function) — an
    // anonymous caller no longer gets a free GitHub-API-spending reconcile.
    const cronAuth = await requireCronOrService(req);
    if (!cronAuth.ok) return cronAuth.res;
  }

  // ---- archive (user-gated write) -----------------------------------------
  if (action === "archive") {
    const full = (body.repo ?? "").trim();
    const [owner, name] = full.split("/");
    if (!owner || !name || full.includes("..")) {
      return json({ error: "invalid_repo_full_name" }, 400);
    }
    const org = deployConfig("GITHUB_ORG", DEFAULT_ORG).toLowerCase();
    if (owner.toLowerCase() !== org) {
      return json({ error: `archive_org_denied:${owner}` }, 403);
    }
    const fullLower = `${owner}/${name}`.toLowerCase();
    if (NEVER_ARCHIVE.has(fullLower)) {
      return json({ error: `archive_denied_protected_repo:${full}` }, 403);
    }

    // Archive uses the GitHub App installation token (org-wide), so a merely
    // valid user JWT is not enough — require a workspace owner/admin. Fail closed.
    const authzSvc = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    if (!actorUserId || !(await userIsAdmin(authzSvc, actorUserId))) {
      return json({ error: "admin_required" }, 403);
    }

    try {
      const { token } = await getInstallationToken();
      const patch = await githubApiPatch(`/repos/${owner}/${name}`, token, {
        archived: true,
      });
      if (!patch.ok) {
        // 403 usually = App missing Administration: Read & write — surface clearly.
        const hint = patch.status === 403
          ? ` Grant the GitHub App Administration: Read & write on ${DEFAULT_ORG}, then Accept.`
          : "";
        return json(
          {
            error: `github_archive_${patch.status}:${patch.text.slice(0, 200)}${hint}`,
            needs_administration_permission: patch.status === 403,
          },
          patch.status === 403 ? 403 : 502,
        );
      }

      const svc = createClient(SUPABASE_URL, SERVICE_ROLE, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const now = new Date().toISOString();
      const { error: upErr } = await svc
        .from("github_repos")
        .update({ archived: true, synced_at: now })
        .eq("full_name", `${owner}/${name}`);
      if (upErr) throw new Error(`cache_archive:${upErr.message}`);

      // Drop open-PR / branch cache rows — archived repos leave the dash.
      await svc.from("github_pull_requests").delete().eq("repo_full_name", `${owner}/${name}`);
      await svc.from("github_branches").delete().eq("repo_full_name", `${owner}/${name}`);

      console.log(JSON.stringify({
        evt: "github_repo_archived",
        repo: `${owner}/${name}`,
        actor: actorUserId,
      }));
      return json({
        ok: true,
        action: "archive",
        repo: `${owner}/${name}`,
        archived: true,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ evt: "github_archive_failed", error: msg }));
      return json({ error: msg }, 500);
    }
  }

  // ---- reconcile ----------------------------------------------------------
  const started = Date.now();
  const counts = { repos: 0, prs: 0, branches: 0 };
  let partial = false;

  try {
    const { token } = await getInstallationToken();
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const projects = await loadProjects(svc);

    let repos: GhRepo[];
    if (body.repo?.trim()) {
      const full = body.repo.trim();
      const [owner, name] = full.split("/");
      if (!owner || !name) {
        return json({ error: "invalid_repo_full_name" }, 400);
      }
      const res = await githubApiGet(`/repos/${owner}/${name}`, token);
      if (!res.ok) {
        return json({ error: `github_get_repo_${res.status}:${res.text.slice(0, 200)}` }, 502);
      }
      repos = [res.json as GhRepo];
    } else {
      repos = await listInstallationRepos(token);
      // Mark cached repos missing from installation as archived
      const live = new Set(repos.map((r) => r.full_name));
      const { data: cachedRepos, error: crErr } = await svc
        .from("github_repos")
        .select("full_name, synced_at");
      if (crErr) throw new Error(`list_cached_repos:${crErr.message}`);
      const syncedAt = new Map<string, number>();
      for (const row of cachedRepos ?? []) {
        const fn = row.full_name as string;
        syncedAt.set(fn, row.synced_at ? new Date(row.synced_at as string).getTime() : 0);
        if (!live.has(fn)) {
          const { error } = await svc
            .from("github_repos")
            .update({ archived: true, synced_at: new Date().toISOString() })
            .eq("full_name", fn);
          if (error) throw new Error(`archive_repo:${error.message}`);
        }
      }
      // Resume-friendly: least-recently-synced first (unseen repos = 0 = first),
      // so a budget-capped run advances the frontier and repeated runs / the
      // hourly cron converge to a full sync and keep it fresh.
      repos.sort(
        (a, b) => (syncedAt.get(a.full_name) ?? 0) - (syncedAt.get(b.full_name) ?? 0),
      );
    }

    const skipped: Array<{ repo: string; error: string }> = [];
    for (const repo of repos) {
      if (budgetExceeded(started)) {
        partial = true;
        break;
      }
      try {
        const result = await reconcileOneRepo(svc, token, repo, projects, started, counts);
        counts.repos++;
        if (result === "budget") {
          partial = true;
          break;
        }
      } catch (repoErr) {
        // One repo's failure (e.g. 403 missing permission, transient) must not
        // blank the whole inventory — record + continue. The repo row itself is
        // already upserted inside reconcileOneRepo before any PR/branch call.
        const msg = repoErr instanceof Error ? repoErr.message : String(repoErr);
        skipped.push({ repo: repo.full_name, error: msg.slice(0, 200) });
        console.error(JSON.stringify({ evt: "github_repo_skipped", repo: repo.full_name, error: msg }));
      }
    }

    const duration_ms = Date.now() - started;
    return json({
      ok: true,
      repos: counts.repos,
      prs: counts.prs,
      branches: counts.branches,
      duration_ms,
      ...(partial ? { partial: true } : {}),
      ...(skipped.length ? { skipped } : {}),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(JSON.stringify({ evt: "github_repo_status_error", error: msg }));
    return json({ error: msg, duration_ms: Date.now() - started }, 500);
  }
});
