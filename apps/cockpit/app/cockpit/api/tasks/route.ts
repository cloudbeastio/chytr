import { createTask, getBacklogCount, listTasks } from "@/lib/cbmain";
import { loadCockpitTimeZone } from "@/lib/cockpitTimeZone";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { OWNER_USER_ID, type TaskWithMeta } from "@/lib/types";

type WorkItemRow = {
  id: string;
  status: string;
  ref?: string | null;
  source_ref?: string | null;
  claimed_by?: string | null;
  created_at?: string | null;
  session_url: string | null;
  last_heartbeat_at: string | null;
  lease_ttl_minutes: number | null;
};

function isLive(item: WorkItemRow | undefined): boolean {
  if (!item) return false;
  if (item.status !== "running" && item.status !== "claimed") return false;
  if (!item.last_heartbeat_at) return false;
  const ttlMs = (item.lease_ttl_minutes ?? 30) * 60_000;
  return Date.now() - new Date(item.last_heartbeat_at).getTime() < ttlMs;
}

/** Active board stages, each loaded with its own query (T#######). */
const OPEN_STATUSES = ["todo", "doing", "qa", "review", "stuck"] as const;
/** Closed stages render collapsed by default — a recent slice is enough. */
const CLOSED_STATUSES = ["done", "cancelled"] as const;
/** task_list caps p_limit at 500 server-side. */
const OPEN_LIMIT = 500;
const CLOSED_DEFAULT_LIMIT = 50;
const ID_CHUNK = 150;

function chunks<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

type BoardFilters = Omit<NonNullable<Parameters<typeof listTasks>[1]>, "status" | "limit" | "offset" | "excludeBacklog">;

/** The default (no status filter) board window — T#######.
 *
 * It used to be ONE task_list call with limit 200 across every non-backlog
 * status. task_list orders by a status rank, and `qa` was missing from that
 * rank (ELSE bucket, after `done`), so with ~2,600 done rows the window was
 * full before a single qa task was reached and the QA column always read 0.
 * Any open column could starve the same way once open work + done exceeded
 * the window. Now each open stage is its own query (up to 500 rows each, so
 * column counts equal the DB counts), and the closed stages get a bounded
 * recent slice — they render collapsed by default. `limit` (the closed-day
 * deep link sends 1000) only widens the closed slice. */
async function loadBoardWindow(
  sb: Parameters<typeof listTasks>[0],
  filters: BoardFilters,
  limitParam: string | null,
) {
  const closedLimit = Number(limitParam || CLOSED_DEFAULT_LIMIT);
  const batches = await Promise.all([
    ...OPEN_STATUSES.map((status) =>
      listTasks(sb, { ...filters, status, excludeBacklog: true, limit: OPEN_LIMIT }),
    ),
    ...CLOSED_STATUSES.map((status) =>
      listTasks(sb, { ...filters, status, excludeBacklog: true, limit: closedLimit }),
    ),
  ]);
  return batches.flat();
}

/** T####### — the Upcoming view's window: every open stage plus backlog,
 * hidden rows included, closed stages left out. Backlog is paged (task_list
 * caps a page at 500) up to UPCOMING_BACKLOG_MAX rows. No migration: the same
 * task_list RPC the board uses. */
const UPCOMING_BACKLOG_MAX = 3000;
async function loadUpcomingWindow(
  sb: Parameters<typeof listTasks>[0],
  filters: BoardFilters,
) {
  const f = { ...filters, includeHidden: true };
  const open = await Promise.all(
    OPEN_STATUSES.map((status) =>
      listTasks(sb, { ...f, status, excludeBacklog: true, limit: OPEN_LIMIT }),
    ),
  );
  const backlog: Awaited<ReturnType<typeof listTasks>> = [];
  for (let offset = 0; offset < UPCOMING_BACKLOG_MAX; offset += OPEN_LIMIT) {
    const page = await listTasks(sb, {
      ...f,
      status: "backlog",
      excludeBacklog: false,
      offset,
      limit: OPEN_LIMIT,
    });
    backlog.push(...page);
    if (page.length < OPEN_LIMIT) break;
  }
  return [...open.flat(), ...backlog];
}

