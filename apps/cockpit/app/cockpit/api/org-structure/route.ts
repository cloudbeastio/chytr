import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import type { OrgStructurePayload } from "@/lib/orgStructure";

/**
 * GET /cockpit/api/org-structure — Org Structure page (§G.6 / W3a).
 *
 * One RPC (`cockpit_org_structure`) returns the flat tree + counts. The page
 * nests client-side. Does NOT fan out N per-project detail calls.
 *
 * Query: `?include_completed=1` → p_include_completed true (T#######).
 * Default excludes status=completed desks.
 */
export async function GET(req: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(req.url);
    const includeCompleted =
      url.searchParams.get("include_completed") === "1" ||
      url.searchParams.get("include_completed") === "true";

    const { data, error } = await auth.sb.rpc("cockpit_org_structure", {
      p_include_completed: includeCompleted,
    });
    if (error) throw new Error(error.message);
    const payload = (data ?? null) as OrgStructurePayload | null;
    if (!payload || payload.ok === false) {
      return jsonErr("org_structure unavailable", 500);
    }
    return jsonOk({
      root: payload.root ?? null,
      projects: Array.isArray(payload.projects) ? payload.projects : [],
      // scheduled + skills live (T#######); dispatched still degraded.
      degraded: payload.degraded ?? {
        scheduled: false,
        dispatched: true,
        skills: false,
      },
      include_completed: includeCompleted,
    });
  } catch (e) {
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}
