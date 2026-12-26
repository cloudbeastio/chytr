import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { domainCodeExists } from "@/lib/domains";
import {
  replaceTaskLink,
  syncTaskLinksFromProject,
} from "@/lib/taskProjectLinks";
import type { DispatchRoute, Task, TaskRelative } from "@/lib/types";
import {
  workItemIsOpen,
  workItemRole,
  type TaskWorkItem,
  type WorkItem,
} from "@/lib/workItems";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Domain validity is DATA (public.domains catalog) — existence-only, archived
// codes stay valid so existing rows remain editable.
const EDITABLE_ASSIGNEE_TYPES = new Set(["user", "agent_runtime"]);
const ROUTING_EDITABLE_STATUSES = new Set(["backlog", "todo"]);
/** CRM link types the edit form owns (not pr/session/approval/system links). */
const EDITABLE_LINK_TYPES = ["account", "contact", "deal", "campaign"] as const;

type WorkItemRow = WorkItem;

/** One row of public.task_work_items (T#######). */
type TaskWorkItemsRow = {
  id: string;
  short_id?: string | null;
  kind: string;
  role?: string | null;
  task_id?: string | null;
  task_short_id?: string | null;
  via_escalation?: boolean;
  runtime_id?: string | null;
  runtime_name?: string | null;
  claimed_by?: string | null;
  status: string;
  open?: boolean;
  created_at?: string | null;
  claimed_at?: string | null;
  ended_at?: string | null;
  updated_at?: string | null;
  last_heartbeat_at?: string | null;
  lease_ttl_minutes?: number | null;
  session_url?: string | null;
  session_kind?: string | null;
  branch?: string | null;
  prs?: Array<{
    repo?: string | null;
    number?: number | null;
    url?: string | null;
    role?: string | null;
    branch?: string | null;
    state?: string | null;
    draft?: boolean;
  }>;
};

type Named = { id: string; name: string | null };

function isLive(item: WorkItemRow | null): boolean {
  if (!item) return false;
  if (item.status !== "running" && item.status !== "claimed") return false;
  if (!item.last_heartbeat_at) return false;
  const ttlMs = (item.lease_ttl_minutes ?? 30) * 60_000;
  return Date.now() - new Date(item.last_heartbeat_at).getTime() < ttlMs;
}

async function resolveNamed(
  sb: SupabaseClient,
  table: "accounts" | "contacts" | "deals" | "campaigns",
  id: string | null | undefined,
): Promise<Named | null> {
  if (!id) return null;
  // contacts has no `name` column — it's full_name (see (internal agent config)).
  const nameCol = table === "contacts" ? "full_name" : "name";
  const { data } = await sb
    .from(table)
    .select(`id, ${nameCol}`)
    .eq("id", id)
    .maybeSingle<{ id: string; name?: string | null; full_name?: string | null }>();
  if (!data) return null;
  return { id: data.id, name: (data.name ?? data.full_name) ?? null };
}

