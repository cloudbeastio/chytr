import { getDeliverablesHealth } from "@/lib/cbmainOps";
import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";

/**
 * GET /cockpit/api/deliverables-health — the deliverables success contract
 * (S1–S6), Files Phase 4. Sibling of `/cockpit/api/health` and
 * `/cockpit/api/pipeline-health`, kept self-contained for the same reason.
 *
 * Read-only: the underlying RPC is STABLE, so a page load never runs the S5
 * reaper and never mints an escalation.
 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  try {
    const deliverables_health = await getDeliverablesHealth(auth.sb);
    return jsonOk({ ok: true, deliverables_health });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
