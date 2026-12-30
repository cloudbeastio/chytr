import { jsonErr, jsonOk, readJson, requireUser } from "@/lib/api/http";
import {
  checkMeetingSync,
  deleteOpsJob,
  listOpsJobs,
  setCronActive,
  setJobEnabled,
  upsertOpsJob,
  type OpsJobUpsertInput,
} from "@/lib/opsJobs";

/**
 * Job Control Surface (v1) — session-JWT route over the admin-gated ops job
 * control RPCs (mirrors the entities/[table] write route). The is_admin() gate
 * lives in the RPC, so a non-admin session returns the RPC's "admin only" error
 * as a 403 here.
 */

/** GET /cockpit/api/ops/jobs — both planes + master-tick status. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const jobs = await listOpsJobs(auth.sb);
    return jsonOk({ ok: true, jobs });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(msg, /admin only/i.test(msg) ? 403 : 500);
  }
}

type ToggleBody =
  | { plane: "A"; name: string; enabled: boolean }
  | { plane: "B"; jobname: string; active: boolean };

type UpsertBody = { action: "upsert" } & Partial<OpsJobUpsertInput>;
type DeleteBody = { action: "delete"; name: string };

type PostBody =
  | (ToggleBody & { action?: undefined })
  | UpsertBody
  | DeleteBody
  | { action: "check_meeting_sync" };

/**
 * POST /cockpit/api/ops/jobs
 *
 *   Toggle (no `action`, the pre-existing shape — unchanged):
 *     Plane A: { plane: "A", name, enabled }   → ops_job_set_enabled
 *     Plane B: { plane: "B", jobname, active }  → ops_cron_set_active (allowlist-gated)
 *
 *   Create/edit a plane-A definition (the operator, 2026-08-10 — *"a simple way for me
 *   to create job definitions for agent runtimes"*):
 *     { action: "upsert", name, command, … }   → ops_job_upsert
 *
 *   Hard-delete a plane-A routine (the operator, 2026-08-21 — clean out old rows):
 *     { action: "delete", name }               → ops_routine_delete
 *
 *   Count what the Notion meeting sync would save, saving nothing:
 *     { action: "check_meeting_sync" }         → notion-sync, dry run
 *
 * `action` discriminates so the existing toggle bodies keep working verbatim —
 * they carry no `action`, and an older client never sends one.
 *
 * Validation lives in the RPC, not here. It owns the vocabulary (trigger_mode,
 * the work_probe_fn shape, the scheduled-needs-a-cron rule) and its refusals
 * are written as sentences; re-deriving them client-side is how two
 * enumerations drift apart. This route only checks that the two genuinely
 * required fields are present, so an empty form fails as a readable 400 rather
 * than as a Postgres error.
 */
export async function POST(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const body = await readJson<PostBody>(request);
  if (!body) return jsonErr("body required", 400);

  if (body.action === "check_meeting_sync") {
    try {
      return jsonOk({ ok: true, check: await checkMeetingSync(auth.sb) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return jsonErr(msg, /admin only/i.test(msg) ? 403 : 400);
    }
  }

  if (body.action === "delete") {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return jsonErr("name required", 400);
    }
    try {
      const row = await deleteOpsJob(auth.sb, body.name.trim());
      return jsonOk({ ok: true, row });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/admin only/i.test(msg)) return jsonErr(msg, 403);
      return jsonErr(msg, 400);
    }
  }

  if (body.action === "upsert") {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return jsonErr("name required", 400);
    }
    if (typeof body.command !== "string" || !body.command.trim()) {
      return jsonErr(
        "command required — this is what the runtime actually runs, e.g. /heartbeat",
        400,
      );
    }
    try {
      const row = await upsertOpsJob(auth.sb, {
        ...body,
        name: body.name.trim(),
        command: body.command.trim(),
      });
      return jsonOk({ ok: true, row }, { status: row.created ? 201 : 200 });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/admin only/i.test(msg)) return jsonErr(msg, 403);
      // The RPC's own sentence, unedited — it names which rule fired.
      return jsonErr(msg, 400);
    }
  }

  if (body.plane !== "A" && body.plane !== "B") {
    return jsonErr('plane must be "A" or "B"', 400);
  }

  try {
    if (body.plane === "A") {
      if (typeof body.name !== "string" || !body.name.trim()) {
        return jsonErr("name required", 400);
      }
      if (typeof body.enabled !== "boolean") {
        return jsonErr("enabled (boolean) required", 400);
      }
      const row = await setJobEnabled(auth.sb, body.name.trim(), body.enabled);
      return jsonOk({ ok: true, row });
    }
    // plane B
    if (typeof body.jobname !== "string" || !body.jobname.trim()) {
      return jsonErr("jobname required", 400);
    }
    if (typeof body.active !== "boolean") {
      return jsonErr("active (boolean) required", 400);
    }
    const row = await setCronActive(auth.sb, body.jobname.trim(), body.active);
    return jsonOk({ ok: true, row });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // RPC RAISEs — "admin only" is a 403, allowlist/no-such-job are caller-facing 400s.
    if (/admin only/i.test(msg)) return jsonErr(msg, 403);
    return jsonErr(msg, 400);
  }
}
