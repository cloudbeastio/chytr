import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

type RuntimeRow = { id: string; name: string | null; enabled: boolean | null };
type Capability = { job_name: string | null; schedule_cron: string | null };

/**
 * GET /cockpit/api/runtimes/binding-options — the runtime-binding dropdown's
 * source (the operator, 2026-08-07: *"edit page also doesn't have a runtime binding
 * dropdown list"*).
 *
 * Every runtime, with **what each dispatch mode would actually resolve to** on
 * it. That second half is the point: `projects.dispatch_mode` carries a
 * two-sided invariant (D17), and `trg_projects_dispatch_mode_validate` refuses
 * a combination whose runtime has no enabled job for that mode — with a very
 * specific message. Live example:
 *
 *   Cockpit Builder   instant → cockpit-builder-drain   drain → (none)
 *   CoS - Daily       instant → (none)                  drain → daily-cos
 *   CCR Meetings      instant → meeting-ingest-note     drain → meeting-ingest-reconcile
 *   CCR Approvals     instant → (none)                  drain → (none)
 *
 * So "bind CoS - Daily, mode instant" is a guaranteed raise. Surfacing the
 * capability in the dropdown means the operator sees that before saving instead
 * of discovering it as an error — while the database still refuses it either
 * way, because the UI is not the boundary.
 *
 * Capability comes from `public.project_dispatch_capability(runtime, mode)` —
 * the same function the validating trigger calls. One RPC per runtime per mode
 * rather than a new SQL view: this is a settings dropdown over ~9 runtimes, and
 * a migration to save a round trip would be a DB-layer change for a UI
 * convenience.
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    // ops is not a PostgREST-exposed schema, so a direct .schema("ops") read
    // dies at the API layer regardless of RLS — go through the same
    // SECURITY DEFINER RPC every other runtime surface uses.
    const { data, error } = await auth.sb.rpc("ops_agent_runtime_list", {});
    if (error) throw new Error(error.message);

    const runtimes = ((Array.isArray(data) ? data : []) as RuntimeRow[])
      .slice()
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));

    const cap = async (id: string, mode: "instant" | "drain") => {
      const { data: rows, error: capErr } = await auth.sb.rpc(
        "project_dispatch_capability",
        { p_runtime_id: id, p_mode: mode },
      );
      if (capErr) return null;
      const row = (Array.isArray(rows) ? rows[0] : rows) as Capability | undefined;
      return row?.job_name ? row : null;
    };

    const options = await Promise.all(
      runtimes.map(async (r) => {
        const [instant, drain] = await Promise.all([cap(r.id, "instant"), cap(r.id, "drain")]);
        return {
          id: r.id,
          name: r.name,
          enabled: r.enabled === true,
          instant_job: instant?.job_name ?? null,
          drain_job: drain?.job_name ?? null,
          drain_cron: drain?.schedule_cron ?? null,
          // A disabled runtime satisfies neither mode, whatever its jobs say —
          // the trigger rejects it explicitly, so do not present it as usable.
          satisfiable:
            r.enabled === true
              ? [instant ? "instant" : null, drain ? "drain" : null].filter(Boolean)
              : [],
        };
      }),
    );

    return jsonOk({ ok: true, runtimes: options });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