// Auth reads the session cookie, but the route also fronts a live board that
// must never serve a stale filtered snapshot from an intermediate cache — see
// T####### (server-side filter + Refresh button).
export const dynamic = "force-dynamic";

/** GET /cockpit/api/tasks?domain=&status=&assigneeType=&assigneeId=&projectId=&accountId=&internal=1&limit=&backlog=1&offset=&includeHidden=1
 * Every board filter (domain/project/assignee/account) is pushed into the
 * task_list RPC so the DB returns only matching rows — see T#######. `accountId`
 * and `internal=1` are mutually exclusive (the board's "Internal" sentinel
 * maps to `internal=1`, a real account uuid maps to
 * `accountId`). Attaches card-footer metadata (pr_url from task_links, live
 * session from work_items_list) so the board doesn't N+1 per card. Archived
 * (metadata.archived) tasks are dropped here — the board never needs to see
 * them.
 *
 * T#######: `backlog=1` switches to backlog-page mode (paginated via
 * `offset`/`limit`, status forced to `backlog`) instead of the default
 * window, which now always excludes backlog rows (`excludeBacklog: true`)
 * and returns a `backlogCount` alongside `tasks` so the board can render a
 * collapsed Backlog column badge without loading its cards. `includeHidden=1`
 * includes rows whose `hidden_until` is still in the future in either mode.
 *
 * T#######: `upcoming=1` returns every open stage plus backlog with hidden rows
 * included (no closed stages, no backlogCount) for the Tasks "Upcoming" view,
 * which groups them by due day client-side in the `timeZone` sent with them. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const isBacklogPage = url.searchParams.get("backlog") === "1";
  const isUpcoming = url.searchParams.get("upcoming") === "1";
  const includeHidden = url.searchParams.get("includeHidden") === "1";
  try {
    const commonFilters = {
      domain: url.searchParams.get("domain"),
      assigneeType: url.searchParams.get("assigneeType"),
      assigneeId: url.searchParams.get("assigneeId"),
      projectId: url.searchParams.get("projectId"),
      accountId: url.searchParams.get("accountId"),
      internalOnly: url.searchParams.get("internal") === "1",
      includeHidden,
    };

    const timeZonePromise = isUpcoming ? loadCockpitTimeZone(auth.sb) : null;
    const rawTasks = isUpcoming
      ? await loadUpcomingWindow(auth.sb, commonFilters)
      : isBacklogPage
      ? await listTasks(auth.sb, {
          ...commonFilters,
          status: "backlog",
          excludeBacklog: false,
          offset: Number(url.searchParams.get("offset") || 0),
          limit: Number(url.searchParams.get("limit") || 50),
        })
      : url.searchParams.get("status")
        ? await listTasks(auth.sb, {
            ...commonFilters,
            status: url.searchParams.get("status"),
            excludeBacklog: true,
            limit: Number(url.searchParams.get("limit") || 200),
          })
        : await loadBoardWindow(auth.sb, commonFilters, url.searchParams.get("limit"));

    const backlogCount = isBacklogPage || isUpcoming
      ? null
      : await getBacklogCount(auth.sb, commonFilters);

    const tasks = rawTasks.filter(
      (t) => (t as unknown as { metadata?: { archived?: boolean } }).metadata?.archived !== true,
    );
    const ids = tasks.map((t) => t.id);

    let prByTask = new Map<string, string>();
    // Chunked: the board window can now carry a few hundred ids, and `.in()`
    // is a GET query string — keep each request comfortably under URL limits.
    for (const chunk of chunks(ids, ID_CHUNK)) {
      const { data: prLinks } = await auth.sb
        .from("task_links")
        .select("task_id, link_id")
        .eq("link_type", "pr")
        .in("task_id", chunk);
      for (const l of prLinks ?? []) {
        prByTask.set(
          (l as { task_id: string }).task_id,
          (l as { link_id: string }).link_id,
        );
      }
    }

    let workItemById = new Map<string, WorkItemRow>();
    const workItemIds = tasks
      .map((t) => t.work_item_id)
      .filter((v): v is string => Boolean(v));
    if (workItemIds.length) {
      const { data: items } = await auth.sb.rpc("work_items_list", {
        p_limit: Math.max(workItemIds.length, 1),
        p_status: null,
        p_ids: workItemIds,
      });
      workItemById = new Map(
        ((items ?? []) as WorkItemRow[]).map((i) => [i.id, i]),
      );
    }

    // Agent logos on the card (the operator, 2026-12-18): every runtime that holds a
    // work item on the task — the current one (fetched above by id) plus any
    // re-dispatch, QA or review item in the 1000 most recently updated work
    // items (same match the task drawer uses: ref / source_ref = task id).
    // Most recent first; the card caps the stack at 3. A work item older than
    // that window is still shown in the drawer, just not on the card.
    const workersByTask = new Map<string, { id: string; name: string; runtime: string | null }[]>();
    if (tasks.length) {
      const taskIds = new Set(ids);
      const taskByWorkItem = new Map<string, string>();
      for (const t of tasks) if (t.work_item_id) taskByWorkItem.set(t.work_item_id, t.id);
      const [recentRes, runtimeRes] = await Promise.all([
        auth.sb.rpc("work_items_list", { p_limit: 1000, p_status: null }),
        auth.sb.rpc("ops_agent_runtime_list", {}),
      ]);
      const runtimeById = new Map(
        ((Array.isArray(runtimeRes.data) ? runtimeRes.data : []) as Array<{
          id: string;
          name: string;
          runtime: string | null;
        }>).map((r) => [r.id, r]),
      );
      const seen = new Map<string, WorkItemRow>();
      for (const r of [...workItemById.values(), ...((recentRes.data ?? []) as WorkItemRow[])]) {
        seen.set(r.id, r);
      }
      const rows = [...seen.values()].sort((a, b) =>
        String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
      );
      for (const r of rows) {
        const taskId =
          taskByWorkItem.get(r.id) ??
          (r.ref && taskIds.has(r.ref) ? r.ref : null) ??
          (r.source_ref && taskIds.has(r.source_ref) ? r.source_ref : null);
        if (!taskId || !r.claimed_by) continue;
        const rt = runtimeById.get(r.claimed_by);
        if (!rt) continue; // free-text / human claim — no runtime logo
        const list = workersByTask.get(taskId) ?? [];
        if (!list.some((w) => w.id === rt.id)) {
          list.push({ id: rt.id, name: rt.name, runtime: rt.runtime ?? null });
          workersByTask.set(taskId, list);
        }
      }
    }

    // Dispatch mode is a PROJECT property (§8.3), so one batched read covers the
    // whole board — an agent-assigned card can state its latency ("on the click"
    // vs "on its next wake") without an RPC per card.
    let projectById = new Map<string, { name: string; dispatch_mode: string | null }>();
    const projectIds = Array.from(
      new Set(tasks.map((t) => t.project_id).filter((v): v is string => Boolean(v))),
    );
    if (projectIds.length) {
      const { data: projects } = await auth.sb
        .from("projects")
        .select("id, name, dispatch_mode")
        .in("id", projectIds);
      projectById = new Map(
        ((projects ?? []) as { id: string; name: string; dispatch_mode: string | null }[]).map(
          (p) => [p.id, { name: p.name, dispatch_mode: p.dispatch_mode }],
        ),
      );
    }

    const enriched: TaskWithMeta[] = tasks.map((t) => {
      const wi = t.work_item_id ? workItemById.get(t.work_item_id) : undefined;
      const proj = t.project_id ? projectById.get(t.project_id) : undefined;
      return {
        ...t,
        pr_url: prByTask.get(t.id) ?? null,
        session_url: wi?.session_url ?? null,
        session_live: isLive(wi),
        dispatch_mode: (proj?.dispatch_mode as TaskWithMeta["dispatch_mode"]) ?? null,
        project_name: proj?.name ?? null,
        workers: workersByTask.get(t.id) ?? [],
      };
    });

    return jsonOk({
      ok: true,
      tasks: enriched,
      backlogCount,
      ...(timeZonePromise ? { timeZone: await timeZonePromise } : {}),
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type CreateBody = {
  title?: string;
  description?: string;
  assigneeType?: "user" | "agent_runtime";
  assigneeId?: string;
  domain?: string;
  /** projects.id — carries dispatch_mode, so it decides whether an
   * agent-assigned task fires on promote or waits for the next wake. */
  projectId?: string | null;
  humanApprovalToClose?: boolean;
  priority?: number;
  tagSlugs?: string[];
  links?: { link_type: string; link_id: string }[];
  dueDate?: string | null;
  /** Task verifier (T#######): both set or both omitted. */
  verifierType?: "user" | "agent_runtime" | null;
  verifierId?: string | null;
  /** Task reviewer (T#######): both set or both omitted. */
  reviewerType?: "user" | "agent_runtime" | null;
  reviewerId?: string | null;
};