/**
 * GET /cockpit/api/tasks/[id] — backing data for the Trello-style task drawer.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);

  try {
    const { data: task, error } = await auth.sb
      .from("tasks")
      .select("*")
      .eq("id", id)
      .maybeSingle<Task>();
    if (error) throw new Error(error.message);
    if (!task) return jsonErr("task not found", 404);

    let projectName: string | null = null;
    let projectAccountId: string | null = null;
    if (task.project_id) {
      const { data: project } = await auth.sb
        .from("projects")
        .select("name, account_id")
        .eq("id", task.project_id)
        .maybeSingle<{ name: string | null; account_id: string | null }>();
      projectName = project?.name ?? null;
      projectAccountId = project?.account_id ?? null;
    }

    // Runtime names: assignee label + `claimed_by` labels on every work item.
    const { data: runtimeRows } = await auth.sb.rpc("ops_agent_runtime_list", {});
    const runtimeNames = new Map(
      ((runtimeRows ?? []) as Array<{ id: string; name: string }>).map((r) => [
        r.id,
        r.name,
      ]),
    );
    const runtimeKinds = new Map(
      ((runtimeRows ?? []) as Array<{ id: string; runtime?: string | null }>).map((r) => [
        r.id,
        r.runtime ?? null,
      ]),
    );
    const runtimeName =
      task.assignee_type === "agent_runtime"
        ? (runtimeNames.get(task.assignee_id) ?? null)
        : null;

    // T#######: EVERY work item assigned to this task, not just the current
    // `tasks.work_item_id` — re-dispatches, desk-task / job slots and other
    // lanes that keyed a unit on this task (ref or source_ref = task id).
    // `ops` is not a PostgREST schema, so read through work_items_list: a
    // targeted p_ids call guarantees the current item, the recent-window scan
    // catches the rest.
    const [currentRes, recentRes] = await Promise.all([
      task.work_item_id
        ? auth.sb.rpc("work_items_list", {
            p_limit: 1,
            p_status: null,
            p_ids: [task.work_item_id],
          })
        : Promise.resolve({ data: [] as unknown[] }),
      auth.sb.rpc("work_items_list", { p_limit: 1000, p_status: null }),
    ]);
    const byId = new Map<string, WorkItemRow>();
    for (const r of [
      ...((currentRes.data ?? []) as WorkItemRow[]),
      ...((recentRes.data ?? []) as WorkItemRow[]),
    ]) {
      if (
        r.id === task.work_item_id ||
        r.ref === task.id ||
        r.source_ref === task.id
      ) {
        byId.set(r.id, r);
      }
    }
    const workItem: WorkItemRow | null =
      (task.work_item_id ? byId.get(task.work_item_id) : null) ?? null;

    // T#######: role, runtime name, start/end, bound PRs with their cached
    // GitHub state, and the work items of this task's escalation subtasks —
    // one SECURITY DEFINER read (ops.work_items + ops.work_item_prs). Optional:
    // before the migration reaches an env, the drawer keeps the T####### rows.
    const { data: twiRows } = await auth.sb.rpc("task_work_items", {
      p_task_id: task.id,
    });
    const twi = new Map<string, TaskWorkItemsRow>();
    for (const r of (Array.isArray(twiRows) ? twiRows : []) as TaskWorkItemsRow[]) {
      if (r && typeof r.id === "string") twi.set(r.id, r);
    }
    for (const r of twi.values()) {
      if (byId.has(r.id)) continue;
      // Escalation-subtask items (and anything past the recent-window scan).
      byId.set(r.id, {
        id: r.id,
        short_id: r.short_id ?? null,
        kind: r.kind,
        ref: "",
        status: r.status,
        claimed_by: r.claimed_by ?? null,
        claimed_at: r.claimed_at ?? null,
        last_heartbeat_at: r.last_heartbeat_at ?? null,
        lease_ttl_minutes: r.lease_ttl_minutes ?? null,
        run_id: null,
        gap_type: null,
        result: null,
        error: null,
        session_url: r.session_url ?? null,
        session_kind: r.session_kind ?? null,
        branch: r.branch ?? null,
        repo_branches: null,
        created_at: r.created_at ?? null,
        updated_at: r.updated_at ?? null,
        source_kind: "task",
        source_ref: r.task_id ?? null,
      });
    }

    const workItems: TaskWorkItem[] = [...byId.values()]
      .sort((a, b) =>
        String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
      )
      .map((r) => ({
        ...r,
        current: r.id === task.work_item_id,
        live: isLive(r),
        claimed_by_name:
          twi.get(r.id)?.runtime_name ??
          (r.claimed_by ? (runtimeNames.get(r.claimed_by) ?? null) : null),
        claimed_by_runtime: r.claimed_by ? (runtimeKinds.get(r.claimed_by) ?? null) : null,
        role: twi.get(r.id)?.role ?? workItemRole(r.kind, task.task_type),
        open: twi.get(r.id)?.open ?? workItemIsOpen(r),
        ended_at: twi.has(r.id)
          ? (twi.get(r.id)?.ended_at ?? null)
          : workItemIsOpen(r)
            ? null
            : (r.updated_at ?? null),
        task_id: twi.get(r.id)?.task_id ?? task.id,
        task_short_id: twi.get(r.id)?.task_short_id ?? task.short_id ?? null,
        via_escalation: twi.get(r.id)?.via_escalation === true,
        pr_states: (twi.get(r.id)?.prs ?? []).map((p) => ({
          repo: p.repo ?? null,
          number: typeof p.number === "number" ? p.number : null,
          url: p.url ?? null,
          role: p.role ?? null,
          branch: p.branch ?? null,
          state: p.state ?? "unknown",
          draft: p.draft === true,
        })),
      }));

    // In-app Cursor Cloud chat deep-link (when WI was stamped cursor_cloud).
    let cloudSessionHref: string | null = null;
    if (
      workItem?.session_kind === "cursor_cloud" &&
      (workItem.chyt_id || workItem.id)
    ) {
      const { data: cloudRows } = await auth.sb.rpc("cursor_cloud_sessions_list", {
        p_runtime_id: null,
        p_limit: 50,
      });
      const match = (
        (cloudRows ?? []) as Array<{
          id: string;
          runtime_id: string;
          work_item_id: string | null;
          bc_id: string;
        }>
      ).find(
        (s) =>
          s.work_item_id === workItem!.id ||
          (workItem!.chyt_id && s.bc_id === workItem!.chyt_id),
      );
      if (match) {
        cloudSessionHref =
          `/agents/${match.runtime_id}/sessions/${match.id}`;
      }
    }

    const { data: allLinks } = await auth.sb
      .from("task_links")
      .select("link_type, link_id")
      .eq("task_id", id);
    const linkRows = (allLinks ?? []) as { link_type: string; link_id: string }[];
    const prUrl =
      linkRows.find((l) => l.link_type === "pr")?.link_id ?? null;
    const linkedAccountId =
      linkRows.find((l) => l.link_type === "account")?.link_id ?? null;
    const linkedContactId =
      linkRows.find((l) => l.link_type === "contact")?.link_id ?? null;
    const linkedDealId =
      linkRows.find((l) => l.link_type === "deal")?.link_id ?? null;
    const linkedCampaignId =
      linkRows.find((l) => l.link_type === "campaign")?.link_id ?? null;

    const accountId = linkedAccountId || projectAccountId;
    const [account, linkedAccount, contact, deal, campaign] = await Promise.all([
      resolveNamed(auth.sb, "accounts", accountId),
      resolveNamed(auth.sb, "accounts", linkedAccountId),
      resolveNamed(auth.sb, "contacts", linkedContactId),
      resolveNamed(auth.sb, "deals", linkedDealId),
      resolveNamed(auth.sb, "campaigns", linkedCampaignId),
    ]);

    const { data: tagRows } = await auth.sb
      .from("task_tag_links")
      .select("tag_id, task_tags(slug, label)")
      .eq("task_id", id);
    const tags = ((tagRows ?? []) as Array<{
      task_tags?:
        | { slug: string; label: string }
        | { slug: string; label: string }[]
        | null;
    }>)
      .map((row) => {
        const t = row.task_tags;
        return Array.isArray(t) ? t[0] : t;
      })
      .filter((t): t is { slug: string; label: string } => Boolean(t?.slug));

    const { data: availableTags } = await auth.sb
      .from("task_tags")
      .select("slug, label")
      .order("label", { ascending: true });

    let route: DispatchRoute | null = null;
    if (task.project_id) {
      const runtimeId =
        task.assignee_type === "agent_runtime" && UUID_RE.test(task.assignee_id)
          ? task.assignee_id
          : null;
      const { data: routeData, error: routeErr } = await auth.sb.rpc(
        "project_dispatch_route",
        { p_project_id: task.project_id, p_runtime_override: runtimeId },
      );
      if (!routeErr && routeData) route = routeData as DispatchRoute;
    }

    // Structured parent/child links (T####### C1). Session client + RLS, same as
    // every other read here — rows RLS hides simply don't appear.
    const REL_COLS =
      "id, short_id, title, status, task_type, parent_task_id, created_at, metadata";
    const toRelative = (r: Record<string, unknown>): TaskRelative => ({
      id: r.id as string,
      short_id: (r.short_id as string | null) ?? null,
      title: r.title as string,
      status: r.status as TaskRelative["status"],
      task_type: (r.task_type as string | null) ?? null,
      escalation:
        ((r.metadata as Record<string, unknown> | null)?.escalation as
          | Record<string, unknown>
          | undefined) ?? null,
      created_at: r.created_at as string,
    });
    let parentTask: TaskRelative | null = null;
    if (task.parent_task_id) {
      const { data: p } = await auth.sb
        .from("tasks")
        .select(REL_COLS)
        .eq("id", task.parent_task_id)
        .maybeSingle<Record<string, unknown>>();
      if (p) parentTask = toRelative(p);
    }
    const { data: childRows } = await auth.sb
      .from("tasks")
      .select(REL_COLS)
      .eq("parent_task_id", id)
      .order("created_at", { ascending: false })
      .limit(50);
    const childTasks = ((childRows ?? []) as Record<string, unknown>[]).map(
      toRelative,
    );

    return jsonOk({
      ok: true,
      task,
      parent_task: parentTask,
      child_tasks: childTasks,
      account,
      project: task.project_id
        ? { id: task.project_id, name: projectName }
        : null,
      links: {
        account: linkedAccount,
        contact,
        deal,
        campaign,
      },
      tags,
      available_tags: (availableTags ?? []) as { slug: string; label: string }[],
      runtime_name: runtimeName,
      pr_url: prUrl,
      session_url: workItem?.session_url ?? null,
      session_live: isLive(workItem),
      session_kind: workItem?.session_kind ?? null,
      cloud_session_href: cloudSessionHref,
      work_items: workItems,
      route,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type PatchBody = {
  title?: string;
  description?: string | null;
  priority?: number;
  domain?: string;
  project_id?: string | null;
  assignee_type?: string;
  assignee_id?: string;
  verifier_type?: string | null;
  verifier_id?: string | null;
  reviewer_type?: string | null;
  reviewer_id?: string | null;
  human_approval_to_close?: boolean;
  due_date?: string | null;
  hidden_until?: string | null;
  tag_slugs?: string[];
  account_id?: string | null;
  contact_id?: string | null;
  deal_id?: string | null;
  campaign_id?: string | null;
};

function parseDueDate(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw.trim() === "") return null;
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v}T12:00:00.000Z`;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw new Error("due_date must be YYYY-MM-DD or ISO timestamptz");
  }
  return d.toISOString();
}

/** hidden_until is editable at any status — the DB trigger auto-clears it on
 * any transition into todo/doing/review/stuck, so there's no status-gating to
 * replicate here (T#######). */
