/**
 * Done tasks still tied to an open (not merged/closed) PR.
 * Same class as task_pr_coherence_v `done_pr_open` — bindings via
 * task_prs_list + github_pull_requests.state = 'open'.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DashCountItems } from "@/lib/cockpitDash";

export type DashDoneOpenPrRow = {
  id: string;
  title: string;
  domain: string | null;
  completed_at: string | null;
  project_id: string | null;
  project_name: string | null;
  pr_url: string | null;
  pr_number: number | null;
  repo_full_name: string | null;
  is_draft: boolean | null;
};

type Binding = {
  task_id: string | null;
  task_status: string | null;
  task_title: string | null;
  repo_full_name: string;
  pr_number: number;
  pr_url: string | null;
};

type PrRow = {
  repo_full_name: string;
  number: number;
  state: string;
  is_draft: boolean | null;
  html_url: string | null;
};

function prKey(repo: string, n: number): string {
  return `${repo}#${n}`;
}

export async function loadDoneTasksOpenPrs(
  sb: SupabaseClient,
  opts: {
    ownerUserId: string;
    domain?: string | null;
    limit?: number;
  },
): Promise<DashCountItems<DashDoneOpenPrRow>> {
  const limit = opts.limit ?? 8;
  const domain =
    opts.domain && opts.domain !== "all" ? opts.domain : null;

  const { data: bindings, error: bindErr } = await sb.rpc("task_prs_list", {
    p_owner_user_id: opts.ownerUserId,
  });
  if (bindErr) throw new Error(bindErr.message || "task_prs_list failed");

  const doneBindings = ((bindings ?? []) as Binding[]).filter(
    (b) => b.task_id && b.task_status === "done",
  );
  if (!doneBindings.length) return { count: 0, items: [] };

  const repos = [...new Set(doneBindings.map((b) => b.repo_full_name))];
  const { data: prRows, error: prErr } = await sb
    .from("github_pull_requests")
    .select("repo_full_name, number, state, is_draft, html_url")
    .eq("state", "open")
    .in("repo_full_name", repos);
  if (prErr) throw new Error(prErr.message || "github_pull_requests failed");

  const openMap = new Map<string, PrRow>();
  for (const p of (prRows ?? []) as PrRow[]) {
    openMap.set(prKey(p.repo_full_name, p.number), p);
  }

  /** One row per task; prefer non-draft + primary-ish (list already ordered). */
  const byTask = new Map<
    string,
    { title: string; binding: Binding; pr: PrRow }
  >();
  for (const b of doneBindings) {
    const tid = b.task_id as string;
    const pr = openMap.get(prKey(b.repo_full_name, b.pr_number));
    if (!pr) continue;
    if (!byTask.has(tid)) {
      byTask.set(tid, { title: b.task_title || "(untitled)", binding: b, pr });
    }
  }

  const taskIds = [...byTask.keys()];
  if (!taskIds.length) return { count: 0, items: [] };

  const { data: tasks, error: taskErr } = await sb
    .from("tasks")
    .select("id, domain, completed_at, project_id, title")
    .in("id", taskIds);
  if (taskErr) throw new Error(taskErr.message || "tasks lookup failed");

  const projectIds = [
    ...new Set(
      (tasks ?? [])
        .map((t) => t.project_id as string | null)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const projectName = new Map<string, string>();
  if (projectIds.length) {
    const { data: projects } = await sb
      .from("projects")
      .select("id, name")
      .in("id", projectIds);
    for (const p of projects ?? []) {
      projectName.set(p.id as string, String(p.name ?? ""));
    }
  }

  const rows: DashDoneOpenPrRow[] = [];
  for (const t of tasks ?? []) {
    const id = t.id as string;
    if (domain && t.domain !== domain) continue;
    const hit = byTask.get(id);
    if (!hit) continue;
    rows.push({
      id,
      title: String(t.title || hit.title),
      domain: (t.domain as string | null) ?? null,
      completed_at: (t.completed_at as string | null) ?? null,
      project_id: (t.project_id as string | null) ?? null,
      project_name: t.project_id
        ? projectName.get(t.project_id as string) ?? null
        : null,
      pr_url: hit.binding.pr_url || hit.pr.html_url || null,
      pr_number: hit.binding.pr_number,
      repo_full_name: hit.binding.repo_full_name,
      is_draft: hit.pr.is_draft ?? null,
    });
  }

  rows.sort((a, b) => {
    const at = a.completed_at ? Date.parse(a.completed_at) : 0;
    const bt = b.completed_at ? Date.parse(b.completed_at) : 0;
    return bt - at;
  });

  return { count: rows.length, items: rows.slice(0, limit) };
}
