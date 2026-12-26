import { listAgentRuntimes } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/runtimes/[id]/sessions — one agent runtime's activity feed,
 * newest first, for the agent detail page.
 *
 * Two sources, merged and deduped on `session_url` (the canonical session
 * identity — measured 2026-08-09 over all 224 session-bearing work items:
 * joining on session_url attributes 223 of them to a runtime with zero
 * ambiguity, vs 149 for the work-item ticket join and 0 for run_id, which is
 * NULL on every row):
 *
 *   1. `ops_dispatch_sessions_recent` — the wake ledger
 *      (ops.heartbeat_runs kind='dispatch'). This is the ONLY source that
 *      knows which runtime a session belongs to, so it is the grouping spine.
 *      Existed since 20260724215205 with zero callers until now.
 *   2. `/cockpit/api/tasks?assigneeId=` equivalent — tasks assigned to this
 *      runtime, which carry the human-readable title, status, project and PR.
 *
 * A dispatch row with a null session_url is NOT dropped: it means the wake
 * FAILED (the correlation is exact in prod — all 12 null-session rows are
 * ok=false and no ok=true row is missing one), and it is the only evidence
 * anywhere that a runtime did not answer.
 */

type DispatchSession = {
  run_id: string;
  tick_at: string | null;
  job_name: string | null;
  runtime_id: string | null;
  session_url: string | null;
  session_kind: string | null;
  http_status: number | null;
  dispatch_ok: boolean | null;
  fetch_error: string | null;
  work_item_id: string | null;
};

