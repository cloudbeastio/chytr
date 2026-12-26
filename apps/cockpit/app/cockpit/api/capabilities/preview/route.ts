import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import {
  PREVIEW_UNAVAILABLE_MESSAGE,
  type RoutePreviewResult,
} from "@/lib/capabilities/preview";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET — read-only capability_route_preview (§4.1, §6.2). Writes nothing. */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const capabilityKey = (url.searchParams.get("capability_key") ?? "").trim();
  const projectId = (url.searchParams.get("project_id") ?? "")
    .trim()
    .toLowerCase();
  const taskRaw = url.searchParams.get("task_id");
  const taskId = taskRaw?.trim().toLowerCase() ?? null;

  if (!capabilityKey || capabilityKey.length > 200) {
    return jsonErr("capability_key is required", 400);
  }
  if (!UUID_RE.test(projectId)) {
    return jsonErr("project_id must be a uuid", 400);
  }
  if (taskId && !UUID_RE.test(taskId)) {
    return jsonErr("task_id must be a uuid when provided", 400);
  }

  try {
    const { data, error } = await auth.sb.rpc("capability_route_preview", {
      p_capability_key: capabilityKey,
      p_project_id: projectId,
      p_task_id: taskId,
      p_viewer: auth.user.id,
    });

    if (error) {
      if (error.code === "42883") {
        return jsonOk({
          ok: true,
          unavailable: true,
          message: PREVIEW_UNAVAILABLE_MESSAGE,
          preview: null,
        });
      }
      if (error.code === "42501") {
        return jsonErr(error.message || "forbidden", 403);
      }
      throw new Error(error.message || "capability_route_preview failed");
    }

    return jsonOk({
      ok: true,
      preview: (data ?? null) as RoutePreviewResult | null,
    });
  } catch (e) {
    console.error("[capabilities/preview]", e);
    return jsonErr(e instanceof Error ? e.message : String(e), 500);
  }
}