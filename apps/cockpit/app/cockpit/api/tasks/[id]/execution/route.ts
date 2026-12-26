import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import { parseExecDetail } from "@/lib/execution/types";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapRpcError(error: { code?: string; message?: string } | null): {
  message: string;
  status: number;
} {
  const message = error?.message || "task_execution_detail failed";
  if (error?.code === "42501") return { message, status: 403 };
  if (error?.code === "22023") return { message, status: 400 };
  return { message, status: 500 };
}

/** GET /cockpit/api/tasks/:id/execution — ExecDetail read (§4.1). */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const taskId = id.trim().toLowerCase();
  if (!UUID_RE.test(taskId)) {
    return jsonErr("invalid task id", 400);
  }

  const domains = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domains.ok) {
    return jsonErr(domains.message, 500);
  }

  const { data, error } = await auth.sb.rpc("task_execution_detail", {
    p_task_id: taskId,
    p_viewer: null,
    p_allowed_domains: domains.value,
  });
  if (error) {
    const mapped = mapRpcError(error);
    return jsonErr(mapped.message, mapped.status);
  }

  const body = data as { found?: boolean; summary?: unknown } | null;
  if (!body?.found) {
    return jsonErr("not found", 404);
  }

  const summary = parseExecDetail(body.summary);
  if (!summary) {
    return jsonErr("invalid task_execution_detail response", 500);
  }

  return jsonOk({ found: true, summary });
}