type TaskRow = {
  id: string;
  title: string;
  status: string;
  project_id: string | null;
  work_item_id: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type WorkItemRow = {
  id: string;
  status: string;
  session_url: string | null;
  session_kind: string | null;
  branch: string | null;
  last_heartbeat_at: string | null;
  claimed_at: string | null;
  lease_ttl_minutes: number | null;
};

export type AgentActivityRow = {
  /** Stable react key. */
  key: string;
  /** "run" = a wake/session; "failed_wake" = a dispatch that never came up. */
  kind: "run" | "failed_wake";
  at: string | null;
  session_url: string | null;
  session_kind: string | null;
  job_name: string | null;
  /** Task title when this session was a task run. */
  task_id: string | null;
  task_title: string | null;
  task_status: string | null;
  project_name: string | null;
  pr_url: string | null;
  branch: string | null;
  /** Lease still live — the agent is plausibly still working. */
  live: boolean;
  error: string | null;
  /** In-app Cursor Cloud session id (ops.cursor_cloud_sessions). */
  cloud_session_id?: string | null;
};

function leaseLive(wi: WorkItemRow | undefined): boolean {
  if (!wi) return false;
  if (wi.status !== "claimed" && wi.status !== "running") return false;
  const anchor = wi.last_heartbeat_at ?? wi.claimed_at;
  if (!anchor) return false;
  const ttlMs = (wi.lease_ttl_minutes ?? 30) * 60_000;
  return Date.now() - new Date(anchor).getTime() < ttlMs;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  try {
    const runtimes = await listAgentRuntimes(auth.sb, { includeDisabled: true });
    const runtime = runtimes.find((r) => r.id === id);
    if (!runtime) return jsonErr("runtime not found", 404);

    // 1 — the wake ledger, filtered to this runtime.
    const { data: sessRaw, error: sessErr } = await auth.sb.rpc(
      "ops_dispatch_sessions_recent",
      { p_limit: 400, p_owner_user_id: null, p_job_name: null, p_failed_only: false },
    );
    if (sessErr) throw new Error(sessErr.message);
    const sessions = ((sessRaw ?? []) as DispatchSession[]).filter(
      (s) => s.runtime_id === id,
    );

    // 2 — tasks assigned to this runtime + their work items (session, branch).
    const { data: taskRaw, error: taskErr } = await auth.sb
      .from("tasks")
      .select("id, title, status, project_id, work_item_id, created_at, updated_at")
      .eq("assignee_type", "agent_runtime")
      .eq("assignee_id", id)
      .order("created_at", { ascending: false })
      .limit(200);
    if (taskErr) throw new Error(taskErr.message);
    const tasks = (taskRaw ?? []) as TaskRow[];

    const workItemIds = tasks
      .map((t) => t.work_item_id)
      .filter((v): v is string => Boolean(v));
    let workItemById = new Map<string, WorkItemRow>();
    if (workItemIds.length) {
      const { data: items } = await auth.sb.rpc("work_items_list", {
        p_limit: 1000,
        p_status: null,
      });
      workItemById = new Map(
        ((items ?? []) as WorkItemRow[]).map((w) => [w.id, w]),
      );
    }

    // PR links + project names, batched (no N+1 per row).
    const taskIds = tasks.map((t) => t.id);
    let prByTask = new Map<string, string>();
    if (taskIds.length) {
      const { data: prLinks } = await auth.sb
        .from("task_links")
        .select("task_id, link_id")
        .eq("link_type", "pr")
        .in("task_id", taskIds);
      prByTask = new Map(
        ((prLinks ?? []) as { task_id: string; link_id: string }[]).map((l) => [
          l.task_id,
          l.link_id,
        ]),
      );
    }

    const projectIds = Array.from(
      new Set(tasks.map((t) => t.project_id).filter((v): v is string => Boolean(v))),
    );
    let projectName = new Map<string, string>();
    if (projectIds.length) {
      const { data: projects } = await auth.sb
        .from("projects")
        .select("id, name")
        .in("id", projectIds);
      projectName = new Map(
        ((projects ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]),
      );
    }

    // Index the task side by session_url so a wake row can adopt its title.
    const taskBySessionUrl = new Map<string, TaskRow>();
    const rows: AgentActivityRow[] = [];

    for (const t of tasks) {
      const wi = t.work_item_id ? workItemById.get(t.work_item_id) : undefined;
      if (wi?.session_url) taskBySessionUrl.set(wi.session_url, t);
      rows.push({
        key: `task:${t.id}`,
        kind: "run",
        at: t.created_at,
        session_url: wi?.session_url ?? null,
        session_kind: wi?.session_kind ?? null,
        job_name: null,
        task_id: t.id,
        task_title: t.title,
        task_status: t.status,
        project_name: t.project_id ? projectName.get(t.project_id) ?? null : null,
        pr_url: prByTask.get(t.id) ?? null,
        branch: wi?.branch ?? null,
        live: leaseLive(wi),
        error: null,
        cloud_session_id: null,
      });
    }

    // Wake rows that a task row already covers are dropped (same session_url);
    // the task row is strictly richer. Everything else — scheduled job wakes and
    // failed wakes — is kept.
    for (const s of sessions) {
      if (s.session_url && taskBySessionUrl.has(s.session_url)) continue;
      const failed = !s.session_url || s.dispatch_ok === false;
      rows.push({
        key: `dispatch:${s.run_id}`,
        kind: failed ? "failed_wake" : "run",
        at: s.tick_at,
        session_url: s.session_url,
        session_kind: s.session_kind,
        job_name: s.job_name,
        task_id: null,
        task_title: null,
        task_status: null,
        project_name: null,
        pr_url: null,
        branch: null,
        live: false,
        error: failed
          ? s.fetch_error ?? (s.http_status ? `http ${s.http_status}` : "wake failed")
          : null,
        cloud_session_id: null,
      });
    }

    // 3 — Cursor Cloud in-app sessions (merge; do not replace the feed).
    const { data: cloudRaw } = await auth.sb.rpc("cursor_cloud_sessions_list", {
      p_runtime_id: id,
      p_limit: 100,
    });
    const cloudRows = Array.isArray(cloudRaw) ? cloudRaw : [];
    const seenCloudUrls = new Set(
      rows.map((r) => r.session_url).filter((u): u is string => Boolean(u)),
    );
    for (const c of cloudRows as Array<Record<string, unknown>>) {
      const sid = typeof c.id === "string" ? c.id : null;
      const url = typeof c.agent_url === "string" ? c.agent_url : null;
      if (url && seenCloudUrls.has(url)) {
        // Attach cloud_session_id onto matching existing row.
        const match = rows.find((r) => r.session_url === url);
        if (match && sid) match.cloud_session_id = sid;
        continue;
      }
      if (url) seenCloudUrls.add(url);
      const state = typeof c.state === "string" ? c.state : "";
      rows.push({
        key: `cloud:${sid ?? url ?? Math.random()}`,
        kind: "run",
        at: typeof c.created_at === "string" ? c.created_at : null,
        session_url: url,
        session_kind: "cursor_cloud",
        job_name: null,
        task_id: null,
        task_title: typeof c.prompt_preview === "string"
          ? c.prompt_preview.slice(0, 80)
          : "Cursor Cloud",
        task_status: state || null,
        project_name: null,
        pr_url: null,
        branch: typeof c.starting_ref === "string" ? c.starting_ref : null,
        live: state === "creating" || state === "running",
        error: typeof c.error_message === "string" ? c.error_message : null,
        cloud_session_id: sid,
      });
    }

    // Attach cloud_session_id to task rows stamped cursor_cloud by url/bc.
    for (const r of rows) {
      if (r.cloud_session_id || r.session_kind !== "cursor_cloud") continue;
      const hit = cloudRows.find((c) =>
        typeof (c as { agent_url?: unknown }).agent_url === "string" &&
        (c as { agent_url: string }).agent_url === r.session_url
      ) as { id?: string } | undefined;
      if (hit?.id) r.cloud_session_id = hit.id;
    }

    rows.sort((a, b) => {
      const av = a.at ? new Date(a.at).getTime() : 0;
      const bv = b.at ? new Date(b.at).getTime() : 0;
      return bv - av;
    });

    let desk: { id: string; name: string } | null = null;
    const { data: deskId, error: deskErr } = await auth.sb.rpc(
      "runtime_desk_project_id",
      { p_runtime_id: id },
    );
    if (!deskErr && typeof deskId === "string") {
      const { data: proj } = await auth.sb
        .from("projects")
        .select("id, name")
        .eq("id", deskId)
        .limit(1)
        .maybeSingle();
      if (proj && typeof proj.name === "string") {
        desk = { id: proj.id as string, name: proj.name };
      }
    } else {
      const { data: desks } = await auth.sb
        .from("projects")
        .select("id, name")
        .eq("default_runtime_id", id)
        .eq("status", "active");
      const list = (desks ?? []) as { id: string; name: string }[];
      if (list.length === 1) desk = list[0];
    }

    return jsonOk({
      ok: true,
      runtime: {
        id: runtime.id,
        name: runtime.name,
        runtime: runtime.runtime,
        enabled: runtime.enabled,
      },
      desk,
      rows: rows.slice(0, 100),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
