import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import { parseHistoryPage } from "@/lib/execution/types";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapRpcError(error: { code?: string; message?: string } | null): {
  message: string;
  status: number;
} {
  const message = error?.message || "task_history_page failed";
  if (error?.code === "42501") return { message, status: 403 };
  if (error?.code === "22023") return { message, status: 400 };
  return { message, status: 500 };
}

/** GET /cockpit/api/tasks/:id/history — keyset-paged activity (§4.4). */
export async function GET(
  request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const taskId = id.trim().toLowerCase();
  if (!UUID_RE.test(taskId)) {
    return jsonErr("invalid task id", 400);
  }

  const url = new URL(request.url);
  const beforeAt = url.searchParams.get("before_at");
  const beforeId = url.searchParams.get("before_id");
  if ((beforeAt && !beforeId) || (!beforeAt && beforeId)) {
    return jsonErr("before_at and before_id must be provided together", 400);
  }
  if (beforeAt && Number.isNaN(Date.parse(beforeAt))) {
    return jsonErr("before_at must be an ISO timestamp", 400);
  }

  const limitRaw = url.searchParams.get("limit");
  let p_limit = 50;
  if (limitRaw !== null && limitRaw !== "") {
    const n = Number(limitRaw);
    if (!Number.isFinite(n) || n < 1 || n > 100) {
      return jsonErr("limit must be between 1 and 100", 400);
    }
    p_limit = Math.floor(n);
  }

  const domains = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domains.ok) {
    return jsonErr(domains.message, 500);
  }
  const p_allowed_domains = domains.value;

  const { data, error } = await auth.sb.rpc("task_history_page", {
    p_task_id: taskId,
    p_before_at: beforeAt,
    p_before_id: beforeId,
    p_limit,
    p_viewer: null,
    p_allowed_domains,
  });
  if (error) {
    const mapped = mapRpcError(error);
    return jsonErr(mapped.message, mapped.status);
  }

  const page = parseHistoryPage(data);
  if (!page) {
    return jsonErr("invalid task_history_page response", 500);
  }
  if (!page.found) {
    return jsonErr("not found", 404);
  }

  return jsonOk(page);
}