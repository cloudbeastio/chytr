import { jsonErr, jsonOk, requireUser } from "@/lib/api/http";
import { resolveHostAllowedDomains } from "@/lib/execution/allowedDomains";
import { parseExecSummariesPayload } from "@/lib/execution/types";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 200;

function mapRpcError(error: { code?: string; message?: string } | null): {
  message: string;
  status: number;
} {
  const message = error?.message || "task_execution_summaries failed";
  if (error?.code === "42501") return { message, status: 403 };
  if (error?.code === "22023" || /too_many_ids/i.test(message)) {
    return { message, status: 400 };
  }
  return { message, status: 500 };
}

/** GET /cockpit/api/tasks/summaries?ids=uuid,uuid — batched ExecSummary read (§4.1). */
export async function GET(request: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const rawIds = new URL(request.url).searchParams.get("ids") ?? "";
  const parts = rawIds
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of parts) {
    if (!UUID_RE.test(id)) {
      return jsonErr("each id must be a uuid", 400);
    }
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  if (unique.length === 0) {
    return jsonErr("ids query parameter is required", 400);
  }
  if (unique.length > MAX_IDS) {
    return jsonErr("at most 200 ids per request", 400);
  }

  const domains = await resolveHostAllowedDomains(auth.sb, auth.user.id);
  if (!domains.ok) {
    return jsonErr(domains.message, 500);
  }
  const p_allowed_domains = domains.value;

  const { data, error } = await auth.sb.rpc("task_execution_summaries", {
    p_task_ids: unique,
    p_viewer: null,
    p_allowed_domains,
  });
  if (error) {
    const mapped = mapRpcError(error);
    return jsonErr(mapped.message, mapped.status);
  }

  const parsed = parseExecSummariesPayload(data);
  if (!parsed) {
    return jsonErr("invalid task_execution_summaries response", 500);
  }

  return jsonOk({
    summaries: parsed.summaries,
    missing: parsed.missing,
  });
}