function parseHiddenUntil(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw.trim() === "") return null;
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v}T12:00:00.000Z`;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw new Error("hidden_until must be YYYY-MM-DD or ISO timestamptz");
  }
  return d.toISOString();
}

/**
 * PATCH /cockpit/api/tasks/[id] — full edit affordance.
 * Never patches status (stage RPCs only). Routing fields only in backlog/todo.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id) return jsonErr("id required", 400);
  const body = (await readJson<PatchBody>(request)) || {};

  const patch: Record<string, unknown> = {};
  if (body.title !== undefined) {
    const title = body.title.trim();
    if (!title) return jsonErr("title cannot be empty");
    patch.title = title;
  }
  if (body.description !== undefined) {
    patch.description = body.description?.trim() || null;
  }
  if (body.priority !== undefined) {
    const p = Number(body.priority);
    if (!Number.isInteger(p) || p < 1 || p > 5) {
      return jsonErr("priority must be an integer 1–5");
    }
    patch.priority = p;
  }
  if (body.domain !== undefined) {
    const chk = await domainCodeExists(auth.sb, String(body.domain));
    if (!chk.ok) {
      return jsonErr(
        `invalid domain "${body.domain}" — not in the domains catalog (${chk.codes.join(", ")})`,
      );
    }
    patch.domain = body.domain;
  }
  if (body.human_approval_to_close !== undefined) {
    patch.human_approval_to_close = Boolean(body.human_approval_to_close);
  }
  if (body.due_date !== undefined) {
    try {
      patch.due_date = parseDueDate(body.due_date);
    } catch (e) {
      return jsonErr(e instanceof Error ? e.message : String(e));
    }
  }
  if (body.hidden_until !== undefined) {
    try {
      patch.hidden_until = parseHiddenUntil(body.hidden_until);
    } catch (e) {
      return jsonErr(e instanceof Error ? e.message : String(e));
    }
  }

  // Project is always patchable (the operator re-points mis-routed tasks from any stage).
  // Assignee stays backlog/todo-only — a live claim/session is bound to it.
  let nextProjectId: string | null = null;
  if (body.project_id !== undefined) {
    const pid = body.project_id?.trim() || null;
    if (pid && !UUID_RE.test(pid)) return jsonErr("project_id must be a uuid");
    if (!pid) return jsonErr("project_id is required");
    patch.project_id = pid;
    nextProjectId = pid;
  }
  const assigneeKeys: string[] = [];
  if (body.assignee_type !== undefined || body.assignee_id !== undefined) {
    if (body.assignee_type === undefined || body.assignee_id === undefined) {
      return jsonErr("assignee_type and assignee_id must be sent together");
    }
    if (!EDITABLE_ASSIGNEE_TYPES.has(body.assignee_type)) {
      return jsonErr("assignee_type must be user or agent_runtime");
    }
    const aid = body.assignee_id.trim();
    if (!UUID_RE.test(aid)) return jsonErr("assignee_id must be a uuid");
    patch.assignee_type = body.assignee_type;
    patch.assignee_id = aid;
    assigneeKeys.push("assignee");
  }

  // Verifier (T#######): editable at any status; both null clears. The DB trigger
  // verifies the id exists, so a bad id surfaces as a 500 with its message.
  if (body.verifier_type !== undefined || body.verifier_id !== undefined) {
    const vt = body.verifier_type ?? null;
    const vi = body.verifier_id?.trim() || null;
    if ((vt === null) !== (vi === null)) {
      return jsonErr("verifier_type and verifier_id must be sent together (or both null)");
    }
    if (vt !== null && !EDITABLE_ASSIGNEE_TYPES.has(vt)) {
      return jsonErr("verifier_type must be user or agent_runtime");
    }
    if (vi !== null && !UUID_RE.test(vi)) return jsonErr("verifier_id must be a uuid");
    patch.verifier_type = vt;
    patch.verifier_id = vi;
  }

  // Reviewer (T#######): same shape as verifier; editable at any status.
  if (body.reviewer_type !== undefined || body.reviewer_id !== undefined) {
    const rt = body.reviewer_type ?? null;
    const ri = body.reviewer_id?.trim() || null;
    if ((rt === null) !== (ri === null)) {
      return jsonErr("reviewer_type and reviewer_id must be sent together (or both null)");
    }
    if (rt !== null && !EDITABLE_ASSIGNEE_TYPES.has(rt)) {
      return jsonErr("reviewer_type must be user or agent_runtime");
    }
    if (ri !== null && !UUID_RE.test(ri)) return jsonErr("reviewer_id must be a uuid");
    patch.reviewer_type = rt;
    patch.reviewer_id = ri;
  }

  const wantsTags = Array.isArray(body.tag_slugs);
  const wantsLinks =
    body.account_id !== undefined ||
    body.contact_id !== undefined ||
    body.deal_id !== undefined ||
    body.campaign_id !== undefined;

  if (Object.keys(patch).length === 0 && !wantsTags && !wantsLinks) {
    return jsonErr("nothing to update");
  }

  try {
    const { data: current, error: readErr } = await auth.sb
      .from("tasks")
      .select("status, project_id")
      .eq("id", id)
      .maybeSingle<{ status: string; project_id: string | null }>();
    if (readErr) throw new Error(readErr.message);
    if (!current) return jsonErr("task not found", 404);

    if (assigneeKeys.length) {
      if (!ROUTING_EDITABLE_STATUSES.has(current.status)) {
        return jsonErr(
          `cannot change assignee on a task in "${current.status}" — ` +
            `assignee is fixed once the task leaves todo, so a live agent session ` +
            `cannot be re-pointed underneath itself`,
          409,
        );
      }

      // A well-formed uuid is not a real assignee. `assignee_id` is what the
      // dispatch trigger resolves the `%-drain` job from
      // (trg_tasks_dispatch_on_todo), so an id that is not an ENABLED runtime
      // this user owns produces a task that promotes and then silently never
      // runs — no error anywhere, just a card that sits in todo forever.
      // ops_agent_runtime_list is owner-scoped by auth.uid(), so an id missing
      // from it is either another owner's or nonexistent; both are refused.
      if (patch.assignee_type === "agent_runtime") {
        const { data: runtimes, error: rtErr } = await auth.sb.rpc(
          "ops_agent_runtime_list",
          {},
        );
        if (rtErr) throw new Error(rtErr.message);
        const rt = (
          (runtimes ?? []) as Array<{ id: string; enabled: boolean }>
        ).find((r) => r.id === patch.assignee_id);
        if (!rt) return jsonErr("unknown agent runtime", 400);
        if (rt.enabled === false) {
          return jsonErr(
            "that agent runtime is disabled — a task assigned to it would never be dispatched",
            400,
          );
        }
      }
    }

    const projectChanged =
      nextProjectId !== null && nextProjectId !== current.project_id;

    let task: Task | null = null;
    if (Object.keys(patch).length) {
      const { data, error } = await auth.sb
        .from("tasks")
        .update(patch)
        .eq("id", id)
        .select("*")
        .maybeSingle<Task>();
      if (error) throw new Error(error.message);
      if (!data) return jsonErr("task not found", 404);
      task = data;
    } else {
      const { data, error } = await auth.sb
        .from("tasks")
        .select("*")
        .eq("id", id)
        .maybeSingle<Task>();
      if (error) throw new Error(error.message);
      if (!data) return jsonErr("task not found", 404);
      task = data;
    }

    if (wantsTags) {
      const slugs = [
        ...new Set(
          (body.tag_slugs ?? [])
            .map((s) => String(s).trim())
            .filter(Boolean),
        ),
      ];
      const { error: delErr } = await auth.sb
        .from("task_tag_links")
        .delete()
        .eq("task_id", id);
      if (delErr) throw new Error(delErr.message);
      if (slugs.length) {
        const { data: tagDefs, error: tagErr } = await auth.sb
          .from("task_tags")
          .select("id, slug")
          .in("slug", slugs);
        if (tagErr) throw new Error(tagErr.message);
        const bySlug = new Map(
          ((tagDefs ?? []) as { id: string; slug: string }[]).map((t) => [
            t.slug,
            t.id,
          ]),
        );
        const unknown = slugs.filter((s) => !bySlug.has(s));
        if (unknown.length) {
          return jsonErr(`unknown tag_slugs: ${unknown.join(", ")}`);
        }
        const { error: insErr } = await auth.sb.from("task_tag_links").insert(
          slugs.map((slug) => ({
            task_id: id,
            tag_id: bySlug.get(slug)!,
          })),
        );
        if (insErr) throw new Error(insErr.message);
      }
    }

    // Project change → account/deal always follow the project (stale links cleared).
    // Same-request account_id/deal_id are ignored so an Edit form save cannot
    // re-apply the previous project's links. Tweak account/deal on a later save.
    // Contact (like campaign) has no project FK to cascade from, so an explicit
    // contact_id in the same PATCH still applies even when the project changed.
    if (projectChanged && nextProjectId) {
      await syncTaskLinksFromProject(auth.sb, id, nextProjectId);
      if (body.contact_id !== undefined) {
        const ctid = body.contact_id?.trim() || null;
        if (ctid && !UUID_RE.test(ctid)) return jsonErr("contact_id must be a uuid");
        await replaceTaskLink(auth.sb, id, "contact", ctid);
      }
      if (body.campaign_id !== undefined) {
        const cid = body.campaign_id?.trim() || null;
        if (cid && !UUID_RE.test(cid)) return jsonErr("campaign_id must be a uuid");
        await replaceTaskLink(auth.sb, id, "campaign", cid);
      }
    } else if (wantsLinks) {
      for (const item of EDITABLE_LINK_TYPES) {
        const raw =
          item === "account"
            ? body.account_id
            : item === "contact"
              ? body.contact_id
              : item === "deal"
                ? body.deal_id
                : body.campaign_id;
        if (raw === undefined) continue;
        const linkId = raw?.trim() || null;
        const key = `${item}_id`;
        if (linkId && !UUID_RE.test(linkId)) {
          return jsonErr(`${key} must be a uuid`);
        }
        await replaceTaskLink(auth.sb, id, item, linkId);
      }
    }

    return jsonOk({ ok: true, task });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
