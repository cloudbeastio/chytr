import { createTask, listTasks } from "@/lib/cbmain";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { OWNER_USER_ID, type Task } from "@/lib/types";

const OPEN = new Set(["backlog", "todo", "doing", "qa", "review", "stuck"]);

function checkInTitle(repoFullName: string): string {
  return `repo-check-in: ${repoFullName}`;
}

function normalizeRepo(raw: string): string | null {
  const s = raw
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/, "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s)) return null;
  return s;
}

function asCheckInTask(t: Task) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    description: t.description,
    domain: t.domain,
    created_at: t.created_at,
  };
}

/**
 * POST /cockpit/api/pull-requests/check-in
 * Queue an idempotent Cockpit task for `/repo-check-in <owner/repo>` (Part C).
 * Body: { repo: "owner/name" }
 *
 * Idempotency: if an open task already exists for that repo (title match or
 * task_links github_repo), return it without creating another.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<{ repo?: string }>(request);
  const repo = body?.repo ? normalizeRepo(body.repo) : null;
  if (!repo) return jsonErr("repo required (owner/name)", 400);

  try {
    const { data: ghRepo, error: ghErr } = await auth.sb
      .from("github_repos")
      .select("full_name,html_url,project_slug")
      .eq("full_name", repo)
      .maybeSingle();
    if (ghErr) throw new Error(ghErr.message);
    if (!ghRepo) {
      return jsonErr(`unknown repo: ${repo} (not in github_repos cache)`, 404);
    }

    const title = checkInTitle(repo);

    // Idempotency via task_list (SECURITY DEFINER — same path Cockpit Tasks uses).
    const openTasks = (await listTasks(auth.sb, { limit: 500 })).filter((t) =>
      OPEN.has(t.status),
    );
    const byTitle = openTasks.find((t) => t.title === title);
    if (byTitle) {
      return jsonOk({
        ok: true,
        created: false,
        reason: "already_open",
        task: asCheckInTask(byTitle),
      });
    }

    // Secondary: task_links github_repo → full_name (covers title drift).
    const { data: linkRows, error: linkErr } = await auth.sb
      .from("task_links")
      .select("task_id")
      .eq("link_type", "github_repo")
      .eq("link_id", repo);
    if (!linkErr && linkRows?.length) {
      const linkedIds = new Set(linkRows.map((r) => r.task_id as string));
      const byLink = openTasks.find((t) => linkedIds.has(t.id));
      if (byLink) {
        return jsonOk({
          ok: true,
          created: false,
          reason: "already_open",
          task: asCheckInTask(byLink),
        });
      }
    }

    const projectNote = ghRepo.project_slug
      ? `Wiki project slug (if known): \`${ghRepo.project_slug}\`.`
      : "No wiki project linked yet — `/repo-check-in` will register/extend one.";

    const description = [
      `Run \`/repo-check-in ${repo}\`.`,
      "",
      `Repo: ${ghRepo.html_url}`,
      projectNote,
      "",
      "Pipeline: register-repo-project → onboard → architect scope → queue disabled ops job → handoff (a person creates and binds the Automation).",
    ].join("\n");

    const task = await createTask(auth.sb, {
      title,
      description,
      assigneeType: "user",
      assigneeId: auth.user.id || OWNER_USER_ID,
      domain: "CB",
      humanApprovalToClose: false,
      priority: 3,
      links: [{ link_type: "github_repo", link_id: repo }],
    });

    return jsonOk(
      { ok: true, created: true, reason: "created", task: asCheckInTask(task) },
      { status: 201 },
    );
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
