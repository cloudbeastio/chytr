import { getJobLiveness } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/job-liveness — the WS-0 job-liveness + queue-depth monitor
 * surface (routine streaks · cron failures AND cron absence · queue depth/age).
 * Sibling of `/cockpit/api/pipeline-health`, kept self-contained for the same
 * reason: it reads a dedicated RPC rather than `cockpit_data`.
 *
 * Read-only. Nothing on this path enables a cron, drains a queue, or restarts
 * a worker — the monitor reports, it does not remediate.
 *
 * goose_health rows are the Goose thread-runner signals from the goose_health()
 * RPC (T#######, design §5.4, §6.6); empty for a non-admin.
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const job_liveness = await getJobLiveness(auth.sb);
    const { data, error } = await auth.sb.rpc("goose_health", {});
    const goose_health = error ? [] : gooseHealthRows(data);
    return jsonOk({ ok: true, job_liveness, goose_health });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}

function gooseHealthRows(data: unknown): { signal: string; value: unknown }[] {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return [];
  }
  return Object.entries(data).map(([key, value]) => ({ signal: key, value }));
}
