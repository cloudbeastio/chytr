import { listAgentRuntimes } from "@/lib/cbmain";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { isWorkspaceAdmin } from "@/lib/auth/workspaceAdmin";
import { listOpsJobs } from "@/lib/opsJobs";
import { createServiceRoleClient } from "@/lib/supabase/serviceRole";
import {
  deriveDispatchHealth,
  endpointHost,
  isUuid,
  routinesForRuntime,
  runtimeTypeLabel,
  workItemsForRuntime,
  type DerivedHealth,
  type DispatchRow,
  type WorkItemLite,
} from "@/lib/agentDetail";

/**
 * GET /cockpit/api/runtimes/[id]/summary — the header + "Related" data for
 * the agent detail view (T#######). The recent tasks/sessions feed stays on
 * `/sessions`; this route adds what the old Agents dropdown and the settings
 * row know about the runtime, plus cheap reads of what it is tied to:
 *
 *   runtime   — ops_agent_runtime_list (name, type, enabled, token on file,
 *               endpoint HOST only, created/updated).
 *   desk      — runtime_desk_project_id (same lookup as /sessions).
 *   projects  — projects whose default_runtime_id is this runtime.
 *   routines  — ops_routines_list plane A, primary or alternate binding
 *               (admin-only RPC; a member gets [] and `routines_hidden`).
 *   work_items— work_items_list filtered to claimed_by = this runtime.
 *   health    — dispatch_health + runtime_token_health. Both are
 *               service_role-only RPCs, so they run on the service client
 *               and only for a workspace admin; otherwise (or on any error)
 *               the same signal is derived from ops_dispatch_sessions_recent,
 *               which the session can read.
 *
 * Read-only. Every section degrades to empty on its own error, so one failed
 * read never blanks the page.
 */

type ProjectRow = { id: string; name: string; status: string | null };

type HealthPayload = {
  dispatch: Record<string, unknown> | null;
  token: Record<string, unknown> | null;
  derived: DerivedHealth;
  /** ok | auth_failing | no_secret | failing_other | failing | no_recent_dispatch */
  verdict: string;
};

function firstRuntime(data: unknown, id: string): Record<string, unknown> | null {
  // dispatch_health / runtime_token_health return { runtimes: [...] } (or a
  // bare array); accept either and pick this runtime's row.
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { runtimes?: unknown }).runtimes)
      ? ((data as { runtimes: unknown[] }).runtimes)
      : [];
  for (const r of list) {
    if (r && typeof r === "object" && (r as { runtime_id?: unknown }).runtime_id === id) {
      return r as Record<string, unknown>;
    }
  }
  return null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return jsonErr("id must be a uuid", 400);

  try {
    const runtimes = await listAgentRuntimes(auth.sb, { includeDisabled: true });
    const rt = runtimes.find((r) => r.id === id);
    if (!rt) return jsonErr("runtime not found", 404);

    const isAdmin = await isWorkspaceAdmin(auth.sb, auth.user.id);

    const [deskRes, projRes, wiRes, dispRes, jobs] = await Promise.all([
      auth.sb.rpc("runtime_desk_project_id", { p_runtime_id: id }),
      auth.sb
        .from("projects")
        .select("id, name, status")
        .eq("default_runtime_id", id)
        .order("name"),
      auth.sb.rpc("work_items_list", { p_limit: 1000, p_status: null }),
      auth.sb.rpc("ops_dispatch_sessions_recent", {
        p_limit: 400,
        p_owner_user_id: null,
        p_job_name: null,
        p_failed_only: false,
      }),
      isAdmin ? listOpsJobs(auth.sb).catch(() => null) : Promise.resolve(null),
    ]);

    // Desk: the runtime's own desk, else its single active default project.
    const projects = ((projRes.error ? [] : projRes.data) ?? []) as ProjectRow[];
    let desk: { id: string; name: string } | null = null;
    if (!deskRes.error && typeof deskRes.data === "string") {
      const hit = projects.find((p) => p.id === deskRes.data);
      if (hit) desk = { id: hit.id, name: hit.name };
      else {
        const { data: p } = await auth.sb
          .from("projects")
          .select("id, name")
          .eq("id", deskRes.data)
          .maybeSingle();
        if (p && typeof p.name === "string") desk = { id: p.id as string, name: p.name };
      }
    } else {
      const active = projects.filter((p) => p.status === "active");
      if (active.length === 1) desk = { id: active[0].id, name: active[0].name };
    }

    const workItems = wiRes.error
      ? []
      : workItemsForRuntime((wiRes.data ?? []) as WorkItemLite[], id).map((w) => ({
          id: w.id,
          short_id: w.short_id,
          kind: w.kind,
          status: w.status,
          session_url: w.session_url,
          branch: w.branch,
          source_kind: w.source_kind,
          source_ref: w.source_ref,
          updated_at: w.updated_at ?? w.created_at,
        }));

    const routines = jobs ? routinesForRuntime(jobs.plane_a, id) : [];

    // Health: service-role RPCs for admins, derived ledger read otherwise.
    const derived = deriveDispatchHealth(
      (dispRes.error ? [] : (dispRes.data ?? [])) as DispatchRow[],
      id,
      24,
    );
    let dispatch: Record<string, unknown> | null = null;
    let token: Record<string, unknown> | null = null;
    if (isAdmin) {
      try {
        const svc = createServiceRoleClient();
        const [d, t] = await Promise.all([
          svc.rpc("dispatch_health", {
            p_runtime_id: id,
            p_since_hours: 24,
            p_limit_per_runtime: 5,
            p_only_failing: false,
          }),
          svc.rpc("runtime_token_health", { p_runtime_id: id, p_since_hours: 168 }),
        ]);
        if (!d.error) dispatch = firstRuntime(d.data, id);
        if (!t.error) token = firstRuntime(t.data, id);
      } catch {
        /* no service key in this env — the derived summary stands in */
      }
    }
    const tokenVerdict =
      token && typeof token.verdict === "string" ? (token.verdict as string) : null;
    const health: HealthPayload = {
      dispatch,
      token,
      derived,
      verdict: tokenVerdict ?? derived.verdict,
    };

    return jsonOk({
      ok: true,
      runtime: {
        id: rt.id,
        name: rt.name,
        runtime: rt.runtime,
        runtime_label: runtimeTypeLabel(rt.runtime),
        enabled: rt.enabled !== false,
        has_token: rt.has_token ?? null,
        endpoint_host: endpointHost(rt.endpoint_url ?? null),
        created_at: rt.created_at ?? null,
        updated_at: rt.updated_at ?? null,
      },
      desk,
      projects: projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      routines: routines.map((r) => ({
        name: r.name,
        role: r.role,
        enabled: r.enabled,
        schedule_cron: r.schedule_cron,
        trigger_mode: r.trigger_mode,
        project_name: r.project_name,
        last_run_status: r.last_run_status,
        last_run_at: r.last_run_at,
      })),
      routines_hidden: !isAdmin,
      work_items: workItems,
      health,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