const VERIFIER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /cockpit/api/tasks — create backlog task */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const body = await readJson<CreateBody>(request);
  if (!body?.title?.trim()) return jsonErr("title required");
  let dueDate: string | null = null;
  if (body.dueDate != null && String(body.dueDate).trim()) {
    const raw = String(body.dueDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) dueDate = `${raw}T12:00:00.000Z`;
    else {
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return jsonErr("dueDate must be YYYY-MM-DD or ISO");
      dueDate = d.toISOString();
    }
  }
  const vType = body.verifierType ?? null;
  const vId = body.verifierId?.trim() || null;
  if ((vType === null) !== (vId === null)) {
    return jsonErr("verifierType and verifierId must be sent together");
  }
  if (vType !== null && vType !== "user" && vType !== "agent_runtime") {
    return jsonErr("verifierType must be user or agent_runtime");
  }
  if (vId !== null && !VERIFIER_UUID_RE.test(vId)) {
    return jsonErr("verifierId must be a uuid");
  }
  const rType = body.reviewerType ?? null;
  const rId = body.reviewerId?.trim() || null;
  if ((rType === null) !== (rId === null)) {
    return jsonErr("reviewerType and reviewerId must be sent together");
  }
  if (rType !== null && rType !== "user" && rType !== "agent_runtime") {
    return jsonErr("reviewerType must be user or agent_runtime");
  }
  if (rId !== null && !VERIFIER_UUID_RE.test(rId)) {
    return jsonErr("reviewerId must be a uuid");
  }
  try {
    const task = await createTask(auth.sb, {
      title: body.title.trim(),
      description: body.description,
      assigneeType: body.assigneeType || "user",
      assigneeId: body.assigneeId || auth.user.id || OWNER_USER_ID,
      domain: body.domain || "shared",
      projectId: body.projectId?.trim() || null,
      humanApprovalToClose: Boolean(body.humanApprovalToClose),
      priority: body.priority,
      tagSlugs: body.tagSlugs,
      links: body.links,
      dueDate,
    });
    if ((vType && vId) || (rType && rId)) {
      const upd: Record<string, string> = {};
      if (vType && vId) {
        upd.verifier_type = vType;
        upd.verifier_id = vId;
      }
      if (rType && rId) {
        upd.reviewer_type = rType;
        upd.reviewer_id = rId;
      }
      const { error: vErr } = await auth.sb
        .from("tasks")
        .update(upd)
        .eq("id", (task as { id: string }).id);
      if (vErr) throw new Error(`task created but reviewer/verifier not set: ${vErr.message}`);
    }
    return jsonOk({ ok: true, task }, { status: 201 });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
