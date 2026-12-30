// Background jobs of a self-hosted install: list them, check the Notion one, ask to turn one on (T#######, T#######).
type Ctx = { args: Record<string, unknown>; serviceSb: any; actorRuntimeId?: string | null; patId?: string | null; patWorkspaceId?: string | null };
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const BACKGROUND_JOBS_TOOLS = {
  background_jobs_list: {
    scopes: ["work:read"],
    description: "Lists the background jobs of this install: what each does, whether it is on, its schedule, its last run and result, what it needs, and whether it spends money on a model or sends anything outside. set_up:false means node scripts/setup.mjs --jobs-only has not run. last_status covers the database step only; use cron_status for the answers of the functions it called. Read-only.",
    inputSchema: { type: "object", properties: {} },
    async run(ctx: Ctx) {
      const { data, error } = await ctx.serviceSb.rpc("background_jobs_list", {});
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
  meeting_sync_check: {
    scopes: ["work:read"],
    description:
      "Counts the Notion meeting notes a sync would save, and saves none of them. Run it before asking for notion-sync-poll to be turned on; the job cannot be turned on until a check has passed. Returns {ok:true, would_save, already_saved, waiting, newest} or {ok:false, error, message} naming the setting that is missing: the Notion key, the meetings database, a column, or the first admin.",
    inputSchema: { type: "object", properties: {} },
    async run(_ctx: Ctx) {
      const url = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
      const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      let res: Response;
      try {
        res = await fetch(`${url}/functions/v1/notion-sync`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({ dry_run: true }),
          signal: AbortSignal.timeout(120000),
        });
      } catch {
        return {
          ok: false,
          error: "check_failed",
          message: "The meeting sync function did not answer. Deploy notion-sync, then try again.",
        };
      }
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (body?.ok !== true) {
        return {
          ok: false,
          error: body?.error ?? "check_failed",
          message: body?.message ?? `The meeting sync function answered ${res.status}.`,
        };
      }
      const r = body.report;
      return {
        ok: true,
        would_save: r.missing_ready,
        already_saved: r.already_present,
        waiting: r.unready.no_summary + r.unready.settling,
        newest: r.would_save.slice(0, 5).map((n: any) => ({
          title: n.title,
          created_time: n.created_time,
        })),
      };
    },
  },
  background_job_propose: {
    scopes: ["approvals:write"],
    description: "Ask a person to turn on one background job. Creates one approval card (item_type background_job_enable) and changes nothing until an admin approves it; an agent cannot approve it. Returns {pending_approval:true, approval_id}; asking twice returns the same card; already_on:true when the job already runs. There is no tool to turn a job off: a person does that under Queues.",
    inputSchema: {
      type: "object",
      properties: {
        jobname: { type: "string", description: "jobname from background_jobs_list" },
        reason: { type: "string", description: "Why it should run now, for the person who decides" },
      },
      required: ["jobname", "reason"],
    },
    async run(ctx: Ctx) {
      const jobname = str(ctx.args.jobname);
      const reason = str(ctx.args.reason);
      if (!jobname || !reason) return { ok: false, error: "invalid_arguments", message: "jobname and reason are required" };
      const { data, error } = await ctx.serviceSb.rpc("background_job_propose", {
        p_jobname: jobname,
        p_reason: reason,
        p_workspace_id: ctx.patWorkspaceId ?? null,
        p_actor_runtime_id: ctx.actorRuntimeId ?? null,
      });
      if (error) return { ok: false, error: "rpc_failed", message: String(error.message ?? error) };
      return data;
    },
  },
};
