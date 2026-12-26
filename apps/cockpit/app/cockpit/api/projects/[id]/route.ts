import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import { applyOneField } from "@/lib/api/entityWrite";
import { domainCodeExists } from "@/lib/domains";
import {
  PROJECT_CLASSIFICATION_VALUES,
  PROJECT_CLOSE_OUT_STATUSES,
  PROJECT_DISPATCH_MODES,
  PROJECT_EDITABLE_FIELDS,
  PROJECT_STATUS_VALUES,
  PROJECT_TYPE_VALUES,
  PROJECT_WORK_VIEWS,
  filterProjectWorkTasks,
  type ProjectDetail,
  type ProjectLinkedAgent,
  type ProjectTrigger,
  type ProjectWorkView,
} from "@/lib/projects";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /cockpit/api/projects/[id] — backing data for the project drawer
 * (rollout 7c-0a, spec §8.4.1): related tasks / deals / account / notes /
 * activities / work items, the runtime-binding panel, and the health block.
 *
 * All of it comes from `cockpit_project_detail` (SECURITY DEFINER, session JWT
 * + an explicit owner predicate — not a PAT), so the related-item predicates —
 * in particular the PLURAL `'projects'` literal `entity_notes` requires (E28) —
 * live in exactly one place.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  if (!UUID_RE.test(id.trim())) return jsonErr("id must be a uuid", 400);

  const url = new URL(request.url);
  const workViewRaw = (url.searchParams.get("work_view") || "").toLowerCase();
  const workView: ProjectWorkView | null = (
    PROJECT_WORK_VIEWS as readonly string[]
  ).includes(workViewRaw)
    ? (workViewRaw as ProjectWorkView)
    : null;

  try {
    const { data, error } = await auth.sb.rpc("cockpit_project_detail", {
      p_project_id: id.trim(),
    });
    if (error) throw new Error(error.message);
    const detail = (data ?? null) as ProjectDetail | null;
    if (!detail || detail.ok === false) {
      return jsonErr(detail?.error === "not_found" ? "not_found" : "project not found", 404);
    }

    // The open `project_delete_log` row, if this project was soft-deleted
    // (7c-0c). It is read here rather than in `cockpit_project_detail` because
    // the RPC shipped in 7c-0a, before the log table existed, and re-defining a
    // 200-line function to add one lookup is a much larger regression surface
    // than the lookup. RLS on `project_delete_log` mirrors `projects`
    // (is_owner / is_admin / pat_has('projects:read'|'projects:write')), so the
    // session JWT reads it under the same predicate as everything else here.
    //
    // Without this, a soft-deleted project renders as an ordinary `cancelled`
    // one and the cull is neither visible nor reversible from the drawer —
    // which is not a soft delete at all (D24).
    const { data: cullRow, error: cullErr } = await auth.sb
      .from("project_delete_log")
      .select("id, prior_status, reason, deleted_by, deleted_at, child_counts")
      .eq("project_id", id.trim())
      .is("reverted_at", null)
      .order("deleted_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (cullErr) throw new Error(cullErr.message);

    // Resolve campaign display name for the Related → Campaign pill without
    // widening cockpit_project_detail (same pattern as the cull-log lookup).
    const project = { ...(detail.project || {}) } as ProjectDetail["project"] & {
      campaign_name?: string | null;
    };
    const campaignId =
      typeof project.campaign_id === "string" && project.campaign_id
        ? project.campaign_id
        : null;
    if (campaignId) {
      const { data: camp } = await auth.sb
        .from("campaigns")
        .select("name")
        .eq("id", campaignId)
        .limit(1)
        .maybeSingle();
      if (camp?.name) project.campaign_name = String(camp.name);
    }

    // Agents tab inventory. Same enrichment pattern as cull/campaign_name:
    // keep cockpit_project_detail small, compose here from SECURITY DEFINER
    // RPCs (ops schema is not PostgREST-exposed).
    //
    // Two link axes:
    //   1. default work-channel runtime — projects.default_runtime_id (1:1)
    //   2. agents linked via job_definitions.project_id → primary_runtime_id
    //
    // (2) needs project_id on ops_job_runtime_binds (migration 20260813004717).
    const binding = detail.binding;
    const projectId = id.trim();
    const defaultRuntimeId =
      (binding?.runtime_id && String(binding.runtime_id)) ||
      (typeof project.default_runtime_id === "string" && project.default_runtime_id
        ? project.default_runtime_id
        : null);

    const [{ data: runtimeRows, error: rtErr }, { data: bindRows, error: bindErr }] =
      await Promise.all([
        auth.sb.rpc("ops_agent_runtime_list", {}),
        auth.sb.rpc("ops_job_runtime_binds", {}),
      ]);
    if (rtErr) throw new Error(rtErr.message);
    if (bindErr) throw new Error(bindErr.message);

    type RuntimeRow = {
      id?: string;
      name?: string | null;
      runtime?: string | null;
      enabled?: boolean;
    };
    type BindRow = {
      name?: unknown;
      enabled?: unknown;
      primary_runtime_id?: unknown;
      project_id?: unknown;
      trigger_mode?: unknown;
      schedule_cron?: unknown;
      runtime_name?: unknown;
      runtime_type?: unknown;
      runtime_enabled?: unknown;
    };

    const runtimes = (Array.isArray(runtimeRows) ? runtimeRows : []).filter(
      (r): r is RuntimeRow => Boolean(r && typeof r === "object"),
    );
    const runtimeById = new Map(
      runtimes
        .filter((r) => typeof r.id === "string" && r.id)
        .map((r) => [String(r.id), r] as const),
    );
    const binds = (Array.isArray(bindRows) ? bindRows : []).filter(
      (r): r is BindRow => Boolean(r && typeof r === "object"),
    );

    const routeJob = binding?.job_name ? String(binding.job_name) : null;
    const agentsById = new Map<string, ProjectLinkedAgent>();

    function ensureAgent(
      runtimeId: string,
      hints?: {
        name?: string | null;
        kind?: string | null;
        enabled?: boolean | null;
      },
    ): ProjectLinkedAgent {
      const existing = agentsById.get(runtimeId);
      if (existing) return existing;
      const rt = runtimeById.get(runtimeId);
      const agent: ProjectLinkedAgent = {
        id: runtimeId,
        name: rt?.name ?? hints?.name ?? null,
        kind:
          (typeof rt?.runtime === "string" ? rt.runtime : null) ??
          hints?.kind ??
          null,
        enabled:
          rt != null
            ? rt.enabled === true
            : hints?.enabled === true,
        is_default: runtimeId === defaultRuntimeId,
        jobs: [],
      };
      agentsById.set(runtimeId, agent);
      return agent;
    }

    // Seed the default agent even when it has no jobs yet.
    if (defaultRuntimeId) {
      ensureAgent(defaultRuntimeId, {
        name: binding?.runtime_name ?? null,
        enabled: binding?.runtime_enabled ?? null,
      });
    }

    for (const row of binds) {
      const runtimeId =
        typeof row.primary_runtime_id === "string" && row.primary_runtime_id
          ? row.primary_runtime_id
          : null;
      if (!runtimeId) continue;

      const jobProjectId =
        typeof row.project_id === "string" && row.project_id
          ? row.project_id
          : null;
      const isProjectJob = jobProjectId === projectId;
      const isDefaultRuntimeJob = runtimeId === defaultRuntimeId;
      // Only surface jobs that belong to this project OR run on its default
      // work-channel runtime. Other fleet jobs on other runtimes stay out.
      if (!isProjectJob && !isDefaultRuntimeJob) continue;

      const name = String(row.name ?? "");
      if (!name) continue;

      const agent = ensureAgent(runtimeId, {
        name: typeof row.runtime_name === "string" ? row.runtime_name : null,
        kind: typeof row.runtime_type === "string" ? row.runtime_type : null,
        enabled:
          row.runtime_enabled == null ? null : row.runtime_enabled === true,
      });

      // Prefer the project link when a job is both on the default runtime and
      // owned by this project — one row, richer label.
      const link: ProjectTrigger["link"] = isProjectJob ? "project" : "runtime";
      // Avoid duplicating the same job name if both axes somehow match twice.
      if (agent.jobs.some((j) => j.name === name)) continue;

      agent.jobs.push({
        name,
        enabled: row.enabled === true,
        trigger_mode:
          typeof row.trigger_mode === "string" ? row.trigger_mode : null,
        schedule_cron:
          typeof row.schedule_cron === "string" ? row.schedule_cron : null,
        satisfies_route: Boolean(routeJob && name === routeJob),
        link,
      });
    }

    const agents = [...agentsById.values()]
      .map((a) => ({
        ...a,
        jobs: a.jobs.slice().sort((x, y) => {
          if (x.satisfies_route !== y.satisfies_route) {
            return x.satisfies_route ? -1 : 1;
          }
          if (x.link !== y.link) return x.link === "project" ? -1 : 1;
          if (x.enabled !== y.enabled) return x.enabled ? -1 : 1;
          return x.name.localeCompare(y.name);
        }),
      }))
      .sort((a, b) => {
        if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return (a.name || a.id).localeCompare(b.name || b.id);
      });

    const defaultAgent = agents.find((a) => a.is_default) ?? null;
    const agent = defaultAgent
      ? {
          id: defaultAgent.id,
          name: defaultAgent.name,
          kind: defaultAgent.kind,
          enabled: defaultAgent.enabled,
        }
      : null;
    const triggers = defaultAgent?.jobs.filter((j) => j.link === "runtime") ?? [];

    const relatedTasks = detail.related?.tasks ?? [];
    const workTasks = workView
      ? filterProjectWorkTasks(relatedTasks, workView)
      : undefined;

    return jsonOk({
      ok: true,
      project,
      related: detail.related,
      binding: detail.binding,
      health: detail.health,
      // W3 §G.1 governed payload (pass-through; absent pre-migration)
      pulse: detail.pulse ?? null,
      schedules: detail.schedules ?? [],
      immediate_tasks: detail.immediate_tasks ?? [],
      workflows: detail.workflows ?? { templates: [], active: [] },
      governing_skills: detail.governing_skills ?? [],
      history: detail.history ?? [],
      dispatched_work: detail.dispatched_work ?? [],
      work_view: workView,
      ...(workTasks ? { work_tasks: workTasks } : {}),
      agents,
      agent,
      triggers,
      cull: cullRow
        ? {
            log_id: cullRow.id,
            prior_status: cullRow.prior_status,
            reason: cullRow.reason,
            deleted_by: cullRow.deleted_by,
            deleted_at: cullRow.deleted_at,
            child_counts: cullRow.child_counts ?? {},
          }
        : null,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

type PatchBody = Record<string, unknown>;

/**
 * PATCH /cockpit/api/projects/[id] — the drawer's field editors.
 *
 * Mirrors the tasks-drawer PATCH pattern exactly (see
 * app/cockpit/api/tasks/[id]/route.ts): a scoped, server-side allow-list, NOT a
 * generic passthrough. An unknown or denied key is rejected outright and named
 * in the error — it is never silently dropped, because a silent drop reads to
 * the caller as a successful write.
 *
 * Why the deny side is load-bearing, not ceremony: the generic entity route
 * (`/cockpit/api/entities/projects/:id`) forwards any column to
 * `apply_field_write`, whose protected list covers `slug` but NOT
 * `dispatch_mode` / `default_runtime_id`. Those two carry a two-sided invariant
 * (D17) and belong to 7c-iv's binding pass, so this surface refuses them here
 * rather than inheriting the passthrough. The DB backstops both regardless —
 * `projects_dispatch_mode_validate_biu` validates the invariant at write and
 * `trg_projects_forbid_slug_change` rejects a slug change — so a bypass fails
 * at the database, not merely at this route.
 *
 * ---------------------------------------------------------------------------
 * TWO WRITE PATHS, and the split is deliberate (2026-08-09, task dce44e94)
 * ---------------------------------------------------------------------------
 * Value fields go through `apply_field_write` (src `'human'`, actor = the
 * session user id) — the provenance chokepoint. A direct `.update()`, which is
 * what this route used to do for everything, changes the value and leaves
 * `field_provenance` naming whichever agent last touched the column; the
 * `record_field_history` trigger then copies that STALE provenance into the
 * audit row's `source`. So the operator closing a project out by hand was recorded as
 * `system` — or, worse, as the extraction agent that set the field months ago.
 * The task's requirement that close-out "land with provenance" is exactly this
 * fix. Proven end-to-end in `tests/sql/project-close-out-assertions.sql` C8.
 *
 * The runtime-binding PAIR (`default_runtime_id` + `dispatch_mode`) keeps the
 * single atomic `.update()`. It is not an exception for convenience:
 * `trg_projects_dispatch_mode_validate` validates the two AS A PAIR on UPDATE OF
 * either column, and `apply_field_write` writes one column at a time — so
 * routing the pair through it would raise mid-write on a half-set pair. This is
 * the same reason `c_project_backfill` excludes both from the merge backfill.
 *
 * Consequence, stated rather than hidden: a multi-field save is no longer
 * all-or-nothing. One field can fail (a bad cast, a CHECK) while the others
 * land, so the response carries `updated` AND `failed`, and the form shows
 * both. That is the same contract the generic entity route already has.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!id?.trim()) return jsonErr("id required", 400);
  if (!UUID_RE.test(id.trim())) return jsonErr("id must be a uuid", 400);

  const body = (await readJson<PatchBody>(request)) || {};
  // Accept either a flat body or `{ fields: {...} }` (the shape the generic
  // entity editor posts), so one form component can drive both.
  const raw =
    body.fields && typeof body.fields === "object" && !Array.isArray(body.fields)
      ? (body.fields as PatchBody)
      : body;

  const allowed = new Set<string>(PROJECT_EDITABLE_FIELDS);
  const denied = Object.keys(raw).filter((k) => !allowed.has(k));
  if (denied.length) {
    return jsonErr(
      `field(s) not editable on this surface: ${denied.join(", ")} — ` +
        `allowed: ${PROJECT_EDITABLE_FIELDS.join(", ")}. ` +
        `slug is the wiki sync join key; id/owner_user_id/kind/sow_version_id ` +
        `are identity and automation state.`,
      400,
    );
  }

  const patch: Record<string, unknown> = {};

  if ("name" in raw) {
    const name = String(raw.name ?? "").trim();
    if (!name) return jsonErr("name cannot be empty");
    patch.name = name;
  }
  if ("status" in raw) {
    const status = String(raw.status ?? "").trim();
    if (!(PROJECT_STATUS_VALUES as readonly string[]).includes(status)) {
      return jsonErr(
        `invalid status — allowed: ${PROJECT_STATUS_VALUES.join(", ")}`,
      );
    }
    patch.status = status;
  }
  if ("classification" in raw) {
    const v = raw.classification;
    if (v === null || v === "") {
      patch.classification = null;
    } else {
      const c = String(v).trim();
      if (!(PROJECT_CLASSIFICATION_VALUES as readonly string[]).includes(c)) {
        return jsonErr(
          `invalid classification — allowed: ${PROJECT_CLASSIFICATION_VALUES.join(", ")}`,
        );
      }
      patch.classification = c;
    }
  }

  // W1 org spine — parent / type / domain (human-owned; domain never agent-written).
  if ("project_type" in raw) {
    const v = raw.project_type;
    if (v === null || v === "") {
      patch.project_type = null;
    } else {
      const t = String(v).trim();
      if (!(PROJECT_TYPE_VALUES as readonly string[]).includes(t)) {
        return jsonErr(
          `invalid project_type — allowed: ${PROJECT_TYPE_VALUES.join(", ")}, or blank`,
        );
      }
      patch.project_type = t;
    }
  }
  if ("domain" in raw) {
    const v = raw.domain;
    if (v === null || v === "") {
      patch.domain = null;
    } else {
      const d = String(v).trim();
      const chk = await domainCodeExists(auth.sb, d);
      if (!chk.ok) {
        return jsonErr(
          `invalid domain — allowed: ${chk.codes.join(", ")}, or blank`,
        );
      }
      patch.domain = d;
    }
  }
  if ("parent_id" in raw) {
    const v = raw.parent_id;
    if (v === null || v === "") {
      patch.parent_id = null;
    } else {
      const pid = String(v).trim();
      if (!UUID_RE.test(pid)) return jsonErr("parent_id must be a uuid or null");
      if (pid === id.trim()) {
        return jsonErr("parent_id cannot reference self");
      }
      const { data: found, error: pErr } = await auth.sb
        .from("projects")
        .select("id")
        .eq("id", pid)
        .maybeSingle<{ id: string }>();
      if (pErr) return jsonErr(pErr.message, 500);
      if (!found) return jsonErr(`no project with id ${pid}`);
      patch.parent_id = pid;
    }
  }

  // All four account FKs, same treatment. `account_id` is the SOLD-TO — the
  // party that contracted us; `client_account_id` is the frozen predecessor
  // (still written by the wiki sync, semantics frozen — see the COMMENT in
  // 20260809174600); `end_customer_account_id` is who the work is actually FOR
  // and `bill_to_account_id` is who receives the invoice.
  //
  // NULL on a party column is not "unknown" — it is the positive assertion
  // "same as sold-to" (20260809174600 §2). So clearing one is a real semantic
  // edit, which is why it is accepted explicitly rather than being treated as
  // an empty field to skip.
  //
  // Each id is resolved before writing so a bad one fails as a readable 400
  // here rather than as a raw FK violation from Postgres.
  for (const key of [
    "account_id",
    "client_account_id",
    "end_customer_account_id",
    "bill_to_account_id",
  ] as const) {
    if (!(key in raw)) continue;
    const v = raw[key];
    if (v === null || v === "") {
      patch[key] = null;
      continue;
    }
    const acct = String(v).trim();
    if (!UUID_RE.test(acct)) return jsonErr(`${key} must be a uuid or null`);
    const { data: found, error: acctErr } = await auth.sb
      .from("accounts")
      .select("id")
      .eq("id", acct)
      .maybeSingle<{ id: string }>();
    if (acctErr) return jsonErr(acctErr.message, 500);
    if (!found) return jsonErr(`no account with id ${acct}`);
    patch[key] = acct;
  }

  // deal_id / campaign_id — an existing record is LINKED here; neither is
  // minted. Resolved against its own table for the same reason as the accounts
  // above, and because a uuid that happens to be a valid deal id is the one
  // wrong value a FK cannot catch.
  for (const [key, table] of [
    ["deal_id", "deals"],
    ["campaign_id", "campaigns"],
  ] as const) {
    if (!(key in raw)) continue;
    const v = raw[key];
    if (v === null || v === "") {
      patch[key] = null;
      continue;
    }
    const rid = String(v).trim();
    if (!UUID_RE.test(rid)) return jsonErr(`${key} must be a uuid or null`);
    const { data: found, error: relErr } = await auth.sb
      .from(table)
      .select("id")
      .eq("id", rid)
      .maybeSingle<{ id: string }>();
    if (relErr) return jsonErr(relErr.message, 500);
    if (!found) return jsonErr(`no ${table.slice(0, -1)} with id ${rid}`);
    patch[key] = rid;
  }

  // ---- runtime binding (D17) -------------------------------------------
  // `default_runtime_id` + `dispatch_mode` are a PAIR, and the pair's validity
  // is the database's call, not this route's: `trg_projects_dispatch_mode_validate`
  // rejects a declared mode with no runtime, a disabled runtime, and a
  // runtime/mode combination with no enabled job — each with a message naming
  // the specific reason. This route therefore checks SHAPE only and lets that
  // trigger speak; re-deriving its rules here would be a second enumeration
  // that goes stale the moment a job's trigger_mode changes.
  //
  // The one thing worth catching early is the ordering trap: clearing the
  // runtime while leaving a mode declared. That is a legal-looking PATCH that
  // the trigger rejects, and naming it here is friendlier than a raise.
  if ("dispatch_mode" in raw) {
    const v = raw.dispatch_mode;
    if (v === null || v === "") {
      patch.dispatch_mode = null;
    } else {
      const mode = String(v).trim();
      if (!(PROJECT_DISPATCH_MODES as readonly string[]).includes(mode)) {
        return jsonErr(
          `invalid dispatch_mode — allowed: ${PROJECT_DISPATCH_MODES.join(", ")}, or blank for undeclared`,
        );
      }
      patch.dispatch_mode = mode;
    }
  }
  if ("default_runtime_id" in raw) {
    const v = raw.default_runtime_id;
    if (v === null || v === "") {
      patch.default_runtime_id = null;
    } else {
      const rt = String(v).trim();
      if (!UUID_RE.test(rt)) {
        return jsonErr("default_runtime_id must be a uuid or null");
      }
      patch.default_runtime_id = rt;
    }
  }
  // Unbinding while a mode stays declared on the row: legal-looking PATCH, but
  // the trigger refuses it. Only reachable when the caller cleared the runtime
  // and said nothing about the mode — clearing both together is fine.
  if (patch.default_runtime_id === null && !("dispatch_mode" in raw)) {
    const { data: cur } = await auth.sb
      .from("projects")
      .select("dispatch_mode")
      .eq("id", id.trim())
      .maybeSingle<{ dispatch_mode: string | null }>();
    if (cur?.dispatch_mode) {
      return jsonErr(
        `cannot clear default_runtime_id while dispatch_mode is '${cur.dispatch_mode}' — ` +
          `a declared mode requires a bound runtime (D17). Clear the mode in the same save, ` +
          `or bind a different runtime.`,
      );
    }
  }
  for (const key of ["start_date", "end_date"] as const) {
    if (key in raw) {
      const v = raw[key];
      if (v === null || v === "") {
        patch[key] = null;
      } else {
        const s = String(v).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) {
          return jsonErr(`${key} must be a YYYY-MM-DD date or null`);
        }
        patch[key] = s;
      }
    }
  }
  if ("repo_url" in raw) {
    const v = raw.repo_url;
    if (v === null || v === "") {
      patch.repo_url = null;
    } else {
      const s = String(v).trim();
      if (!/^https?:\/\//i.test(s)) {
        return jsonErr("repo_url must be an http(s) URL or null");
      }
      patch.repo_url = s;
    }
  }

  if (Object.keys(patch).length === 0) return jsonErr("nothing to update");

  try {
    // Read the current row under the session JWT FIRST. Two jobs:
    //   1. Authorization. `apply_field_write` is SECURITY DEFINER and does not
    //      consult the `projects` RLS policy, so without this a row the caller
    //      cannot see would still be writable. `projects_select` and
    //      `projects_update` carry the same predicate
    //      (is_owner() OR is_admin() OR pat_has('projects:*')), so gating on a
    //      successful SELECT reproduces the previous boundary exactly — it is
    //      not a narrowing or a widening.
    //   2. Close-out coherence needs the values NOT being written this time
    //      (a status-only save still has to see the stored end_date).
    const { data: current, error: curErr } = await auth.sb
      .from("projects")
      .select("id, status, start_date, end_date")
      .eq("id", id.trim())
      .maybeSingle<{
        id: string;
        status: string | null;
        start_date: string | null;
        end_date: string | null;
      }>();
    if (curErr) throw new Error(curErr.message);
    if (!current) return jsonErr("project not found or not writable", 404);

    // ---- close-out coherence -------------------------------------------
    // A project moved to a terminal status without an end date is the specific
    // half-closed row that makes "which projects actually finished, and when?"
    // unanswerable — and `end_date` is what every downstream report buckets on.
    // Checked against the merged view (this patch over the stored row), so
    // setting status and end_date in one save passes and setting status alone
    // on a row that already has one also passes.
    const nextStatus =
      ("status" in patch ? (patch.status as string | null) : current.status) ?? null;
    const nextEnd =
      ("end_date" in patch ? (patch.end_date as string | null) : current.end_date) ??
      null;
    const nextStart =
      ("start_date" in patch
        ? (patch.start_date as string | null)
        : current.start_date) ?? null;
    // Gated on "is this patch MOVING the project to a terminal status", not on
    // "is it terminal afterwards". Otherwise editing the repo URL of a project
    // that was cancelled years ago without an end date would be refused for a
    // field the caller never touched — the check would stop being a close-out
    // guard and start being a data-quality tax on unrelated edits. Existing
    // half-closed rows are fixed by closing them out properly, not by blocking
    // every other write to them.
    const closing =
      "status" in patch &&
      PROJECT_CLOSE_OUT_STATUSES.some((s) => s.value === nextStatus);

    if (closing && !nextEnd) {
      return jsonErr(
        `status "${nextStatus}" is a close-out and needs an end date — set ` +
          `end_date in the same save. A terminal status with no end_date leaves ` +
          `the project closed but undateable, which is what every downstream ` +
          `report buckets on.`,
      );
    }
    // Same gating: only judge the dates when this patch is actually setting one
    // of them. A pre-existing inverted pair is bad data to fix, not a reason to
    // refuse an unrelated save.
    const touchingDates = "start_date" in patch || "end_date" in patch;
    if (touchingDates && nextStart && nextEnd && nextEnd < nextStart) {
      return jsonErr(
        `end_date (${nextEnd}) is before start_date (${nextStart}) — refusing ` +
          `to record a project that ended before it began.`,
      );
    }

    // ---- write path 1: the runtime-binding PAIR, atomically ---------------
    // Must precede the field writes: `trg_projects_dispatch_mode_validate`
    // rejects a half-set pair, and a rejection AFTER the value fields had
    // landed would leave a partially-applied save whose error names the one
    // thing that did NOT change.
    const bindingPatch: Record<string, unknown> = {};
    for (const key of ["default_runtime_id", "dispatch_mode"] as const) {
      if (key in patch) bindingPatch[key] = patch[key];
    }
    if (Object.keys(bindingPatch).length) {
      const { data: bound, error: bindErr } = await auth.sb
        .from("projects")
        .update(bindingPatch)
        .eq("id", id.trim())
        .select("id")
        .maybeSingle();
      // The trigger's message is surfaced verbatim — it names the specific
      // reason (no runtime, disabled runtime, no enabled job for that mode)
      // and re-deriving it here would be a second enumeration that goes stale.
      if (bindErr) return jsonErr(bindErr.message, 400);
      if (!bound) return jsonErr("project not found or not writable", 404);
    }

    // ---- write path 2: every value field, through the provenance chokepoint
    const updated: string[] = Object.keys(bindingPatch);
    const failed: { field: string; error: string }[] = [];
    for (const [field, value] of Object.entries(patch)) {
      if (field in bindingPatch) continue;
      const res = await applyOneField(
        auth.sb,
        "projects",
        id.trim(),
        auth.user.id,
        field,
        value,
      );
      if (res.applied) updated.push(field);
      else {
        failed.push({
          field,
          error: res.error || res.reason || "write did not apply",
        });
      }
    }

    const { data, error } = await auth.sb
      .from("projects")
      .select("*")
      .eq("id", id.trim())
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return jsonErr("project not found or not writable", 404);

    // Nothing landed at all → 400, so the form does not report a save that did
    // not happen. A partial success stays 200 and carries `failed`.
    return jsonOk(
      {
        ok: failed.length === 0,
        project: data,
        updated,
        failed: failed.length ? failed : undefined,
      },
      { status: updated.length === 0 ? 400 : 200 },
    );
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
